import SwiftUI
import Observation

/// Both pieces of the Ticket decision share the exact proposal and saved note.
@MainActor @Observable final class TicketDecisionState {
    var guidance = "" {
        didSet {
            guard !restoring, let server, let identity, guidance != oldValue else { return }
            LocalStore.shared.saveDraft(guidance, server: server, id: identity + ":guidance")
        }
    }
    var sheet: DecisionSheet?
    /// The note holds the keyboard.
    var noteFocused = false
    var busyAction: String?
    var error: String?
    var savedDecision: OutgoingStore.Summary?
    /// Why the last decision here came back, until the next one is saved.
    var returned: ReturnedDecision? { savedDecision.flatMap { $0.refused ? ReturnedDecision($0) : nil } }
    var snapshot: Snapshot?
    /// The note's pictures and files, kept beside its words under the same draft
    /// identity as Review's note for this proposal.
    let noteAttachments = ConversationModel()
    private var server: String?
    private var identity: String?
    /// The note's draft, the same one Review's note for this proposal uses.
    var noteDraftID: String? { identity.map { $0 + ":guidance" } }
    private var restoring = false
    /// True while the note's pictures and files are prepared for a decision, so an
    /// unrelated outbox change does not unlock the note meanwhile.
    private var preparing = false

    struct Snapshot {
        let presentation: TicketPresentation
        let proposal: TicketProposal
        let api: APIClient
        let guidance: DecisionGuidance?
        var server: String { LocalStore.server(api.baseURL) }
        var identity: String { DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal) }
        var label: String { presentation.manifest.fields.first { $0.id == proposal.field }?.label ?? proposal.field }
    }

    var pending: Bool {
        savedDecision.map { !$0.refused } ?? false
    }

    func load(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) {
        let nextServer = LocalStore.server(api.baseURL)
        let nextIdentity = DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
        if server != nextServer || identity != nextIdentity {
            sheet = nil
            restoring = true
            server = nextServer; identity = nextIdentity
            // The version that opens takes a refused decision with its note. One that is open
            // when the refusal arrives stays as it is.
            guidance = DecisionGuidance.restoreNote(server: nextServer, ticketID: presentation.ticket.id, proposal: proposal, takesRefused: true)
            noteAttachments.restore(owner: .ticket(presentation.ticket.id), api: api, draftID: nextIdentity + ":guidance", recoverConversationID: false)
            restoring = false
            busyAction = nil; error = nil; snapshot = nil; preparing = false
        }
        refresh(presentation: presentation, proposal: proposal)
    }

    /// Reads the note again as the page shows, since Review edits the same draft.
    func reloadNote() {
        guard let server, let identity else { return }
        let saved = LocalStore.shared.draft(server: server, id: identity + ":guidance") ?? ""
        if saved != guidance { restoring = true; guidance = saved; restoring = false }
        noteAttachments.reloadDraft()
    }

    func matches(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Bool {
        server == LocalStore.server(api.baseURL) && identity == DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: proposal)
    }

    func refresh(presentation: TicketPresentation, proposal: TicketProposal) {
        guard let server else { return }
        let facts = (try? LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: presentation.ticket.id)) ?? []
        savedDecision = facts.last {
            $0.proposalField == proposal.field && $0.proposalID == proposal.proposalID && $0.proposalCreatedAt == proposal.createdAt
        }
        if !pending && !preparing { busyAction = nil }
    }

    /// The outbox change brings the note and its buttons back.
    func undo() async {
        guard let server, let savedDecision, savedDecision.canUndo else { return }
        // A failed save shows above the page.
        _ = try? await Outbox.shared.undoDecision(savedDecision.id, server: server)
    }

    func capture(presentation: TicketPresentation, proposal: TicketProposal, api: APIClient) -> Snapshot {
        let server = LocalStore.server(api.baseURL)
        let value = Snapshot(presentation: presentation, proposal: proposal, api: api,
            guidance: DecisionGuidance.capture(text: guidance, server: server, ticketID: presentation.ticket.id,
                proposal: proposal, loadedServer: self.server, loadedIdentity: self.identity))
        snapshot = value
        return value
    }

    func approve(_ snapshot: Snapshot, ceiling: String? = nil, holder: Principal? = nil,
                 isCurrent: () -> Bool) async throws {
        guard isCurrent() else { throw Self.changed }
        try beginDecision(snapshot, action: "approve")
        defer { if matches(snapshot) { preparing = false } }
        let approval = ReviewApproval(proposalID: snapshot.proposal.proposalID,
            nextCeiling: snapshot.presentation.finalApproval ? nil : ceiling,
            nextHolder: snapshot.presentation.finalApproval ? nil : holder,
            expectedStageReviewers: snapshot.presentation.ticket.stageReviewers)
        let attachments = try await preparedAttachments(snapshot)
        // The draft identity goes with pictures and files even without words, so an
        // applied receipt can clear them from the note.
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval,
            ticketID: snapshot.presentation.ticket.id, proposal: snapshot.proposal, approval: approval,
            guidance: snapshot.guidance?.text, draftID: snapshot.guidance?.draftID ?? (attachments.isEmpty ? nil : snapshot.identity + ":guidance"),
            ticketTitle: snapshot.presentation.ticket.title, proposalFieldLabel: snapshot.label)
        work.decisionConversationID = snapshot.presentation.ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        do {
            let frozen = try await Outbox.shared.prepareApproval(work, server: snapshot.server,
                noteCapturedAt: snapshot.guidance?.capturedAt ?? work.created, attachmentsCapturedAt: work.created)
            guard matches(snapshot), isCurrent() else { throw Self.changed }
            try await Outbox.shared.saveApproval(frozen, proposal: snapshot.proposal, api: snapshot.api) {
                guard matches(snapshot) else { return }
                error = nil
                refresh(presentation: snapshot.presentation, proposal: snapshot.proposal)
            }
        } catch {
            guard matches(snapshot) else { throw Self.changed }
            busyAction = nil
            self.error = error.localizedDescription
            throw error
        }
    }

    func sendBack(_ snapshot: Snapshot) async throws {
        guard snapshot.proposal.field != "brief", snapshot.presentation.ticket.canSendBack else { return }
        try beginDecision(snapshot, action: "back")
        defer { if matches(snapshot) { preparing = false } }
        let attachments = try await preparedAttachments(snapshot)
        guard snapshot.guidance != nil || !attachments.isEmpty else { busyAction = nil; return }
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .sendBack,
            ticketID: snapshot.presentation.ticket.id, proposal: snapshot.proposal, guidance: snapshot.guidance?.text ?? "",
            draftID: snapshot.identity + ":guidance",
            ticketTitle: snapshot.presentation.ticket.title, proposalFieldLabel: snapshot.label)
        work.decisionConversationID = snapshot.presentation.ticket.conversationId
        work.decisionAttachments = attachments.isEmpty ? nil : attachments
        try enqueue(work, snapshot: snapshot, action: "back")
    }

    private func matches(_ snapshot: Snapshot) -> Bool {
        server == snapshot.server && identity == snapshot.identity
    }

    private func beginDecision(_ snapshot: Snapshot, action: String) throws {
        guard matches(snapshot) else { throw Self.changed }
        guard busyAction == nil else { throw CancellationError() }
        busyAction = action
        preparing = true
        error = nil
    }

    /// The note and its actions stay locked while the files prepare and the decision saves.
    private func preparedAttachments(_ snapshot: Snapshot) async throws -> [ConversationSend.Piece] {
        let pieces: [ConversationSend.Piece]
        do { pieces = try await noteAttachments.preparedContent().filter { $0.piece != "text" } }
        catch {
            // Another proposal loaded meanwhile: its card keeps its own state.
            guard matches(snapshot) else { throw Self.changed }
            busyAction = nil
            let message = error is CancellationError ? "A photo is still being prepared." : error.localizedDescription
            self.error = message
            throw APIError(status: 0, message: message)
        }
        guard matches(snapshot) else { throw Self.changed }
        return pieces
    }
    private static let changed = APIError(status: 0, message: "The proposal changed. Review it again.")

    private func enqueue(_ work: PendingWork, snapshot: Snapshot, action: String) throws {
        do {
            let facts = try LocalStore.shared.outgoing.decisionSummaries(server: snapshot.server, ticketID: snapshot.presentation.ticket.id)
            guard !facts.contains(where: {
                $0.proposalField == snapshot.proposal.field && $0.proposalID == snapshot.proposal.proposalID
                    && $0.proposalCreatedAt == snapshot.proposal.createdAt
                    && !$0.refused
            }) else { throw APIError(status: 0, message: "This proposal already has a saved decision.") }
        } catch { if !pending { busyAction = nil }; self.error = error.localizedDescription; throw error }
        busyAction = action
        do {
            try Outbox.shared.enqueue(work, api: snapshot.api)
            error = nil
            refresh(presentation: snapshot.presentation, proposal: snapshot.proposal)
        } catch { busyAction = nil; self.error = error.localizedDescription; throw error }
    }
}

