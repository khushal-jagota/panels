import SwiftUI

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
                else { decision.current = nil; decision.sheet = nil; decision.savedDecision = nil }
            }
            .onChange(of: presentation.ticket.stageReviewers) { _, _ in decision.current = presentation.ticket }
            .onChange(of: presentation.ticket.ceilingHolder) { _, _ in decision.current = presentation.ticket }
            .onAppear { decision.noteAttachments.reloadDraft() }
            .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in
                guard let proposal else { return }
                decision.refresh(ticketID: presentation.ticket.id, proposal: proposal)
                if ["sent", "failed"].contains(decision.savedDecision?.state ?? "") { Task { await refresh() } }
            }
            .decisionSheets($decision.sheet, ticket: decision.snapshot?.ticket,
                manifest: decision.snapshot?.manifest,
                note: decision.snapshot?.guidance?.text,
                onDismiss: {},
                approve: { ceiling, holder in
                    guard let snapshot = decision.snapshot else { throw APIError(status: 0, message: "The proposal changed. Review it again.") }
                    try await decision.approve(snapshot, ceiling: ceiling, holder: holder) {
                        store.permitsApproval(server: snapshot.server, ticket: snapshot.ticket, proposal: snapshot.proposal)
                    }
                })
    }
}

struct TicketDecisionDock: View {
    let presentation: TicketPresentation
    let proposal: TicketProposal
    @Bindable var decision: TicketDecisionState
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var now = Date.now
    private var nextStage: String? { presentation.manifest.advance?[presentation.ticket.stage] }

    private var ready: Bool {
        nextStage != nil && !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client)
    }
    private var returned: ReturnedDecision? { decision.returned?.shown(on: presentation.ticket) }
    private var approvalOff: String? { ReviewWorkerManifest(workflow: presentation.manifest).approvalOff(presentation.ticket) }
    private var server: String { LocalStore.server(store.baseURL) }
    /// The same rule as Review. A saved or outdated copy of the Ticket opens the sheet.
    private var approvesInOneTap: Bool {
        let read = store.resources.handle(TicketResources.detail(presentation.ticket.id))
        return ReviewWorkerManifest(workflow: presentation.manifest).approvesInOneTap(presentation.ticket,
            isCurrent: !read.isStale && store.followsChanges
                && read.value?.detail.stageReviewers == presentation.ticket.stageReviewers)
    }

    var body: some View {
        Group {
            if let saved = decision.savedDecision,
               let status = saved.decisionStatus(banner: store.serverConnection.banner, now: now, ends: presentation.finalApproval) {
                SavedDecisionView(status: status, approval: saved.kind == PendingWork.Kind.approval.rawValue, note: decision.noteAttachments.draft,
                                  attachments: decision.noteAttachments.attachments,
                                  undo: saved.canUndo ? { Task { await decision.undo() } } : nil)
            } else {
                VStack(spacing: 10) {
                    if let approvalOff, returned?.homeTooOld != true { ReviewInlineNote(tone: .info, title: approvalOff) }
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
        @Bindable var note = decision.noteAttachments
        return DecisionVoiceNote(isActive: scenePhase == .active, draftID: decision.noteAttachments.voiceDraftID, canRecord: ready && decision.busyAction == nil,
                          savedKey: LocalStore.shared.outgoingRevision(server),
                          savedVoice: { decision.noteAttachments.voiceDraftID.map { Outbox.shared.entries(server, draftID: $0) } ?? [] },
                          refreshSaved: {}, reloadDraft: { decision.noteAttachments.reloadDraft() }) { (voice: DecisionVoiceParts) -> DecisionNoteActions in
            DecisionNoteActions(note: $note.decisionText, showsSendBack: proposal.allowsSendBack,
                canReturn: presentation.ticket.canSendBack, ready: ready, approvalOff: approvalOff != nil, ends: presentation.finalApproval,
                busyAction: decision.busyAction, error: decision.error ?? voice.error,
                noteEnabled: !decision.pending && decision.matches(presentation: presentation, proposal: proposal, api: store.client) && voice.noteEnabled, accessory: voice.accessory,
                returned: returned?.undelivered(ends: presentation.finalApproval),
                attachments: decision.noteAttachments,
                answers: KeptAnswers.shared.summary(AnswersScope(server: server, ticketID: presentation.ticket.id, proposal: proposal)), isCommandStage: presentation.ticket.isCommandStage,
                focusRequest: voice.focusRequest, blurRequest: voice.blurRequest,
                onFocus: { decision.noteFocused = $0 },
                onApprove: {
                    let snapshot = decision.capture(presentation: presentation, proposal: proposal, api: store.client)
                    if approvesInOneTap {
                        Haptics.prepare(.success)
                        let shown = decision.error
                        Task {
                            do {
                                try await decision.approve(snapshot) {
                                    store.permitsApproval(server: snapshot.server, ticket: snapshot.ticket, proposal: snapshot.proposal)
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
