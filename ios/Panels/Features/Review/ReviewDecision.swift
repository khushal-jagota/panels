import CryptoKit
import Foundation
import Observation

/// A decision submits only this proposal-bound snapshot of the visible note.
struct DecisionGuidance: Sendable, Equatable {
    let server: String
    let ticketID: String
    let field: String
    let proposalCreatedAt: Double
    let proposalID: Int
    let draftID: String
    let text: String
    let capturedAt: Date

    static func draftIdentity(ticketID: String, proposal: TicketProposal) -> String {
        "review:\(ticketID):\(proposal.field):\(proposal.createdAt):\(proposal.proposalID)"
    }

    /// A reviewer transfer must wait for the original draft, even with its note closed.
    @MainActor static func voicePending(store: LocalStore, server: String, draftID: String) -> Bool {
        let work = try? store.outgoing.summaries(server: server, draftID: draftID)
        return work?.contains { $0.kind == "voice" && $0.holdsDraft } ?? true
    }

    /// Reviewer waits for an approval or a send back of this proposal that is saved here, so that a
    /// move and a decision never go out together.
    @MainActor static func reviewerHeld(store: LocalStore, server: String, ticketID: String, proposal: TicketProposal) -> Bool {
        let draftID = draftIdentity(ticketID: ticketID, proposal: proposal) + ":guidance"
        if voicePending(store: store, server: server, draftID: draftID) { return true }
        guard let decided = try? store.outgoing.decisionSummaries(server: server, ticketID: ticketID) else { return true }
        return decided.contains { $0.version?.draftID == draftID && !$0.refused }
    }

    /// A handoff changes the decision number even when this phone was away.
    /// Index the last draft by the exact proposal content. Only an unsent note can
    /// follow it, words and files. While unfinished work holds the note, both stay on the
    /// original number and the index does not move, so a later load tries again.
    /// `takesRefused` is set when the proposal opens: it then takes a refused decision with its
    /// note. Until then the note stays with the refused decision.
    @MainActor static func restoreNote(server: String, ticketID: String, proposal: TicketProposal, discard: Bool = false,
                                       takesRefused: Bool = false) -> String {
        let store = LocalStore.shared
        let prefix = "review:\(ticketID):\(proposal.field):\(proposal.createdAt):"
        let content = Data("\(proposal.proposedBy)\u{0}\(proposal.body)".utf8)
        let source = prefix + Data(SHA256.hash(data: content)).base64EncodedString()
        let key = draftIdentity(ticketID: ticketID, proposal: proposal) + ":guidance"
        if takesRefused {
            // A failed save shows above the page, and the decision keeps its note.
            try? store.outgoing.returnDecision(server: server, to: ProposalVersion(ticketID: ticketID, field: proposal.field,
                createdAt: proposal.createdAt, proposalID: proposal.proposalID), index: source)
        }
        let prior = store.draft(server: server, id: source).flatMap(Int.init)
        let exact = store.draft(server: server, id: key)
        guard (prior ?? -1) < proposal.proposalID else { return exact ?? "" }
        func moveIndex() { store.saveDraft(String(proposal.proposalID), server: server, id: source) }
        guard exact == nil, !discard, let prior else { moveIndex(); return exact ?? "" }
        // The index can stay behind while work holds a note, so a newer note may exist.
        let noted = (prior..<proposal.proposalID).last { number in
            ["draft", "attachments"].contains { (try? store.record(server: server, kind: $0, id: prefix + "\(number):guidance")) != nil }
        }
        let previous = prefix + "\(noted ?? prior):guidance"
        guard let work = try? store.outgoing.summaries(server: server, draftID: previous),
              !work.contains(where: { $0.isOpenRefusal || ($0.holdsDraft && !($0.isDecision && $0.refused)) }) else { return "" }
        moveIndex()
        store.carryAttachments(server: server, from: previous, to: key)
        guard let text = store.draft(server: server, id: previous), !text.isEmpty else { return "" }
        store.saveDraft(text, server: server, id: key)
        return text
    }