/// Stay subscribed while the stage is closed. The Reviewer key still works there.
struct TicketDecisionHost: ViewModifier {
    let presentation: TicketPresentation
    @Bindable var decision: TicketDecisionState
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store

    func body(content: Content) -> some View {
        let proposal = presentation.ticket.pendingProposal
        let identity = proposal.map { DecisionGuidance.draftIdentity(ticketID: presentation.ticket.id, proposal: $0) } ?? ""
        content
            .onChange(of: LocalStore.server(store.baseURL) + identity, initial: true) { _, _ in
                if let proposal { decision.load(presentation: presentation, proposal: proposal, api: store.client) }
                // Its proposal is gone, so nothing on this page waits for that decision any more.
                else { decision.sheet = nil; decision.savedDecision = nil }
            }
            .onAppear { decision.reloadNote() }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
                guard let proposal else { return }
                decision.refresh(presentation: presentation, proposal: proposal)
                if ["sent", "failed"].contains(decision.savedDecision?.state ?? "") { Task { await refresh() } }
            }
            .decisionSheets($decision.sheet, ticket: decision.snapshot?.presentation.ticket,
                manifest: decision.snapshot.map { ReviewWorkerManifest(workflow: $0.presentation.manifest) },
                note: decision.snapshot?.guidance?.text,
                onDismiss: {},
                approve: { ceiling, holder in
                    guard let snapshot = decision.snapshot else { throw APIError(status: 0, message: "The proposal changed. Review it again.") }
                    try await decision.approve(snapshot, ceiling: ceiling, holder: holder) {
                        store.permitsApproval(server: snapshot.server, ticket: snapshot.presentation.ticket, proposal: snapshot.proposal)
                    }
                })
    }
}

