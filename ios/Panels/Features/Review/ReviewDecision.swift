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

    /// A handoff changes the decision number even when this phone was away.
    /// Index the last draft by the exact proposal content. Only an unsent note can
    /// follow it, words and files. While unfinished work holds the note, both stay on the
    /// original number and the index does not move, so a later load tries again.
    @MainActor static func restoreNote(server: String, ticketID: String, proposal: TicketProposal, discard: Bool = false) -> String {
        let store = LocalStore.shared
        let prefix = "review:\(ticketID):\(proposal.field):\(proposal.createdAt):"
        let content = Data("\(proposal.proposedBy)\u{0}\(proposal.body)".utf8)
        let source = prefix + Data(SHA256.hash(data: content)).base64EncodedString()
        let key = draftIdentity(ticketID: ticketID, proposal: proposal) + ":guidance"
        if !discard {
            carryReturnedNote(server: server, ticketID: ticketID, field: proposal.field, createdAt: proposal.createdAt, proposalID: proposal.proposalID)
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
              !work.contains(where: \.holdsDraft) else { return "" }
        moveIndex()
        store.carryAttachments(server: server, from: previous, to: key)
        guard let text = store.draft(server: server, id: previous), !text.isEmpty else { return "" }
        store.saveDraft(text, server: server, id: key)
        return text
    }

    /// A note of a decision that came back follows to the proposal that waits now, words and
    /// files, unless that proposal has a note of its own. Returns whether it followed.
    @MainActor @discardableResult
    static func carryReturnedNote(server: String, ticketID: String, field: String, createdAt: Double, proposalID: Int) -> Bool {
        let store = LocalStore.shared
        let key = "review:\(ticketID):\(field):\(createdAt):\(proposalID):guidance"
        guard let last = (try? store.outgoing.decisionSummaries(server: server, ticketID: ticketID))?
                .lastDecision(ticketID: ticketID, field: field, through: createdAt),
              last.refused, let from = last.draftID, from != key,
              !["draft", "attachments"].contains(where: { (try? store.record(server: server, kind: $0, id: key)) != nil }) else { return false }
        store.carryAttachments(server: server, from: from, to: key)
        if let text = store.draft(server: server, id: from), !text.isEmpty { store.saveDraft(text, server: server, id: key) }
        return true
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

/// A handoff waits for the server and reads the new proposal ID.
@MainActor @Observable final class DecisionScopeChange {
    func save(api: APIClient, ticket: TicketDetail, holder: Principal) async throws -> TicketDetail {
        try await api.setReviewer(ticket, stage: ticket.stage, reviewer: holder)
        // APIClient.ticket always uses a network GET with reloadIgnoringLocalCacheData.
        return try await api.ticket(ticket.id)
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

@MainActor @Observable final class ReviewDecision {
    let scopeChange = DecisionScopeChange()
    /// The Ticket's view stamp that the last good read belongs to; a read-ahead taken before a
    /// later change is not current when its card is shown.
    private(set) var loadedStamp: String?
    /// The view gets a Ticket's record only after its card asks for it, so its first stamp can
    /// come after the read. It then belongs to that read. Each later stamp is a change.
    func accept(stamp: String?) {
        if ticketIsCurrent, loadedStamp == nil { loadedStamp = stamp }
    }
    /// The plan on the phone is the one that the server has, as far as the view shows.
    func planIsCurrent(stamp: String?) -> Bool { ticketIsCurrent && loadedStamp == stamp }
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
    private func persistDraft(_ text: String, old: String, suffix: String) {
        guard !restoringDrafts, text != old, let server = draftServer, let id = draftIdentity else { return }
        LocalStore.shared.saveDraft(text, server: server, id: id + suffix)
    }
    private func restoreDrafts(api: APIClient, ticket: TicketDetail, proposal: TicketProposal, discard: Bool = false) {
        let id = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: proposal)
        let server = LocalStore.server(api.baseURL)
        guard draftIdentity != id || draftServer != server || discard else { return }
        restoringDrafts = true
        draftServer = server; draftIdentity = id
        revisionDraft = DecisionGuidance.restoreNote(server: server, ticketID: ticket.id, proposal: proposal, discard: discard)
        noteAttachments.restore(owner: .ticket(ticket.id), api: api, draftID: id + ":guidance", recoverConversationID: false)
        restoringDrafts = false
    }
    /// A refused decision's card shows its saved note and attachments even when its
    /// proposal no longer waits. A card that was read before the refusal takes the note now.
    func restoreRefusedNote(api: APIClient, item: ReviewItem) {
        guard let proposalID = item.proposalID else { return }
        let id = "review:\(item.ticketId):\(item.field):\(item.waitingSince):\(proposalID)"
        let server = LocalStore.server(api.baseURL)
        let carried = DecisionGuidance.carryReturnedNote(server: server, ticketID: item.ticketId, field: item.field,
                                                         createdAt: item.waitingSince, proposalID: proposalID)
        guard draftIdentity == nil else {
            if carried { refreshVoiceDraft() }
            return
        }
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
    /// The first read did not get through. `contact` is the connection's count when it began.
    private var failedRead: (message: String, contact: Int?)?
    static let timeoutMessage = "The server did not answer in time."
    /// What a card with no proposal says. Until the home answers anything after that read began,
    /// it can be a loss, which the connection banner explains.
    func failureNote(contact: Int?) -> String? {
        guard proposal == nil, let failedRead, failedRead.contact == nil || failedRead.contact != contact else { return nil }
        return failedRead.message
    }
    var busy = false
    private(set) var resolved = false

    var proposal: TicketProposal? { ticket?.pendingProposal }
    var canReturn: Bool { proposal?.field != "brief" && ticket?.conversationId != nil }
    var nextStage: String? { manifest?.advance[ticket?.stage ?? ""] }
    var approvalStages: [ReviewWorkerManifest.Stage] { manifest?.approvalBoundaries ?? [] }
    var finalApproval: Bool { manifest?.isFinalApproval(at: ticket?.stage ?? "") == true }
    var ready: Bool { eligible && !savingApproval }
    private var eligible: Bool { proposal != nil && !changed && !busy && !resolved && nextStage != nil && !approvalStages.isEmpty }
    private(set) var savingApproval = false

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

    func load(item: ReviewItem, api: APIClient, discardDraft: Bool = false, stamp: () -> String? = { nil }) async {
        while loading {
            do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
        }
        guard !busy, !resolved, !Task.isCancelled else { return }
        if ticket == nil, let saved = api.cachedTicket(item.ticketId), let proposal = saved.pendingProposal,
           proposal.field == item.field, proposal.createdAt == item.waitingSince,
           item.proposalID == nil || proposal.proposalID == item.proposalID {
            ticket = saved
            manifest = saved.workflow.map(ReviewWorkerManifest.init(workflow:))
            restoreDrafts(api: api, ticket: saved, proposal: proposal)
        }
        loading = true
        defer { loading = false }
        ticketIsCurrent = false; failedRead = nil
        let contact = api.serverConnection?.contact, before = stamp()
        do {
            let fetched = try await api.ticket(item.ticketId)
            guard !Task.isCancelled else { return }
            guard let incoming = fetched.pendingProposal, incoming.field == item.field,
                  incoming.createdAt == item.waitingSince,
                  item.proposalID == nil || incoming.proposalID == item.proposalID else {
                changed = true
                error = "This proposal is no longer waiting. Refresh Review for the latest queue."
                return
            }
            if let existing = proposal, !Self.matches(existing, incoming), !revisionDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, !discardDraft {
                changed = true
                error = "The proposal changed. Your note is kept below. Reload to read the new version."
                return
            }
            let lifecycle: ReviewWorkerManifest
            if let workflow = fetched.workflow { lifecycle = ReviewWorkerManifest(workflow: workflow) }
            else { lifecycle = try await api.reviewManifest(fetched.workerType) }
            guard !Task.isCancelled else { return }
            guard lifecycle.fields.contains(where: { $0.id == incoming.field }) else {
                throw APIError(status: 0, message: "This proposal field is unavailable for its Worker type.")
            }
            restoreDrafts(api: api, ticket: fetched, proposal: incoming, discard: discardDraft)
            ticket = fetched; manifest = lifecycle; changed = false; ticketIsCurrent = true
            loadedStamp = before ?? stamp()
            let facts = (try? LocalStore.shared.outgoing.decisionSummaries(server: LocalStore.server(api.baseURL), ticketID: fetched.id)) ?? []
            let terminal = facts.last { $0.proposalField == incoming.field && $0.proposalID == incoming.proposalID && $0.proposalCreatedAt == incoming.createdAt && $0.refused }
            error = terminal?.note
        } catch {
            // A read that cannot reach the server says nothing: the card keeps what it
            // has, and its decision is saved and sent when the server answers. A card with
            // no proposal says why once the server answers something else.
            guard !Task.isCancelled else { return }
            if let error = error as? URLError {
                failedRead = (error.code == .timedOut ? Self.timeoutMessage : error.localizedDescription, contact)
                return
            }
            self.error = error.localizedDescription
        }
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
        guard ready, let ticket, let proposal, let manifest else { return nil }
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
    /// Each stage whose latest saved decision was refused, as a card. A card in the window keeps
    /// its own facts, and a newer version of the proposal takes the refusal of the one before it.
    /// A proposal that left the window takes its Ticket's title from `title`, and is kept only
    /// while the view shows it still waiting (`waits` is true): a decided or unknown proposal is
    /// not shown or counted.
    static func refusals(_ decisions: [OutgoingStore.Summary], live: [ReviewItem], title: (OutgoingStore.Summary) -> String?,
                         waits: (ReviewItem) -> Bool? = { _ in nil }) -> [ReviewRefusal] {
        var latest: [String: OutgoingStore.Summary] = [:]
        var order: [String] = []
        for saved in decisions where saved.isDecision {
            guard let ticket = saved.ticketID, let field = saved.proposalField, saved.proposalCreatedAt != nil else { continue }
            let key = "\(ticket):\(field)"
            if latest[key] == nil { order.append(key) }
            if latest[key].map({ $0.sequence < saved.sequence }) ?? true { latest[key] = saved }
        }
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
        return replies + order.compactMap { key in
            guard let saved = latest[key], saved.refused, let ticket = saved.ticketID, let field = saved.proposalField,
                  let created = saved.proposalCreatedAt else { return nil }
            if let item = live.first(where: { $0.isProposal && $0.proposalID != nil && $0.ticketId == ticket && $0.field == field && $0.waitingSince >= created }) {
                let returned = ReturnedDecision(saved, newerVersion: item.waitingSince > created)
                // The old version can come back first, before the queue has the new one. Each comes back once.
                return ReviewRefusal(item: item, note: saved.note, refusalID: saved.refusalAttempt + (decides(saved, item) ? "" : ">\(item.id)"),
                                     decision: returned)
            }
            let item = ReviewItem(reviewItemType: "proposal", ticketId: ticket, field: field, title: title(saved) ?? "Proposal",
                                  waitingSince: created, proposalID: saved.proposalID)
            guard waits(item) == true else { return nil }
            return ReviewRefusal(item: item, note: saved.note, refusalID: saved.refusalAttempt, decision: ReturnedDecision(saved, newerVersion: false))
        }
    }
}
