import SwiftUI

struct ReviewArtifactDock: ViewModifier {
    let itemID: String
    let isMessage: Bool
    @Environment(AppStore.self) private var store
    @Environment(ReviewSession.self) private var session: ReviewSession?
    @Environment(ReviewSavedWork.self) private var savedWork: ReviewSavedWork?
    @Environment(\.closeArtifacts) private var closeArtifacts
    @Environment(\.scenePhase) private var scenePhase
    @State private var visible = false
    @State private var presentation: Int?
    @State private var sheet: DecisionSheet?
    @State private var busyAction: String?
    @State private var messageActions = ReviewMessageActions()
    @State private var held: ReviewItem?
    @State private var left = false
    private var item: ReviewItem? { session?.shown.flatMap { $0.id == itemID ? $0 : nil } }

    func body(content: Content) -> some View {
        content
            .modifier(DecisionForegroundFade())
            .modifier(DecisionScrollViewport(enabled: visible && item != nil))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if visible, let session, let savedWork, let item { dock(item, session: session, savedWork: savedWork) }
            }
            .onAppear { visible = true; presentation = session?.exits }
            .onDisappear {
                visible = false
                // A card removed under an open sheet after the save must still leave.
                if let held, let session { resolve(held, session: session, afterExit: nil) }
            }
            .onChange(of: session?.shown?.id, initial: true) { _, shown in
                if session != nil, shown != itemID { closeArtifacts() }
            }
            // If the push cancelled the card's first read, the dock reads the run itself; Mark
            // read waits for Back, where the card shows it.
            .task(id: "\(visible)|\(store.connectionSession)") {
                guard visible, isMessage, let session, let savedWork, let item else { return }
                let decision = session.messageDecisions.decision(for: item, savedWork: savedWork)
                if !decision.loaded {
                    await decision.load(item: store.reviewMessageFacts(item), api: store.client)
                }
            }
    }

    @ViewBuilder private func dock(_ item: ReviewItem, session: ReviewSession, savedWork: ReviewSavedWork) -> some View {
        let refusal = session.refusalNotes[item.id]
        if isMessage {
            let decision = session.messageDecisions.decision(for: item, savedWork: savedWork)
            if let refusal, decision.attempt?.state != .failed { notes { ReviewInlineNote(tone: .refused, title: "Refused", text: refusal) } }
            ReviewMessageDock(item: item, isActive: scenePhase == .active && !store.contentCovered, decision: decision, actions: messageActions,
                              markReadAllowed: decision.presentedThrough != nil,
                              onSkip: { skip(item, session: session) },
                              onResolve: { through, afterExit in resolve(item, session: session, afterExit: afterExit, replyThrough: through) })
        } else {
            let decision = session.decisions.decision(for: item)
            let notice = session.notice?.item.id == item.id ? session.notice : nil
            if notice != nil || refusal != nil || decision.changed {
                notes {
                    if let notice { ReviewInlineNote(tone: .info, title: "Reviewer changed", text: "\(notice.reviewer) reviews this now.") }
                    if let refusal { ReviewInlineNote(tone: .refused, title: "Refused", text: refusal) }
                    else if decision.changed, let error = decision.error {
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
    private func resolve(_ item: ReviewItem, session: ReviewSession, afterExit: (() -> Void)?, replyThrough: Int? = nil) {
        guard !left, session.presents(item, at: presentation ?? -1) else { afterExit?(); return }
        left = true
        session.resolve(item, replyThrough: replyThrough)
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
