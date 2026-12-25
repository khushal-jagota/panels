import SwiftUI

/// Review owns Skip. The proposal owns its note and explicit decisions.
struct ReviewProposalCard: View {
    let item: ReviewItem
    let isActive: Bool
    let savedWork: ReviewSavedWork
    @Bindable var decision: ReviewDecision
    /// Why a decision on this proposal, or on the version before it, came back.
    let refusal: ReturnedDecision?
    /// Set when the proposal moved to another reviewer while on screen.
    let notice: ReviewNotice?
    @Binding var cardHeight: CGFloat
    let motion: ReviewCardMotion
    let onSkip: (CGFloat?) -> Void
    /// Holds the card from the moment its decision is saved, while a sheet still closes.
    let onHold: () -> Void
    /// The Reviewer sheet closed, so the card follows the queue again.
    var onReviewerClosed: () -> Void = {}
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @State private var sheet: DecisionSheet?
    @Binding var busyAction: String?
    @State private var appeared = false
    private var recap: String? { decision.ticket?.recap ?? store.presentation?.ticketsById[item.ticketId]?.recap }
    /// A notice or a refusal of a proposal that no longer waits turns the decision off.
    private var actionable: Bool { notice == nil && decision.ready }
    /// The connection banner explains a loss, and the card reads again when the server returns.
    private var failureNote: String? {
        guard store.followsChanges else { return nil }
        return decision.failureNote(contact: store.client.serverConnection?.contact)
    }
    private var stamp: String? { store.ticketStamp(item.ticketId) }
    var body: some View {
        ReviewCardFrame(title: decision.ticket?.title ?? item.title, recap: recap, recapTarget: item.recapTarget, inline: true, motion: motion,
                        locked: busyAction != nil || decision.busy, onSkip: onSkip, refresh: { await refresh() }) {
            VStack(alignment: .leading, spacing: 14) {
                if let notice {
                    ReviewInlineNote(tone: .info, title: "Reviewer changed", text: "\(notice.reviewer) reviews this now.")
                }
                if notice == nil, let olderHome = decision.olderHome, refusal?.shown(on: decision.ticket)?.homeTooOld != true {
                    ReviewInlineNote(tone: .info, title: olderHome)
                }
                if let proposal = decision.proposal, let ticket = decision.ticket {
                    VStack(alignment: .leading, spacing: 12) {
                        StageHeader(label: decision.fieldLabel(item.field), reviewerTitle: notice?.reviewer) { EmptyView() } reviewer: { showsFace in
                            reviewer(ticket, showsFace: showsFace)
                        }
                            // The words line up with the proposal. The key reaches into the corner of the card.
                            .padding(.horizontal, -12).padding(.top, -10)
                        ProposalContent(card: proposal.card, text: proposal.body, pages: proposal.pages, lead: true, bleed: 14)
                            .environment(\.answersScope, notice == nil ? AnswersScope(server: LocalStore.server(store.baseURL), ticketID: ticket.id, proposal: proposal) : nil)
                        CommandRunLine(proposal: proposal, ticketID: ticket.id)
                        if proposal.isBrief {
                            WorkerSetupLine(ticket: ticket, refresh: refresh)
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { cardHeight = $0 }
                } else if let failureNote {
                    Text(failureNote).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error)
                    Button("Try again") { Task { await load(.now) } }.panelsScaledFont(size: 13)
                } else if decision.error == nil {
                    ScreenLoadingView(title: "review").frame(height: cardHeight)
                }
                if notice == nil, let error = decision.error, refusal?.shown(on: decision.ticket) == nil, decision.proposal == nil || decision.changed {
                    Text(error).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error)
                    Button(decision.changed ? "Reload proposal" : "Try again") {
                        Task { await store.refresh(); await load(.now, discardDraft: decision.changed) }
                    }.disabled(decision.busy).panelsScaledFont(size: 13)
                }
            }
            .opacity(busyAction != nil ? 0.4 : 1)
        } dock: {
            ReviewProposalDock(isActive: isActive, savedWork: savedWork, decision: decision, refusal: refusal, notice: notice,
                               sheet: $sheet, busyAction: $busyAction, onHold: onHold, onReviewerClosed: onReviewerClosed, onResolve: onResolve)
        }
        .modifier(ProseLinkNavigation(dock: .reviewProposal(itemID: item.id)))
        .onDisappear { decision.choosingReviewer = false }
        // The Ticket's record stays in the view while this card is on screen, so a move
        // to another reviewer can say who reviews it now.
        .navigationDemand("review.card:\(item.id)", selected: ViewOwner(kind: "ticket", id: item.ticketId))
        .task(id: "\(store.baseURL)|\(store.connectionSession)|\(isActive)") {
            guard isActive else { return }
            if refusal != nil { decision.restoreRefusedNote(api: store.client, item: item) }
            let firstAppearance = !appeared; appeared = true
            guard sheet == nil, busyAction == nil, notice == nil || decision.proposal == nil else { return }
            await load(firstAppearance ? .check : .now)
        }
        .reload(onChangeOf: stamp) {
            guard isActive, sheet == nil, busyAction == nil, notice == nil else { return }
            await load(.changed)
        }
    }

