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
    private var item: ReviewItem? { session?.page.first { $0.id == itemID } }
    private var box: ReviewBox? { session?.box(with: itemID) }

    func body(content: Content) -> some View {
        content
            .modifier(DecisionForegroundFade())
            .modifier(DecisionScrollViewport(enabled: visible && item != nil))
            .safeAreaInset(edge: .bottom, spacing: 0) {
                // The inset draws two views on top of each other, which hides the notes behind the buttons.
                if visible, let session, let savedWork, let item, let box {
                    VStack(spacing: 0) { dock(item, in: box, session: session, savedWork: savedWork) }
                        .environment(\.reviewEnded, session.ended(box) { skip(item, session: session, opensNewVersion: $0) })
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
            .onChange(of: item?.id, initial: true) { _, shown in
                if session != nil, shown != itemID { closeArtifacts() }
            }
            .onChange(of: store.connectionSession) { Task { await readAgain() } }
            // Opened before the card's first read finished, which the push cancelled: the dock
            // reads the run itself, so Reply works. Mark read waits for Back, where the card
            // shows the run.
            .task(id: "\(visible)|\(store.connectionSession)") {
                guard visible, isMessage, let session, let savedWork, let box else { return }
                let decision = session.messageDecisions.decision(for: box, savedWork: savedWork)
                if !decision.loaded {
                    let members = box.items.map { store.reviewMessageFacts($0) }
                    await decision.load(item: members[0], members: members, api: store.client)
                }
            }
    }

    /// The covered card does not read again, so a connection that returns reads its Ticket here.
    /// The home can be a newer one by then.
    private func readAgain() async {
        guard visible, !isMessage, sheet == nil, busyAction == nil, let session, let item, session.queue.notices[item.id] == nil else { return }
        await session.decisions.decision(for: item).load(item: item, api: store.client, resources: store.resources, reading: .now)
    }

    @ViewBuilder private func dock(_ item: ReviewItem, in box: ReviewBox, session: ReviewSession, savedWork: ReviewSavedWork) -> some View {
        if isMessage {
            let refusal = box.items.compactMap { session.refusalNotes[$0.id] }.first
            let decision = session.messageDecisions.decision(for: box, savedWork: savedWork)
            if let refusal { notes { ReviewInlineNote(tone: .refused, title: "Refused", text: refusal) } }
            ReviewMessageDock(item: session.lead(of: box), isActive: scenePhase == .active && !store.contentCovered, decision: decision, actions: messageActions,
                              markReadAllowed: decision.presentedThrough != nil,
                              onSkip: { skip(item, session: session) },
                              onResolve: { coverage, afterExit in
                                  let finished = session.finished(in: box)
                                  resolve(finished[0], session: session, afterExit: afterExit) {
                                      if box.together { session.resolve(together: finished) } else { session.resolve(finished[0], coverage: coverage) }
                                  }
                              })
        } else {
            let decision = session.decisions.decision(for: item)
            let refusal = session.returnedDecision(item.id), returned = refusal?.shown(on: decision.ticket)
            let notice = session.queue.notices[item.id]
            if returned?.homeTooOld != true, let olderHome = decision.olderHome {
                notes { ReviewInlineNote(tone: .info, title: olderHome) }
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
            .background(RegularStaffTheme.Web.surface)
    }

    private func skip(_ item: ReviewItem, session: ReviewSession, opensNewVersion: Bool = false) {
        guard !left, session.presents(item, at: presentation ?? -1) else { return }
        left = true
        closeArtifacts()
        withoutAnimation {
            if let box = session.box(with: item.id), session.hasEnded(box) { session.close(box) } else { session.skip(item, store: store) }
        }
    }

    /// Handled here, in the card's order within one turn: the queue holds the card, the
    /// viewers close, then its exit finishes, so the card below never acts on it as well.
    private func resolve(_ item: ReviewItem, session: ReviewSession, afterExit: (() -> Void)?, mark: (() -> Void)? = nil) {
        guard !left, session.presents(item, at: presentation ?? -1) else { afterExit?(); return }
        left = true
        if let mark { mark() } else { session.resolve(item) }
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