    static func capture(text: String, server: String, ticketID: String, proposal: TicketProposal,
                        loadedServer: String?, loadedIdentity: String?) -> DecisionGuidance? {
        let identity = draftIdentity(ticketID: ticketID, proposal: proposal)
        guard loadedServer == server, loadedIdentity == identity,
              !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        return DecisionGuidance(server: server, ticketID: ticketID, field: proposal.field,
            proposalCreatedAt: proposal.createdAt, proposalID: proposal.proposalID,
            draftID: identity + ":guidance", text: text, capturedAt: .now)
    }
}

/// A handoff waits for the server and reads the new proposal ID. Only the write decides whether
/// the change is saved: nil when it is saved and the read after it failed.
@MainActor @Observable final class DecisionScopeChange {
    static let changedMessage = "The proposal changed. Review it again."

    /// The server does not check the proposal on this edit, so a read right before it does.
    func save(api: APIClient, ticket: TicketDetail, holder: Principal, note: String = "") async throws -> TicketDetail? {
        let fresh: TicketDetail
        do { fresh = try await api.ticket(ticket.id) }
        // Nothing was sent, so a lost answer here leaves no doubt.
        catch { throw APIError(status: 0, message: ServerActionFailure.readMessage(error)) }
        guard let read = ticket.pendingProposal, let waiting = fresh.pendingProposal, ReviewDecision.matches(read, waiting) else {
            throw APIError(status: 0, message: Self.changedMessage)
        }
        let note = note.trimmingCharacters(in: .whitespacesAndNewlines)
        let takesNote = ticket.canNoteReview && holder.kind != "owner" && !note.isEmpty
        try await api.setReviewer(ticket, stage: ticket.stage, reviewer: holder, note: takesNote ? note : nil)
        // APIClient.ticket always uses a network GET with reloadIgnoringLocalCacheData.
        return try? await api.ticket(ticket.id)
    }

    /// After a lost answer: the home saved this move only if the proposal that was read still waits
    /// at the same stage with the new Reviewer. A move gives the proposal a new number. The next
    /// stage can have the same Reviewer without the move.
    static func moved(_ ticket: TicketDetail, to holder: Principal, in fresh: TicketDetail) -> Bool {
        guard let read = ticket.pendingProposal, let waiting = fresh.pendingProposal else { return false }
        return fresh.stage == ticket.stage && fresh.currentReviewer == holder && waiting.sameContent(as: read)
    }
}

/// A draft belongs to the exact proposal the person read, including its proposal id.
/// When a card whose decision is saved leaves: at once, or once its open sheet closes.
/// A reviewer move on the stream can close the sheet before the save returns; a save that
/// then waited for the close would hold the card, and the queue, for the rest of the run.
struct ReviewCardExit: Equatable {
    private var waitsForDismiss = false
    /// The decision is saved. True when the card leaves now.
    mutating func saved(sheetOpen: Bool) -> Bool {
        waitsForDismiss = sheetOpen
        return !sheetOpen
    }
    /// The sheet closed. True when a saved decision was waiting for it.
    mutating func dismissed() -> Bool {
        defer { waitsForDismiss = false }
        return waitsForDismiss
    }
}

/// A card's first read that did not get through.
struct ReviewFailedRead: Equatable {
    static let timeoutMessage = "The server did not answer in time."
    private let message: String
    /// The connection's count when the read began.
    private let contact: Int?
    init(_ error: Error, contact: Int?) {
        let failure = ServerReadFailure(error)
        message = failure.noAnswer ? Self.timeoutMessage : failure.message
        self.contact = failure.cannotReach ? contact : nil
    }
    /// Until the home answers anything after that read began, a loss stays silent: the
    /// connection banner explains it. Any other fault, such as a bad certificate, shows at once.
    func note(contact: Int?) -> String? { self.contact == nil || self.contact != contact ? message : nil }
}