    private func reviewer(_ ticket: TicketDetail, showsFace: Bool) -> some View {
        let person = notice?.principal ?? ticket.currentReviewer
        return ReviewerKey(ticket: ticket, stage: ticket.stage, open: sheet == .reviewer, showsFace: showsFace, person: person,
                           name: notice?.reviewer ?? ticket.reviewerRole(person)) {
            guard ticket.reviewerOff == nil else { decision.reviewerPressed = true; return }
            decision.choosingReviewer = true
            sheet = .reviewer
        }
        .accessibilityHint(ticket.reviewerOff ?? "")
        .disabled(!actionable || busyAction != nil)
    }

    private func load(_ reading: ReviewDecision.Reading, discardDraft: Bool = false) async {
        await decision.load(item: item, api: store.client, resources: store.resources, reading: reading, discardDraft: discardDraft)
    }
    private func refresh() async {
        guard notice == nil else { return }
        await load(.now)
    }
}

private extension ReviewDecision {
    func fieldLabel(_ field: String) -> String { manifest?.fields.first(where: { $0.id == field })?.label ?? field.capitalized }
}

/// The proposal controls: the note with its voice recording and attachments, Send back
/// and Approve, and the approval and reviewer sheets. The card and an artifact opened from
/// it each mount one on the card's shared ReviewDecision, so a note typed in either is the
/// same draft. The sheet, the busy action and the exit belong to the screen that mounts it,
/// so a covered card never presents or leaves for the screen on top.
struct ReviewProposalDock: View {
    let isActive: Bool
    let savedWork: ReviewSavedWork
    @Bindable var decision: ReviewDecision
    /// Why a decision on this proposal, or on the version before it, came back.
    let refusal: ReturnedDecision?
    /// Set when the proposal moved to another reviewer while on screen.
    let notice: ReviewNotice?
    @Binding var sheet: DecisionSheet?
    @Binding var busyAction: String?
    /// Holds the card from the moment its decision is saved, while a sheet still closes.
    let onHold: () -> Void
    /// The Reviewer sheet closed, so the card follows the queue again.
    var onReviewerClosed: () -> Void = {}
    /// Leaves once the decision is saved and any sheet has closed.
    let onResolve: (_ afterExit: (() -> Void)?) -> Void
    @Environment(AppStore.self) private var store
    @State private var exit = ReviewCardExit()
    @State private var approval: ReviewDecision.Snapshot?
    @State private var sheetPresented = false
    private var api: APIClient { store.client }
    /// A notice or a refusal of a proposal that no longer waits turns the decision off.
    private var actionable: Bool { notice == nil && decision.ready }
    private var ready: Bool { actionable && sheet == nil }
    private var answers: KeptAnswers.Summary? {
        guard notice == nil, let ticket = decision.ticket, let proposal = decision.proposal else { return nil }
        return KeptAnswers.shared.summary(AnswersScope(server: LocalStore.server(api.baseURL), ticketID: ticket.id, proposal: proposal))
    }
    /// A refusal and a changed proposal say so where the dock's screen shows them.
    private var error: String? { decision.error == refusal?.note || decision.changed ? nil : decision.error }

    var body: some View {
        DecisionVoiceNote(isActive: isActive, draftID: decision.revisionDraftID, canRecord: ready && !decision.busy,
                          savedKey: savedWork.key, savedVoice: savedVoice,
                          refreshSaved: { savedWork.refresh(LocalStore.server(api.baseURL)) },
                          reloadDraft: { decision.refreshVoiceDraft() }) { voice in
            DecisionNoteActions(note: $decision.revisionDraft, showsSendBack: decision.proposal?.allowsSendBack == true,
                                canReturn: decision.canReturn || decision.proposal == nil, ready: ready, approvalOff: decision.approvalOff != nil, ends: decision.finalApproval,
                                busyAction: busyAction, error: error ?? voice.error,
                                noteEnabled: voice.noteEnabled, accessory: voice.accessory,
                                returned: refusal?.shown(on: decision.ticket)?.undelivered(ends: decision.finalApproval),
                                attachments: decision.noteAttachments, answers: answers, takesFiles: !decision.changed, isCommandStage: decision.ticket?.isCommandStage == true,
                                focusRequest: voice.focusRequest, blurRequest: voice.blurRequest,
                                onApprove: openApproval, onSendBack: { Task { await sendBack() } })
        }
        // The first stamp is not a change: the view gets the Ticket's record only after its card asks.
        .onChange(of: decision.ticket.flatMap { store.ticketStamp($0.id) }) { old, _ in if old != nil { decision.ticketChanged() } }
        // A move to another reviewer turns the decision off, an open sheet included.
        .onChange(of: notice != nil) { _, moved in if moved { sheet = nil } }
        .onChange(of: sheet) { _, value in
            if value != nil { sheetPresented = true }
        }
        .decisionSheets($sheet, ticket: sheet == .approve ? approval?.ticket : decision.ticket,
            manifest: sheet == .approve ? approval?.manifest : decision.manifest, note: approval?.guidance?.text,
            onDismiss: approvalSheetDismissed,
            approve: { ceiling, holder in
                guard let approval else { throw APIError(status: 0, message: "The proposal changed. Review it again.") }
                busyAction = "approve"
                if await saveApproval(approval, ceiling: ceiling, holder: holder) { finishApproval() }
                else {
                    busyAction = nil
                    throw APIError(status: 0, message: decision.error ?? "The decision could not be saved.")
                }
            },
            setReviewer: { ticket, holder, note in
                guard notice == nil else { return }
                // The card is busy while the change saves, so a swiped-away sheet cannot
                // open Approve on a proposal that is about to move.
                busyAction = "reviewer"; decision.movingReviewer = true
                let current: TicketDetail?
                do { current = try await decision.scopeChange.save(api: api, ticket: ticket, holder: holder, note: note) }
                catch { busyAction = nil; decision.movingReviewer = false; throw error }
                reviewerSaved(current, ticketID: ticket.id, holder: holder)
            },
            reviewerFound: { reviewerSaved($0, ticketID: $0.id, holder: $1) })
    }

