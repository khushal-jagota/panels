import SwiftUI

/// A Review card's own dock under an artifact opened from it: the proposal's note and
/// decision row, or the message's reply and Mark read, on the card's shared decision. Only
/// the viewer on top mounts it. A decision, Return, Skip, reply or Mark read here closes
/// every artifact viewer back to Review, and the queue moves on as if the card did it. The
/// viewers also close when the card stops being the one Review shows.
struct ReviewArtifactDock: ViewModifier {
    let itemID: String
    let isMessage: Bool
    @Environment(AppStore.self) private var store
    @Environment(ReviewSession.self) private var session: ReviewSession?
    @Environment(ReviewSavedWork.self) private var savedWork: ReviewSavedWork?
    @Environment(\.closeArtifacts) private var closeArtifacts
    @Environment(\.scenePhase) private var scenePhase
    @State private var visible = false
    /// Each viewer names its own demand, so one that closes does not end the next one's.
    @State private var viewer = UUID()
    @State private var presentation: Int?
    @State private var sheet: DecisionSheet?
    @State private var busyAction: String?
    @State private var messageActions = ReviewMessageActions()
    /// The card whose decision is saved, held by the queue until it leaves.
    @State private var held: ReviewItem?
    @State private var left = false
    private var item: ReviewItem? { session?.shown.flatMap { $0.id == itemID ? $0 : nil } }

    func body(content: Content) -> some View {
        content
            .modifier(DecisionForegroundFade())
            .modifier(DecisionScrollViewport(enabled: visible && item != nil))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                // The inset draws two views on top of each other, which hides the notes behind the buttons.
                if visible, let session, let savedWork, let item {
                    VStack(spacing: 0) { dock(item, session: session, savedWork: savedWork) }
                }
            }
            // The covered card stops asking for its Ticket, so the artifact on top asks for it.
            .navigationDemand("review.artifact:\(viewer)", selected: isMessage ? nil : item.map { ViewOwner(kind: "ticket", id: $0.ticketId) })
            .onAppear { visible = true; presentation = session?.exits }
            .onDisappear {
                visible = false
                // Removed under an open sheet after the save: the card still leaves.
                if let held, let session { resolve(held, session: session, afterExit: nil) }
            }
            // Also on appear: a page path restored on return can hold a card that has gone.
            .onChange(of: session?.shown?.id, initial: true) { _, shown in
                if session != nil, shown != itemID { closeArtifacts() }
            }
            .onChange(of: store.connectionSession) { Task { await readAgain() } }
            // Opened before the card's first read finished, which the push cancelled: the dock
            // reads the run itself, so Reply works. Mark read waits for Back, where the card
            // shows the run.
            .task(id: "\(visible)|\(store.connectionSession)") {
                guard visible, isMessage, let session, let savedWork, let item else { return }
                let decision = session.messageDecisions.decision(for: item, savedWork: savedWork)
                if !decision.loaded {
                    await decision.load(item: store.reviewMessageFacts(item), api: store.client)
                }
            }
    }

    /// The covered card does not read again, so a connection that returns reads its Ticket here.
    /// The home can be a newer one by then.
    private func readAgain() async {
        guard visible, !isMessage, sheet == nil, busyAction == nil, let session, let item, session.notice?.item.id != item.id else { return }
        await session.decisions.decision(for: item).load(item: item, api: store.client, stamp: { store.ticketStamp(item.ticketId) })
    }

    @ViewBuilder private func dock(_ item: ReviewItem, session: ReviewSession, savedWork: ReviewSavedWork) -> some View {
        if isMessage {
            let refusal = session.refusalNotes[item.id]
            let decision = session.messageDecisions.decision(for: item, savedWork: savedWork)
            // A refused reply shows its reason in its composer; a refused Mark read here.
            if let refusal, decision.attempt?.state != .failed { notes { ReviewInlineNote(tone: .refused, title: "Refused", text: refusal) } }
            ReviewMessageDock(item: item, isActive: scenePhase == .active && !store.contentCovered, decision: decision, actions: messageActions,
                              markReadAllowed: decision.presentedThrough != nil,
                              onSkip: { skip(item, session: session) },
                              onResolve: { coverage, afterExit in resolve(item, session: session, afterExit: afterExit, coverage: coverage) })
        } else {
            let decision = session.decisions.decision(for: item)
            let refusal = session.returnedDecision(item.id), returned = refusal?.shown(on: decision.ticket)
            let notice = session.notice?.item.id == item.id ? session.notice : nil
            let olderHome = notice == nil ? decision.olderHome : nil
            if notice != nil || returned != nil || olderHome != nil || decision.changed {
                notes {
                    if let notice { ReviewInlineNote(tone: .info, title: "Reviewer changed", text: "\(notice.reviewer) reviews this now.") }
                    DecisionReason(returned: returned, ends: decision.finalApproval, olderHome: olderHome)
                    if notice == nil, returned == nil, decision.changed, let error = decision.error {
                        Text(error).textSelection(.enabled).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.error).frame(maxWidth: .infinity, alignment: .leading)
                    }
                }
            }
            ReviewDock {
                Button("Skip") { skip(item, session: session) }
                    .accessibilityIdentifier("review.skip")
                    .disabled(busyAction != nil || decision.busy)
                    .frame(maxWidth: .infinity, alignment: .trailing)
                ReviewProposalDock(isActive: scenePhase == .active && !store.contentCovered, savedWork: savedWork, decision: decision, refusal: refusal, notice: notice,
                               sheet: $sheet, busyAction: $busyAction,
                               onHold: {
                                   guard session.presents(item, at: presentation ?? -1) else { return }
                                   held = item; session.resolve(item)
                               },
                               onResolve: { resolve(item, session: session, afterExit: $0) })
            }
        }
    }

    private func notes<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        VStack(spacing: 10) { content() }
            .padding(.horizontal, 18).padding(.top, 12)
            .background(PanelsTheme.Web.surface)
    }

    private func skip(_ item: ReviewItem, session: ReviewSession) {
        guard !left, session.presents(item, at: presentation ?? -1) else { return }
        left = true
        closeArtifacts()
        withoutAnimation { session.skip(item, store: store) }
    }

    /// Handled here, in the card's order within one turn: the queue holds the card, the
    /// viewers close, then its exit finishes, so the card below never acts on it as well.
    private func resolve(_ item: ReviewItem, session: ReviewSession, afterExit: (() -> Void)?, coverage: ReviewQueue.Coverage = .card) {
        guard !left, session.presents(item, at: presentation ?? -1) else { afterExit?(); return }
        left = true
        session.resolve(item, coverage: coverage)
        closeArtifacts()
        afterExit?()
        withoutAnimation { session.finishExit(item) }
        Task { await store.refresh() }
    }

    private func withoutAnimation(_ change: () -> Void) {
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction, change)
    }
}
