import SwiftUI
import UIKit
import UserNotifications

/// One destination is on screen and mounted at a time, in its own NavigationStack.
/// The shell keeps every destination's page path, so a return shows the page left.
struct AppShell: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationController.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var updateRequired = false
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    @State private var rowActions = RowActions()
    @State private var destination: AppDestination = .review
    @State private var paths: [AppDestination: [AppRoute]] = [:]
    /// The Sidebar's offset lives in this object, so a moving finger redraws the Sidebar, not the shell.
    @State private var sidebar = SidebarPresentation()
    /// The panel's width, from the shell's geometry, for the Sidebar button.
    @State private var sidebarWidth: CGFloat = 0
    /// The time that iOS gives to a save after the app leaves the screen.
    @State private var savingTime = UIBackgroundTaskIdentifier.invalid
    /// Card closes still sliding over the page they opened.
    @State private var arrivals = 0
    /// The last card close. A later destination drops its page switch.
    @State private var cardClose: SidebarCardClose?
    /// Screen tests only: the network path that `ConnectionTestHooks` fakes.
    @State private var fakeNetwork = ConnectionTestHooks.networkAvailable
    private var networkAvailable: Bool { fakeNetwork ?? Outbox.shared.networkAvailable }

    private var currentPath: [AppRoute] { paths[destination] ?? [] }
    /// The server-owned Review queue. Version probing refreshes it on every change signal.
    private var reviewQueue: ResourceHandle<ReviewQueueResponse> { store.reviewQueueResource }

    private var cardRequests: [SidebarCard] {
        var cards: [SidebarCard] = []
        if let status = store.updateStatus {
            if let update = status.sidebarCard(busy: store.updateActions.busy(status)) { cards.append(update) }
            if !store.contentCovered, let receipt = status.sidebarReceipt(observed: store.updateActions.observedAttempt) {
                cards.append(receipt)
            }
        }
        return cards
    }

    var body: some View {
        GeometryReader { geometry in
            let width = min(geometry.size.width * 0.85, 400)
            ZStack(alignment: .leading) {
                stack
                    .gesture(SidebarEdgePan(enabled: !sidebar.open && currentPath.isEmpty,
                                            began: edgeDragBegan,
                                            changed: { sidebar.drag($0, width: width) },
                                            ended: { edgeDragEnded(velocity: $0, width: width) }))
                if sidebar.shown {
                    SidebarOverlay(presentation: sidebar, width: width, current: destination, reviewBadge: reviewBadge,
                                   select: select, openSettings: openSettings, close: closeSidebar,
                                   beginDrag: sidebar.beginDrag,
                                   drag: { sidebar.drag($0, width: width) },
                                   endDrag: { sidebar.endDrag(velocity: $0, width: width, reduceMotion: reduceMotion) })
                        // The presentation mounts and removes the layer once it has settled, so no transition plays.
                        .transition(.identity)
                }
            }
            .onChange(of: width, initial: true) { _, width in
                sidebarWidth = width
                sidebar.fit(width: width)
            }
        }
        .task {
            while !Task.isCancelled {
                updateRequired = NativeBuildGate.requiresUpdate(store.baseURL)
                do { try await Task.sleep(for: .seconds(1)) } catch { return }
            }
        }
        .background {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ServerConnectionCoverPresenter(store: store, savedWork: savedReviewWork, updateRequired: updateRequired,
                    update: store.updateActions.cover(store.updateStatus, connected: store.updateConnected, now: context.date))
                    .onChange(of: store.updateResource.entry.lastSuccessfulReadStartedAt, initial: true) { _, startedAt in
                        store.updateActions.observe(store.updateStatus, readStartedAt: startedAt)
                    }
            }
        }
        .task(id: store.updateActions.startingUntil) {
            await store.updateActions.refreshAtDeadline {
                await store.updateResource.refreshNow()
            }
        }
        .onChange(of: store.updateStatus?.answerKey, initial: true) { _, _ in
            store.updateActions.observe(store.updateStatus)
        }
        .onChange(of: cardRequests, initial: true) { _, cards in store.sidebarCards.show(cards) }
        .task(id: store.sidebarCards.confirmation) {
            guard let id = store.sidebarCards.confirmation else { return }
            let remaining = store.sidebarCards.visible?.expiresAt?.timeIntervalSinceNow
            let hold = min(remaining ?? SidebarCard.confirmationSeconds, SidebarCard.confirmationSeconds)
            do { try await Task.sleep(for: .seconds(max(0, hold))) } catch { return }
            store.sidebarCards.expire(id)
        }
        .allowsHitTesting(!store.contentCovered)
        .accessibilityHidden(store.contentCovered)
        // An artifact opened from a Review card docks that card's own controls, on the
        // same session and saved work as the card.
        .environment(savedReviewWork)
        .environment(reviewSession)
        .environment(rowActions)
        .resourceDemand(store.healthResources)
        .task(id: notifications.pendingOpen?.id) { openNotification() }
        .task(id: "push:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await notifications.refresh(using: store.client) }
        }
        .alert("Notification", isPresented: Binding(get: { notifications.routingError != nil }, set: { if !$0 { notifications.routingError = nil } })) {
            Button("OK") { notifications.routingError = nil }
        } message: { Text(notifications.routingError ?? "") }
        .onChange(of: ReviewSavedWork.Key(server: LocalStore.server(store.baseURL), revision: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))), initial: true) { _, key in
            savedReviewWork.refresh(key.server)
            let url = store.baseURL
            Task { await notifications.syncReplyAlerts(for: url) }
        }
        .onChange(of: visibleConversationID, initial: true) { _, id in
            notifications.visibleConversationID = id
        }
        .onChange(of: waitingInputs, initial: true) { _, inputs in
            if !inputs.lingers { savedReviewWork.refreshWaiting(inputs.saved.server) }
        }
        // Success is quiet. A decision that came back is felt on any page.
        .onChange(of: reviewSession.decisionReturns) { old, new in if new > old { Haptics.play(.error) } }
        // The shell keeps Review's queue current wherever the owner is, so the card on
        // screen is always in the latest window and a return finds it as it is.
        .onChange(of: reviewInputs, initial: true) { _, _ in
            reviewSession.update(store: store, savedWork: savedReviewWork)
        }
        .resourceDemand(reviewQueue)
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                reviewSession.leaveApp(session: store.connectionSession)
                saveWorkerTypes()
            }
        }
        // Owner override: a destination change selects; pushes and back navigation give a light impact.
        // One observer, because Settings and a notification change both at once.
        .onChange(of: ShownPage(destination: destination, path: currentPath)) { old, new in
            Haptics.play(old.destination != new.destination ? .selection : .tap)
        }
        .onChange(of: store.baseURL) { _, _ in
            cardClose?.dropSwitch()
            paths = [:]; reviewSession = ReviewSession(); sidebar.reset()
            if destination != .review { showDestination(.review) }
        }
        .onChange(of: store.deletedManager) { _, deleted in
            guard let deleted else { return }
            paths[.manager(deleted.id)] = nil
            for (place, path) in paths { paths[place] = AppRoute.path(path, without: deleted) }
            if destination == .manager(deleted.id) { showDestination(.chief) }
        }
        .safeAreaInset(edge: .top, spacing: 0) {
            if let error = LocalStore.shared.outgoingError ?? LocalStore.shared.saveError { Text(error).font(.footnote).foregroundStyle(PanelsTheme.error).padding(8) }
        }
        .modifier(SharePortraits())
        .modifier(SidebarPictures())
        .modifier(RowActionSheets(actions: rowActions, store: store))
        .onReceive(NotificationCenter.default.publisher(for: ConnectionTestHooks.changed)) { _ in
            fakeNetwork = ConnectionTestHooks.networkAvailable
        }
        .onChange(of: store.serverConnection.banner) { _, banner in
            if banner == .homeBack { tellHomeIsBack() }
        }
        .onChange(of: networkAvailable, initial: true) { _, available in
            store.serverConnection.networkAvailable = available
            if available, scenePhase == .active {
                store.resources.resumeActiveReads()
                Task { await store.refresh(afterWrite: false) }
            }
        }
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await Outbox.shared.run(api: store.client) }
        }
        // The one foreground entry into the store. The Sidebar's cards join the scope
        // first and stay in it, so opening the Sidebar never changes the stream.
        .task(id: "\(store.baseURL.absoluteString):\(AppStore.follows(scenePhase))") {
            store.setNavigationDemand("sidebar", [ViewWindowRequest(section: "rail_parents", limit: NavigationScope.maximumWindowRows)])
            if AppStore.follows(scenePhase) { await store.run() }
        }
    }

    /// "Tell me when it's back" outside the app: a local notification, only while the app is
    /// still running but not on screen, and only when notifications are already allowed.
    private func tellHomeIsBack() {
        guard UIApplication.shared.applicationState != .active else { return }
        let name = ServerConnectionBanner.serverName(store.baseURL)
        Task {
            let center = UNUserNotificationCenter.current()
            guard [.authorized, .provisional, .ephemeral].contains(await center.notificationSettings().authorizationStatus) else { return }
            let content = UNMutableNotificationContent()
            content.body = "\(name) is back."
            try? await center.add(UNNotificationRequest(identifier: NotificationActions.homeBack, content: content, trigger: nil))
        }
    }

    /// A text of a Worker type saves when the person leaves it, and that includes the app.
    private func saveWorkerTypes() {
        endSavingTime()
        savingTime = UIApplication.shared.beginBackgroundTask { endSavingTime() }
        Task {
            await store.saveWorkerTypes()
            endSavingTime()
        }
    }

    private func endSavingTime() {
        guard savingTime != .invalid else { return }
        UIApplication.shared.endBackgroundTask(savingTime)
        savingTime = .invalid
    }

    // MARK: Destinations

    private var stack: some View {
        let shown = destination
        return RouteStack(path: Binding(get: { paths[shown] ?? [] }, set: { paths[shown] = $0 })) {
            root(shown)
        }
        .id(shown)
        .environment(\.sidebarPageArriving, arrivals > 0)
    }

    @ViewBuilder private func root(_ destination: AppDestination) -> some View {
        switch destination {
        case .review:
            // Review keeps its own header row; the Sidebar button takes its empty leading corner.
            ReviewView(savedWork: savedReviewWork, session: reviewSession, isActive: currentPath.isEmpty && scenePhase == .active)
            .toolbar(.hidden, for: .navigationBar)
            .overlay(alignment: .topLeading) { reviewSidebarButton.padding(.leading, 16).padding(.top, 4) }
        case .chief: RouteDestination(route: .chief).toolbar { sidebarToolbarItem }
        case .manager(let id): RouteDestination(route: .orchestrator(id)).toolbar { sidebarToolbarItem }
        case .settings: RouteDestination(route: .settings).toolbar { sidebarToolbarItem }
        }
    }

    private var sidebarToolbarItem: some ToolbarContent {
        ToolbarItem(placement: .topBarLeading) { sidebarButton }
    }

    private var sidebarButton: some View {
        Button { openSidebar(width: sidebarWidth) } label: { Image(systemName: "sidebar.left") }
            .accessibilityLabel("Open sidebar")
            .accessibilityIdentifier("sidebar-button")
    }

    /// Review has no bar, so its button carries the bar button's own look.
    @ViewBuilder private var reviewSidebarButton: some View {
        if #available(iOS 26.0, *) {
            sidebarButton.buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
        } else {
            sidebarButton.buttonStyle(.bordered).buttonBorderShape(.circle).controlSize(.large)
        }
    }

    private func showDestination(_ next: AppDestination) {
        guard next != destination else { return }
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) { destination = next }
    }

    /// The Sidebar's Settings icon: the Settings page itself, as the Review card opens Review.
    private func openSettings() {
        select(.settings, arrive: { paths[.settings] = [] })
    }

    private func select(_ next: AppDestination) { select(next, arrive: {}) }

    /// Starts the reads that a chosen page waits for.
    private func openReads(_ next: AppDestination) -> [OpenedRead] {
        switch next {
        case .manager(let id): OrchestratorView.open(id, resources: store.resources)
        case .chief: ChiefView.open(resources: store.resources)
        case .review, .settings: []
        }
    }

    /// Switches to `next`. `arrive` sets up the page as it switches; a server switch during the
    /// Sidebar's close cancels both.
    private func select(_ next: AppDestination, arrive: @escaping () -> Void) {
        if next == .review {
            reviewSession.showSummary()
            paths[.review] = []
        }
        cardClose?.dropSwitch()
        let server = store.baseURL
        if next != destination, !reduceMotion, sidebar.shown {
            // Building the page holds the main thread, so its reads start here, at the choice,
            // and the page switch waits until they are on their way.
            let opened = openReads(next)
            if let close = SidebarCardClose.start(panelOffset: sidebar.offset,
                                                  dim: sidebar.progress(width: sidebarWidth),
                                                  ready: { opened.allSatisfy(\.started) },
                                                  switchPage: { if store.baseURL == server { arrive(); showDestination(next) } },
                                                  end: { opened.forEach { $0.release() }; arrivals -= 1; if arrivals == 0 { cardClose = nil } }) {
                cardClose = close
                arrivals += 1
                sidebar.reset()
                return
            }
            NextFrame.run { opened.forEach { $0.release() } }
        }
        arrive()
        showDestination(next)
        closeSidebar()
    }

    /// What Review's queue is derived from: `/api/review/queue`, the navigation view (for moved-reviewer
    /// notices), saved outbox work, and the stream's session.
    private var reviewInputs: [String] {
        [store.baseURL.absoluteString, String(reviewQueue.entry.publication), String(reviewQueue.isStale),
         store.view?.contentVersion ?? "", savedReviewWork.key.map { "\($0.server):\($0.revision)" } ?? "",
         store.connection, String(store.connectionSession)]
    }

    private struct ShownPage: Equatable {
        let destination: AppDestination
        let path: [AppRoute]
    }

    private struct WaitingInputs: Equatable {
        let saved: ReviewSavedWork.Key
        let lingers: Bool
    }
    private var waitingInputs: WaitingInputs {
        let server = LocalStore.server(store.baseURL)
        return WaitingInputs(saved: .init(server: server, revision: LocalStore.shared.outgoingRevision(server)),
                             lingers: store.serverConnection.bannerLingers)
    }

    private var reviewBadge: Int {
        let count = store.counts?.review ?? store.review?.entryTotal ?? 0
        guard let review = store.review else { return count }
        let pending = ReviewSavedWork.pendingDecisionTickets(in: review.items,
            decisions: savedReviewWork.decisions(LocalStore.server(store.baseURL)))
        return review.reviewBadge(count: count, pendingDecisionTickets: pending) + reviewSession.cards.count(where: \.isReturned)
    }

    // MARK: Sidebar

    private func openSidebar(width: CGFloat) {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Haptics.play(.tap)
        sidebar.show(width: width, reduceMotion: reduceMotion)
    }

    private func closeSidebar() {
        sidebar.hide(reduceMotion: reduceMotion)
    }

    /// A drag from the leading screen edge of a root page opens the Sidebar under the finger.
    private func edgeDragBegan() {
        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        Haptics.prepare(.snap)
        sidebar.beginDrag()
    }

    private func edgeDragEnded(velocity: CGFloat, width: CGFloat) {
        if sidebar.endDrag(velocity: velocity, width: width, reduceMotion: reduceMotion) { Haptics.play(.snap) }
    }

    // MARK: Notifications

    private var visibleConversationID: String? {
        guard scenePhase != .background, !sidebar.shown, !store.contentCovered,
              case .conversation(let owner, let id, let linked) = currentPath.last else { return nil }
        if !linked, let current = store.currentConversationID(owner) { return current }
        return id
    }

    /// A Ticket opens on top of Review; Chief and a Manager open their own destination.
    private func openNotification() {
        let conversation = notifications.pendingOpen?.conversationID
        guard let destination = notifications.consumeOpen(for: store.baseURL) else { return }
        cardClose?.dropSwitch()
        sidebar.reset()
        switch destination {
        case .review(let ticketID):
            if ticketID == nil { reviewSession.showSummary() }
            paths[.review] = ticketID.map { [.ticket($0)] } ?? []
            showDestination(.review)
        case .ticket(let id):
            var path: [AppRoute] = [.ticket(id)]
            if let conversation { path.append(.conversation(owner: .ticket(id), id: conversation)) }
            paths[.review] = path
            showDestination(.review)
        case .orchestrator(let id):
            paths[.manager(id)] = conversation.map { [.conversation(owner: .manager(id), id: $0)] } ?? []
            showDestination(.manager(id))
        case .chief:
            paths[.chief] = conversation.map { [.conversation(owner: .chief, id: $0)] } ?? []
            showDestination(.chief)
        }
    }
}