@MainActor @Observable final class ReviewDecision {
    let scopeChange = DecisionScopeChange()
    /// The plan on the card is the one that the server has, as far as the shared copy shows.
    func planIsCurrent(_ resources: ResourceOwner) -> Bool {
        guard ticketIsCurrent, let ticket else { return false }
        let copy = resources.handle(TicketResources.detail(ticket.id))
        guard !copy.isStale, let shared = copy.value?.detail else { return false }
        return shared.stageReviewers == ticket.stageReviewers && shared.pendingProposal == ticket.pendingProposal
    }
    /// The navigation says so before the shared copy asks for its version.
    func ticketChanged() { ticketIsCurrent = false; ticketChanges += 1 }
    @ObservationIgnored private var ticketChanges = 0
    var ticket: TicketDetail?
    var manifest: ReviewWorkerManifest?
    var revisionDraft = "" { didSet { persistDraft(revisionDraft, old: oldValue, suffix: ":guidance") } }
    private var draftServer: String?
    private var draftIdentity: String?
    var revisionDraftID: String? { draftIdentity.map { $0 + ":guidance" } }
    /// The note's pictures and files. The shared composer model prepares and keeps them
    /// beside the note's words, under the same draft identity.
    let noteAttachments = ConversationModel()
    private var restoringDrafts = false
    /// The card opened with a refused decision, which its proposal takes once it is known.
    private var takesRefused = false
    private func persistDraft(_ text: String, old: String, suffix: String) {
        guard !restoringDrafts, text != old, let server = draftServer, let id = draftIdentity else { return }
        LocalStore.shared.saveDraft(text, server: server, id: id + suffix)
    }
    private func restoreDrafts(api: APIClient, ticket: TicketDetail, proposal: TicketProposal, discard: Bool = false) {
        let id = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: proposal)
        let server = LocalStore.server(api.baseURL)
        guard draftIdentity != id || draftServer != server || discard || takesRefused else { return }
        restoringDrafts = true
        draftServer = server; draftIdentity = id
        revisionDraft = DecisionGuidance.restoreNote(server: server, ticketID: ticket.id, proposal: proposal, discard: discard,
                                                     takesRefused: takesRefused)
        noteAttachments.restore(owner: .ticket(ticket.id), api: api, draftID: id + ":guidance", recoverConversationID: false)
        if takesRefused { noteAttachments.reloadDraft() }
        takesRefused = false
        restoringDrafts = false
    }
    /// The card opens with a refused decision. Its proposal takes the note, now or once it is
    /// read. Until then the card shows what its own box holds.
    func restoreRefusedNote(api: APIClient, item: ReviewItem) {
        guard let version = item.version else { return }
        takesRefused = true
        if let ticket, let proposal, proposal.field == version.field, proposal.createdAt == version.createdAt, proposal.proposalID == version.proposalID {
            restoreDrafts(api: api, ticket: ticket, proposal: proposal)
            return
        }
        guard draftIdentity == nil else { return }
        let id = String(version.draftID.dropLast(":guidance".count))
        let server = LocalStore.server(api.baseURL)
        restoringDrafts = true
        draftServer = server; draftIdentity = id
        revisionDraft = LocalStore.shared.draft(server: server, id: id + ":guidance") ?? ""
        noteAttachments.restore(owner: .ticket(item.ticketId), api: api, draftID: id + ":guidance", recoverConversationID: false)
        restoringDrafts = false
    }
    /// The note's prepared pictures and files, ready to freeze with a decision.
    private func preparedAttachments() async -> [ConversationSend.Piece]? {
        do { return try await noteAttachments.preparedContent().filter { $0.piece != "text" } }
        catch is CancellationError { error = "A photo is still being prepared."; return nil }
        catch { self.error = error.localizedDescription; return nil }
    }
    func refreshVoiceDraft() {
        guard let server = draftServer, let id = revisionDraftID else { return }
        let saved = LocalStore.shared.draft(server: server, id: id) ?? ""
        if saved != revisionDraft { restoringDrafts = true; revisionDraft = saved; restoringDrafts = false }
        // The Ticket page edits the same note's pictures and files.
        noteAttachments.reloadDraft()
    }
    var error: String?
    var changed = false
    var loading = false
    /// The server gave this Ticket in the last read. False for the copy saved on this phone.
    private(set) var ticketIsCurrent = false
    private var failedRead: ReviewFailedRead?
    /// What a card with no proposal says.
    func failureNote(contact: Int?) -> String? { proposal == nil ? failedRead?.note(contact: contact) : nil }
    var busy = false
    private(set) var resolved = false
    /// The server refused a decision on this card, so the next read goes past the shared copy,
    /// and the card does not start with it.
    @ObservationIgnored var readsDirectly = false

    var proposal: TicketProposal? { ticket?.pendingProposal }
    /// The card can start with this copy. A copy from an older home is read again: that home can
    /// be updated by now.
    var isReadAhead: Bool { proposal != nil && ticket?.reviewerOff == nil }
    var canReturn: Bool { proposal?.allowsSendBack == true && ticket?.canSendBack == true }
    var nextStage: String? { manifest?.advance[ticket?.stage ?? ""] }
    var approvalStages: [ReviewWorkerManifest.Stage] { manifest?.approvalBoundaries ?? [] }
    var finalApproval: Bool { manifest?.isFinalApproval(at: ticket?.stage ?? "") == true }
    var ready: Bool { eligible && !savingApproval }
    var approvalOff: String? { ticket.flatMap { manifest?.approvalOff($0) } }
    /// The User pressed the Reviewer button on a home that cannot change the Reviewer.
    var reviewerPressed = false
    /// What the card says about an older home.
    var olderHome: String? { approvalOff ?? (reviewerPressed ? ticket?.reviewerOff : nil) }
    private var eligible: Bool { proposal != nil && !changed && !busy && !resolved && nextStage != nil && !approvalStages.isEmpty }
    private(set) var savingApproval = false
    /// The Reviewer sheet is open. Review keeps this card, so that a tap cannot land on a new proposal.
    var choosingReviewer = false
    /// The owner's own move to another reviewer is being saved from this card.
    var movingReviewer = false

    struct Approval {
        let server: String
        let ticket: TicketDetail
        let proposal: TicketProposal
        let manifest: ReviewWorkerManifest
        let final: Bool
        let guidance: DecisionGuidance?
    }

    static func matches(_ lhs: TicketProposal, _ rhs: TicketProposal) -> Bool {
        lhs.field == rhs.field && lhs.createdAt == rhs.createdAt && lhs.proposalID == rhs.proposalID
    }

    private static func holds(_ item: ReviewItem, _ proposal: TicketProposal) -> Bool {
        proposal.field == item.field && proposal.createdAt == item.waitingSince
            && (item.proposalID == nil || proposal.proposalID == item.proposalID)
    }

    enum Reading {
        /// Only a changed version is read.
        case check
        /// The server reported a change. A read that already runs can be older than that.
        case changed
        /// A person asked, or the connection is new. The shared read that runs is stopped, but an
        /// earlier load of this card ends first.
        case now
    }

    /// The card keeps its own Ticket after a read, so a change of the shared copy moves nothing
    /// under the reader.
    func load(item: ReviewItem, api: APIClient, resources: ResourceOwner, reading: Reading = .check, discardDraft: Bool = false) async {
        while loading {
            do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
        }
        guard !busy, !resolved, !Task.isCancelled else { return }
        loading = true
        defer { loading = false }
        let changesBefore = ticketChanges
        let copy = resources.handle(TicketResources.detail(item.ticketId))
        copy.acquire(); defer { copy.release() }
        if ticket == nil, !readsDirectly {
            await copy.entry.restoring?.value
            if !copy.entry.outdated, let saved = copy.value?.detail, let proposal = saved.pendingProposal, Self.holds(item, proposal) {
                ticket = saved
                manifest = saved.workflow.map(ReviewWorkerManifest.init(workflow:))
                restoreDrafts(api: api, ticket: saved, proposal: proposal)
            }
        }
        // One tap stays on while a card that was read early opens.
        if reading != .check { ticketIsCurrent = false }
        failedRead = nil
        var contact = api.serverConnection?.contact
        do {
            var answer = readsDirectly ? nil : try await sharedTicket(item, copy, reading)
            guard !Task.isCancelled else { return }
            // The shared copy can be older than the queue, so only the Ticket itself says that a
            // proposal does not wait any more.
            if answer?.pendingProposal.map({ Self.holds(item, $0) }) != true {
                contact = api.serverConnection?.contact
                answer = try await api.ticket(item.ticketId)
                readsDirectly = false
                resources.outdate(copy.key)
            }
            guard let fetched = answer, !Task.isCancelled, !resolved else { return }
            guard let incoming = fetched.pendingProposal, Self.holds(item, incoming) else {
                changed = true
                error = "This proposal is no longer waiting. Refresh Review for the latest queue."
                return
            }
            if let existing = proposal, !Self.matches(existing, incoming), !revisionDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !discardDraft {
                changed = true
                error = "The proposal changed. Your note is kept below. Reload to read the new version."
                return
            }
            let lifecycle = try await Self.lifecycle(of: fetched, resources: resources)
            guard !Task.isCancelled, !resolved else { return }
            guard lifecycle.fields.contains(where: { $0.id == incoming.field }) else {
                throw APIError(status: 0, message: "This proposal field is unavailable for its Worker type.")
            }
            restoreDrafts(api: api, ticket: fetched, proposal: incoming, discard: discardDraft)
            ticket = fetched; manifest = lifecycle; changed = false
            // A change that the navigation named during this read can be newer than the answer.
            ticketIsCurrent = changesBefore == ticketChanges
            let facts = (try? LocalStore.shared.outgoing.decisionSummaries(server: LocalStore.server(api.baseURL), ticketID: fetched.id)) ?? []
            let terminal = facts.last { $0.proposalField == incoming.field && $0.proposalID == incoming.proposalID && $0.proposalCreatedAt == incoming.createdAt && $0.refused }
            error = terminal.flatMap { ReturnedDecision($0).homeTooOld ? nil : $0.note }
        } catch {
            // A read that cannot reach the server says nothing: the card keeps what it
            // has, and its decision is saved and sent when the server answers. A card with
            // no proposal says why once the server answers something else.
            guard !Task.isCancelled else { return }
            ticketIsCurrent = false
            let failure = ServerReadFailure(error)
            guard failure.cannotReach else { self.error = failure.message; return }
            failedRead = ReviewFailedRead(error, contact: contact)
        }
    }

    /// Nil when the shared read gave no answer of its own.
    private func sharedTicket(_ item: ReviewItem, _ copy: ResourceHandle<TicketRead>, _ reading: Reading) async throws -> TicketDetail? {
        let start = Date()
        let holdsItem = copy.value?.detail.pendingProposal.map { Self.holds(item, $0) } == true
        await Self.untilCancelled {
            switch reading {
            // A copy that cannot answer, or whose last read failed, needs its body and not its version.
            case .check: if holdsItem, copy.failure == nil { await copy.revalidate() } else { await copy.refresh() }
            case .changed: await copy.refreshAfterServerChange()
            case .now: await copy.refreshNow()
            }
        }
        if copy.confirmed(since: start) { return copy.value?.detail }
        if !Task.isCancelled, let failure = copy.failure, !failure.changedDuringRead { throw failure }
        return nil
    }

    /// Other screens can wait for a shared read too, so it goes on when this card leaves. The card
    /// does not wait for it, because its next load waits for this one.
    private static func untilCancelled(_ work: @escaping @MainActor () async -> Void) async {
        let (finished, end) = AsyncStream.makeStream(of: Void.self)
        Task { await work(); end.finish() }
        for await _ in finished {}
    }

    /// A Ticket has its own workflow. Older ones use the preset of their Worker type.
    private static func lifecycle(of ticket: TicketDetail, resources: ResourceOwner) async throws -> ReviewWorkerManifest {
        if let workflow = ticket.workflow { return ReviewWorkerManifest(workflow: workflow) }
        guard let type = ticket.workerType else { throw APIError(status: 0, message: "This ticket has no saved workflow.") }
        guard let preset = try await resources.read(TicketResources.manifest(type)).workerTypes.first(where: { $0.workerType == type }) else {
            throw APIError(status: 0, message: "This Worker type is unavailable.")
        }
        return ReviewWorkerManifest(workflow: preset)
    }

    /// The home holds a new Reviewer. The shared copy is from before that, so it counts again only
    /// after a new read. `current` is nil when the direct read after the save failed.
    func reviewerChanged(_ ticketID: String, current: TicketDetail?, resources: ResourceOwner) {
        resources.outdate(TicketResources.detail(ticketID).key)
        if let current { acceptScopeRead(current) }
    }

    func acceptScopeRead(_ current: TicketDetail) {
        if let existing = proposal, let incoming = current.pendingProposal, let server = draftServer,
           current.id == ticket?.id, existing.sameContent(as: incoming) {
            _ = DecisionGuidance.restoreNote(server: server, ticketID: current.id, proposal: incoming)
        }
        guard let existing = proposal, let incoming = current.pendingProposal, Self.matches(existing, incoming) else {
            changed = true
            error = "The proposal changed. Refresh Review before a decision. Your note is kept."
            return
        }
        ticket = current; ticketIsCurrent = true
    }

    func captureApproval(api: APIClient, includeNote: Bool = true) -> Approval? {
        guard ready, approvalOff == nil, let ticket, let proposal, let manifest else { return nil }
        let server = LocalStore.server(api.baseURL)
        let guidance = includeNote ? DecisionGuidance.capture(text: revisionDraft, server: server,
            ticketID: ticket.id, proposal: proposal, loadedServer: draftServer, loadedIdentity: draftIdentity) : nil
        return Approval(server: server, ticket: ticket, proposal: proposal, manifest: manifest, final: finalApproval, guidance: guidance)
    }

    func approve(_ captured: Approval, api: APIClient, ceiling: String? = nil, holder: Principal? = nil,
                 isCurrent: () -> Bool = { true }, didSave: () -> Void = {}) async -> Bool {
        guard !savingApproval else { return false }
        func eligibleForApproval() -> Bool {
            guard eligible, let ticket, let proposal else { return false }
            return captured.server == LocalStore.server(api.baseURL) && captured.ticket.id == ticket.id
                && Self.matches(captured.proposal, proposal) && captured.ticket.ceilingHolder == ticket.ceilingHolder
                && captured.ticket.stageReviewers == ticket.stageReviewers
                && captured.final == finalApproval && isCurrent()
        }
        let changedMessage = "The proposal or its reviewer changed. Review it again. Your note is kept."
        guard eligibleForApproval() else { error = changedMessage; return false }
        if !captured.final && (ceiling != nil || holder != nil) {
            guard let ceiling, let holder, ticket?.holders.contains(holder) == true,
                  manifest?.ceilingRange.contains(ceiling) == true,
                  manifest?.selectionApprovesPending(ceiling: ceiling, waitingStage: captured.ticket.stage) == true else { return false }
        }
        savingApproval = true
        defer { savingApproval = false }
        error = nil
        guard let attachments = await preparedAttachments() else { return false }
        guard eligibleForApproval() else { error = changedMessage; return false }
        let body = ReviewApproval(proposalID: captured.proposal.proposalID,
                                  nextCeiling: captured.final ? nil : ceiling, nextHolder: captured.final ? nil : holder,
                                  expectedStageReviewers: captured.ticket.stageReviewers)
        let draftID = DecisionGuidance.draftIdentity(ticketID: captured.ticket.id, proposal: captured.proposal) + ":guidance"
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval,
            ticketID: captured.ticket.id, proposal: captured.proposal, approval: body, guidance: captured.guidance?.text,
            draftID: captured.guidance?.draftID ?? (attachments.isEmpty ? nil : draftID),
            ticketTitle: captured.ticket.title, proposalFieldLabel: fieldLabel(captured.proposal.field, manifest: captured.manifest))
        work.decisionConversationID = captured.ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        do {
            let frozen = try await Outbox.shared.prepareApproval(work, server: captured.server,
                noteCapturedAt: captured.guidance?.capturedAt ?? work.created, attachmentsCapturedAt: work.created)
            guard eligibleForApproval() else { error = changedMessage; return false }
            try await Outbox.shared.saveApproval(frozen, proposal: captured.proposal, api: api) {
                resolved = true
                didSave()
            }
            return true
        } catch { self.error = "Couldn’t save this decision: \(error.localizedDescription)"; return false }
    }

    private func fieldLabel(_ field: String, manifest: ReviewWorkerManifest) -> String {
        manifest.fields.first { $0.id == field }?.label ?? field.capitalized
    }

    func sendBack(api: APIClient, message: String) async -> Bool {
        guard ready, canReturn, let ticket, let proposal else { return false }
        busy = true
        defer { busy = false }
        guard let attachments = await preparedAttachments(), !changed, !resolved,
              self.proposal.map({ Self.matches($0, proposal) }) == true,
              !message.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !attachments.isEmpty else { return false }
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .sendBack,
            ticketID: ticket.id, proposal: proposal, guidance: message, draftID: revisionDraftID,
            ticketTitle: ticket.title, proposalFieldLabel: manifest?.fields.first { $0.id == proposal.field }?.label ?? proposal.field.capitalized)
        work.decisionConversationID = ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        return enqueue(work, api: api)
    }

    private func enqueue(_ work: PendingWork, api: APIClient) -> Bool {
        do {
            try Outbox.shared.enqueue(work, api: api)
            resolved = true; error = nil
            return true
        } catch { self.error = "Couldn’t save this decision: \(error.localizedDescription)"; return false }
    }
}