/// The docked message box rides on the keyboard. The system scrolls a focused field clear of the
/// keyboard only, so the page scrolls the note and its buttons clear of the message box too.
struct TicketNoteInSight: ViewModifier {
    static let target = "ticket-decision"
    let decision: TicketDecisionState
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Room: Equatable { var covered: CGFloat; var content: CGFloat }

    func body(content: Content) -> some View {
        ScrollViewReader { proxy in
            content
                .onScrollGeometryChange(for: Room.self) { Room(covered: $0.contentInsets.bottom, content: $0.contentSize.height) } action: { old, new in
                    if new.covered > old.covered || new.content > old.content { show(proxy) }
                }
                .onChange(of: decision.noteFocused) { _, _ in if ConversationKeyboard.shared.up { show(proxy) } }
        }
    }

    private func show(_ proxy: ScrollViewProxy) {
        guard decision.noteFocused else { return }
        withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { proxy.scrollTo(Self.target) }
    }
}

struct TicketDecisionDock: View {
    let presentation: TicketPresentation
    let proposal: TicketProposal
    @Bindable var decision: TicketDecisionState
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    /// Moves on once, when the first moments after a decision are over.
    @State private var now = Date.now
    private var nextStage: String? { presentation.manifest.advance?[presentation.ticket.stage] }