/// The system screen-edge pan: it claims only drags that start at the leading edge,
/// so taps there, tables, chart scrubbing and card swipes keep working. It is off on
/// pushed pages, where the same edge belongs to the system Back swipe.
private struct SidebarEdgePan: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let began: () -> Void
    let changed: (CGFloat) -> Void
    /// The release speed, in points per second.
    let ended: (CGFloat) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIScreenEdgePanGestureRecognizer {
        let recognizer = UIScreenEdgePanGestureRecognizer()
        recognizer.edges = .left
        recognizer.delegate = context.coordinator
        return recognizer
    }

    func updateUIGestureRecognizer(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIScreenEdgePanGestureRecognizer, context: Context) {
        let translation = recognizer.translation(in: recognizer.view).x
        switch recognizer.state {
        case .began: began(); changed(translation)
        case .changed: changed(translation)
        case .ended: ended(recognizer.velocity(in: recognizer.view).x)
        case .cancelled, .failed: ended(0)
        default: break
        }
    }

    /// Some Settings pages push outside the shell's path. The edge under the finger
    /// belongs to Back whenever its navigation stack holds more than its root.
    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let view = recognizer.view else { return false }
            var responder: UIResponder? = view.hitTest(recognizer.location(in: view), with: nil)
            while let current = responder {
                if let navigation = current as? UINavigationController { return navigation.viewControllers.count <= 1 }
                responder = current.next
            }
            return true
        }
    }
}