    /// The home holds the new Reviewer, from this save or as a check found it. `current` is nil
    /// when the read after the save failed.
    private func reviewerSaved(_ current: TicketDetail?, ticketID: String, holder: Principal) {
        decision.reviewerChanged(ticketID, current: current, resources: store.resources)
        // Moved to someone else here: the card is held so the move reads as
        // the owner's, not as a notice, and leaves once the sheet closes. The stream
        // can close the sheet first, so a save that finds it closed leaves now.
        // Leaving clears the busy state.
        if holder.kind != "owner" { onHold(); if exit.saved(sheetOpen: sheet != nil) { leave() } }
        else { busyAction = nil }
        decision.movingReviewer = false
        // The change is saved, so the sheet closes now. The refresh can take a
        // slow connection's full timeout, and it finishes in the background.
        Task {
            await store.refresh()
            if current == nil, holder.kind == "owner", let fresh = try? await api.ticket(ticketID) { decision.acceptScopeRead(fresh) }
        }
    }

    private func approvalSheetDismissed() {
#if DEBUG && targetEnvironment(simulator)
        if ApprovalFixture.enabled, approval != nil {
            Task { await ApprovalFixture.holdDismissal(); finishDismissal() }
            return
        }
#endif
        finishDismissal()
    }

    private func finishDismissal() {
        sheetPresented = false
        if exit.dismissed() { leave() }
        approval = nil
        if decision.choosingReviewer { decision.choosingReviewer = false; onReviewerClosed() }
    }

    private func openApproval() {
        guard ready, busyAction == nil, let captured = decision.captureApproval(api: api) else { return }
        // A read-ahead or a change that arrived under a sheet can leave an older plan here.
        let current = store.followsChanges
            && decision.planIsCurrent(store.resources)
        if captured.manifest.approvesInOneTap(captured.ticket, isCurrent: current) {
            Haptics.prepare(.success)
            busyAction = "approve"
            let shown = decision.error
            Task {
                if await saveApproval(captured) { Haptics.play(.success); finishApproval() }
                else { busyAction = nil; Haptics.playError(shown: shown, now: decision.error) }
            }
        } else {
            approval = captured
            sheetPresented = true
            sheet = .approve
        }
    }

    private func saveApproval(_ approval: ReviewDecision.Snapshot, ceiling: String? = nil, holder: Principal? = nil) async -> Bool {
        await decision.approve(approval, api: api, ceiling: ceiling, holder: holder, isCurrent: {
            store.permitsApproval(server: approval.server, ticket: approval.ticket, proposal: approval.proposal)
        }, didSave: onHold)
    }

    /// The direct path and the sheet's action each play the approval's success.
    private func finishApproval() {
        // The shared sheet dismisses itself after a successful confirmation.
        if exit.saved(sheetOpen: sheetPresented) { leave() }
    }
    private func sendBack() async {
        busyAction = "back"; Haptics.prepare(.success)
        let shown = decision.error
        if await decision.sendBack(api: api, message: decision.revisionDraft) { complete() }
        else { busyAction = nil; Haptics.playError(shown: shown, now: decision.error) }
    }
    /// The decision is saved: the card leaves now, or once its sheet has closed.
    private func complete() {
        Haptics.play(.success)
        // The decision is saved, so the saved work hides the card from now on.
        onHold()
        if exit.saved(sheetOpen: sheet != nil) { leave() } else { sheet = nil }
    }
    private func leave() { onResolve { busyAction = nil } }
    private func savedVoice() -> [PendingWork] {
        decision.revisionDraftID.map { savedWork.voice(LocalStore.server(api.baseURL), draftID: $0) } ?? []
    }
}