    private var ready: Bool {
        nextStage != nil && !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client)
    }
    private var approvalOff: String? { ReviewWorkerManifest(workflow: presentation.manifest).approvalOff(presentation.ticket) }
    private var server: String { LocalStore.server(store.baseURL) }
    /// The same rule as Review. A saved or outdated copy of the Ticket opens the sheet.
    private var approvesInOneTap: Bool {
        let read = store.resources.handle(TicketResources.detail(presentation.ticket.id))
        return ReviewWorkerManifest(workflow: presentation.manifest).approvesInOneTap(presentation.ticket,
            isCurrent: !read.isStale && store.connection == "Following changes"
                && read.value?.detail.stageReviewers == presentation.ticket.stageReviewers)
    }

    var body: some View {
        Group {
            if let saved = decision.savedDecision,
               let status = saved.decisionStatus(banner: store.serverConnection.banner, now: now, ends: presentation.finalApproval) {
                SavedDecisionView(status: status, approval: saved.kind == PendingWork.Kind.approval.rawValue, note: decision.guidance,
                                  attachments: decision.noteAttachments.attachments,
                                  undo: saved.canUndo ? { Task { await decision.undo() } } : nil)
            } else {
                VStack(spacing: 10) {
                    DecisionReason(returned: decision.returned?.shown(on: presentation.ticket), ends: presentation.finalApproval, olderHome: approvalOff)
                    noteAndActions
                }
            }
        }
        .task(id: decision.savedDecision?.id) {
            now = .now
            guard let created = decision.savedDecision?.created else { return }
            let left = created.addingTimeInterval(ServerConnectionBannerTiming.show).timeIntervalSinceNow
            guard left > 0 else { return }
            do { try await Task.sleep(for: .seconds(left)) } catch { return }
            now = .now
        }
    }

    private var noteAndActions: some View {
        DecisionVoiceNote(isActive: scenePhase == .active, draftID: decision.noteDraftID, canRecord: ready && decision.busyAction == nil,
                          savedKey: LocalStore.shared.outgoingRevision(server),
                          savedVoice: { decision.noteDraftID.map { Outbox.shared.entries(server, draftID: $0) } ?? [] },
                          refreshSaved: {}, reloadDraft: { decision.reloadNote() }) { (voice: DecisionVoiceParts) -> DecisionNoteActions in
            DecisionNoteActions(note: $decision.guidance, showsSendBack: proposal.field != "brief",
                canReturn: presentation.ticket.canSendBack, ready: ready, approvalOff: approvalOff != nil, ends: presentation.finalApproval,
                busyAction: decision.busyAction, error: decision.error ?? voice.error,
                noteEnabled: !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client) && voice.noteEnabled, accessory: voice.accessory,
                attachments: decision.noteAttachments, isCommandStage: presentation.ticket.isCommandStage,
                focusRequest: voice.focusRequest, blurRequest: voice.blurRequest,
                onFocus: { decision.noteFocused = $0 },
                onApprove: {
                    let snapshot = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                    if approvesInOneTap {
                        // The decision shows its own failure on the card.
                        Haptics.prepare(.success)
                        let shown = decision.error
                        Task {
                            do {
                                try await decision.approve(snapshot) {
                                    store.permitsApproval(server: snapshot.server, ticket: snapshot.presentation.ticket, proposal: snapshot.proposal)
                                }
                                Haptics.play(.success)
                            } catch { Haptics.playError(shown: shown, now: decision.error) }
                        }
                    } else {
                        decision.sheet = .approve
                    }
                }, onSendBack: {
                    let snapshot = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                    Haptics.prepare(.success)
                    let shown = decision.error
                    Task {
                        do { try await decision.sendBack(snapshot); Haptics.play(.success) }
                        catch { Haptics.playError(shown: shown, now: decision.error) }
                    }
                })
        }
    }
}

/// Only a link from this proposal can mount its controls under a file.
struct TicketArtifactDecision: View {
    let ticketID: String
    let source: TicketProposal
    @Environment(AppStore.self) private var store
    @State private var decision = TicketDecisionState()
    private var resource: ResourceHandle<TicketRead> { store.resources.handle(TicketResources.detail(ticketID)) }

    var body: some View {
        Group {
            if let ticket = resource.value?.detail, let workflow = ticket.workflow,
               let proposal = ticket.pendingProposal, proposal.sameContent(as: source) {
                let presentation = TicketPresentation(ticket: ticket, manifest: workflow)
                ReviewDock {
                    TicketDecisionDock(presentation: presentation, proposal: proposal, decision: decision)
                }
                .modifier(TicketDecisionHost(presentation: presentation, decision: decision) {
                    await resource.refreshNow(); await store.refresh()
                })
            }
        }
        .resourceDemand(resource)
    }
}