/// One snapshot for Review and its badge. Rendering reads memory, never the store.
@MainActor @Observable final class ReviewSavedWork {
    struct Key: Equatable {
        let server: String
        let revision: Int
    }
    @ObservationIgnored private let outbox: Outbox
    @ObservationIgnored private let read: (String) -> [OutgoingStore.Summary]
    private(set) var key: Key?
    private var saved: [OutgoingStore.Summary] = []
    /// What waits to go, for the banner, the Tailscale screen and Review's summary.
    private(set) var waiting = WaitingDecisions()
    init(outbox: Outbox = .shared, read: ((String) -> [OutgoingStore.Summary])? = nil) {
        self.outbox = outbox
        self.read = read ?? outbox.reviewSummaries
    }
    func refresh(_ server: String) {
        let next = Key(server: server, revision: outbox.store.outgoingRevision(server))
        guard next != key else { return }
        saved = read(server)
        key = next
    }
    func refreshWaiting(_ server: String) {
        let next = outbox.waitingDecisions(server)
        if next != waiting { waiting = next }
    }
    func decisions(_ server: String) -> [OutgoingStore.Summary] { key?.server == server ? saved : [] }
    func note(_ server: String, _ id: String) -> SavedNote? { outbox.store.note(server: server, id: id) }
    func messages(_ server: String, conversationID: String) -> [PendingWork] { outbox.entries(server, conversationID: conversationID) }
    func voice(_ server: String, draftID: String) -> [PendingWork] { outbox.entries(server, draftID: draftID) }
    /// Only a visible exact proposal can justify subtracting a pending card badge.
    static func pendingDecisionTickets(in items: [ReviewItem], decisions: [OutgoingStore.Summary]) -> Set<String> {
        Set(items.filter { item in
            item.isProposal && item.proposalID != nil && decisions.contains {
                decides($0, item) && $0.state == "waiting"
            }
        }.map(\.ticketId))
    }
    /// Tickets whose waiting proposal has a decision on this phone. Nothing there needs the owner.
    static func decidedTickets(in items: [ReviewItem], decisions: [OutgoingStore.Summary]) -> Set<String> {
        Set(items.filter { item in item.isProposal && decisions.contains { !$0.refused && decides($0, item) } }.map(\.ticketId))
    }
    private static func decides(_ saved: OutgoingStore.Summary, _ item: ReviewItem) -> Bool {
        ["approval", "sendBack"].contains(saved.kind) && item.proposalID != nil && saved.proposalID == item.proposalID
            && saved.ticketID == item.ticketId && saved.proposalField == item.field && saved.proposalCreatedAt == item.waitingSince
    }
    /// A saved mark read or reply covers the unread run only while its read bound covers the
    /// server's newest owner message sequence. If a newer message arrived (or the server's newest
    /// sequence is unknown), the card stays visible so newer unread messages are never hidden.
    private static func covers(_ saved: OutgoingStore.Summary, _ item: ReviewItem) -> Bool {
        guard ["markRead", "message"].contains(saved.kind),
              saved.conversationID != nil,
              saved.conversationID == item.conversationId,
              let bound = saved.ownerReadThroughSequence else { return false }
        return item.unreadRunIsCovered(through: bound)
    }
    /// Decided proposals, handled messages and answered asks leave Review at once. A
    /// refusal brings them back. A stale window can outlive delivery and a relaunch.
    /// A receipt must identify the exact question before it can hide it.
    static func cards(_ items: [ReviewItem], decisions: [OutgoingStore.Summary]) -> [ReviewItem] {
        items.filter { item in
            if item.isAsk {
                guard item.keyRequest == nil else { return true }
                return !decisions.contains { saved in
                    guard saved.kind == "askAnswer", saved.conversationID == item.conversationId else { return false }
                    guard let id = item.pendingAsk?.askIdentity, let savedID = saved.askID else { return saved.state == "waiting" }
                    return savedID == id && (saved.state == "waiting" || saved.state == "sent")
                }
            }
            return !decisions.contains { !$0.refused && (item.isMessage ? covers($0, item) : decides($0, item)) }
        }
    }
    /// Each refused reply, mark read or decision, as a card. A decision comes back on its own
    /// version or on the newer one that takes it. One that no waiting proposal can show is a card
    /// of its own while its note is there, so a note never disappears. `settled` says why a
    /// proposal does not wait any more, when the view knows it. `known` is false until the
    /// queue was read: a phone that knows no queue shows no such card. `shown` is the card on
    /// screen, which keeps its place under the reader.
    static func refusals(_ decisions: [OutgoingStore.Summary], live: [ReviewItem], title: (OutgoingStore.Summary) -> String?,
                         waits: (ReviewItem) -> Bool? = { _ in nil }, settled: (ProposalVersion) -> String? = { _ in nil },
                         known: Bool = false, shown: String? = nil,
                         note: (String) -> SavedNote? = { _ in nil }) -> [ReviewRefusal] {
        // A refused reply or mark read brings its message card forward the same way. Only the
        // conversation's latest reply or read counts, and only while the server's read
        // point has not passed it: a newer action or a later read point settles it.
        var lastAction: [String: OutgoingStore.Summary] = [:]
        for saved in decisions where ["message", "markRead"].contains(saved.kind) {
            guard let conversation = saved.conversationID else { continue }
            if lastAction[conversation].map({ $0.sequence < saved.sequence }) ?? true { lastAction[conversation] = saved }
        }
        let replies = live.compactMap { item -> ReviewRefusal? in
            guard item.isMessage, let conversation = item.conversationId, let saved = lastAction[conversation], saved.refused,
                  let bound = saved.ownerReadThroughSequence,
                  bound > item.ownerReadThroughSequence || (saved.kind == "message" && bound == 0) else { return nil }
            return ReviewRefusal(item: item, note: saved.note, refusalID: saved.refusalAttempt)
        }
        func refusal(_ saved: OutgoingStore.Summary, _ item: ReviewItem, text: String? = nil) -> ReviewRefusal {
            ReviewRefusal(item: item, note: saved.note, refusalID: "\(saved.refusalAttempt)>\(item.id)", decision: ReturnedDecision(saved, text: text))
        }
        func ownCard(_ saved: OutgoingStore.Summary, _ version: ProposalVersion, _ type: String) -> ReviewItem {
            ReviewItem(reviewItemType: type, ticketId: version.ticketID, field: version.field, title: title(saved) ?? "Proposal",
                       waitingSince: version.createdAt, proposalID: version.proposalID)
        }
        var placed: [Int64: ReviewRefusal] = [:]
        // The open card of a decision keeps it, also when a newer version comes in meanwhile.
        let held = decisions.first { saved in saved.isOpenRefusal && saved.version.map { ownCard(saved, $0, ReviewItem.returnedType).id == shown } == true }
        for item in live {
            guard let version = item.version, let saved = decisions.returned(to: version, note: note), saved.id != held?.id else { continue }
            placed[saved.sequence] = refusal(saved, item, text: saved.proposalCreatedAt == version.createdAt ? nil : ReturnedDecision.newerVersion)
        }
        for saved in decisions where saved.isDecision && saved.refused && placed[saved.sequence] == nil {
            guard let version = saved.version, decisions.last(where: { $0.isDecision && $0.version == version })?.id == saved.id else { continue }
            let proposal = ownCard(saved, version, "proposal")
            if saved.id != held?.id, waits(proposal) == true { placed[saved.sequence] = refusal(saved, proposal); continue }
            guard known, saved.isOpenRefusal, let draftID = saved.draftID, saved.id == held?.id || note(draftID) != nil else { continue }
            let newer = live.contains { item in item.version.map { $0.follows(version) && $0.createdAt > version.createdAt } == true }
            let reason = ReturnedDecision(saved).reason(newer ? ReturnedDecision.newerVersionElsewhere : settled(version))
            placed[saved.sequence] = refusal(saved, ownCard(saved, version, ReviewItem.returnedType), text: reason)
        }
        return replies + placed.sorted { $0.key < $1.key }.map(\.value)
    }
}

extension ReviewItem {
    var version: ProposalVersion? {
        guard isProposal, let proposalID else { return nil }
        return ProposalVersion(ticketID: ticketId, field: field, createdAt: waitingSince, proposalID: proposalID)
    }
}
