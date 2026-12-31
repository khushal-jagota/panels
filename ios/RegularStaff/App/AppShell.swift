import SwiftUI
import UIKit
import UserNotifications

struct AppShell: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationController.self) private var notifications
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.horizontalSizeClass) private var widthClass
    @Environment(\.verticalSizeClass) private var heightClass
    @Environment(\.homeBarInset) private var homeBarInset
    @State private var updateRequired = false
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    @State private var rowActions = RowActions()
    @State private var archivedFrom: [String: (from: AppPlace, to: AppPlace)] = [:]
    @State private var destination: AppDestination = .review
    /// The Sidebar's offset lives in this object, so a moving finger redraws the Sidebar, not the shell.
    @State private var sidebar = SidebarPresentation()
    @State private var sidebarWidth: CGFloat = 0
    @State private var frame = PageFrame()
    @State private var places = OpenPlaces()
    /// The width of the Sidebar beside the page of an opened iPhone Duo.
    @AppStorage("regularstaff.sidebar.beside-width") private var savedBesideWidth = Double(SidebarWidth.start)
    @State private var besideWidth: CGFloat?
    @State private var savingTime = UIBackgroundTaskIdentifier.invalid
    @State private var arrivals = 0
    @State private var cardClose: SidebarCardClose?
    @State private var connecting: ConnectRequest?

    private var paths: [AppDestination: [AppRoute]] {
        get { places.paths }
        nonmutating set { places.paths = newValue }
    }
    private var currentPath: [AppRoute] { paths[destination] ?? [] }
    private var beside: Bool { PageFrame.fits(idiom: UIDevice.current.userInterfaceIdiom, width: widthClass, height: heightClass) }
    private var chats: ChatInPage { ChatInPage(root: destination, current: { [store] in store.currentConversationID($0) }) }
    private var openChats: [Int: ConversationOwner] { beside ? chats.all(currentPath) : [:] }
    private var reviewQueue: ResourceHandle<ReviewQueueResponse> { store.reviewQueueResource }

    private var cardRequests: [SidebarCard] {
        var cards: [SidebarCard] = []
        if let status = store.updateStatus {
            if let update = status.sidebarCard(busy: store.updateActions.busy(status)) { cards.append(update) }
            if !store.contentCovered, let receipt = status.sidebarReceipt(observed: store.updateActions.observedAttempt) {
                cards.append(receipt)
            }
        }
        if let accounts = connections.value?.accounts,
           let stopped = SidebarCard.stopped(accounts, hidden: store.sidebarCards.hiddenStops) { cards.append(stopped) }
        if offersMemory, let card = SidebarCard.memory(store.memory.view) { cards.append(card) }
        return cards
    }
    /// After the setup, only the pages of the memory read it.
    private var offersMemory: Bool {
        store.memory.isShown && store.memory.view.map { SidebarCard.memory($0) != nil } != false
    }
    private var connections: ResourceHandle<ConnectionAccounts> { store.resources.handle(ConnectionResources.accounts) }

    var body: some View {
        followingPlaces
        .onChange(of: store.serverConnection.banner) { _, banner in
            if banner == .homeBack { tellHomeIsBack() }
        }
        .onChange(of: store.serverConnection.networkAvailable, initial: true) { _, available in
            Outbox.shared.networkAvailable = available
            if available, scenePhase == .active {
                store.resources.resumeActiveReads()
                Task { await store.refresh(afterWrite: false) }
            }
        }
        .task(id: scenePhase == .active) {
            if scenePhase == .active { await store.serverConnection.watchNetwork() }
        }
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            guard scenePhase == .active else { return }
            await Outbox.shared.takeFailedShares()
            await Outbox.shared.takeFailedShares(from: FailedShares.earlierDirectory)
            await Outbox.shared.run(api: store.client)
        }
        // The Sidebar's cards join the scope first and stay in it, so opening the Sidebar never
        // changes the stream.
        .task(id: "\(store.baseURL.absoluteString):\(AppStore.follows(scenePhase))") {
            store.setNavigationDemand("sidebar", [ViewWindowRequest(section: "rail_parents", limit: NavigationScope.maximumWindowRows)])
            if AppStore.follows(scenePhase) { await store.run() }
        }
    }

    // One chain of modifiers in five parts, from the inside to the outside. As one expression it is
    // too long for the compiler.
    private var pages: some View {
        frame.turns(to: beside)
        return GeometryReader { geometry in
            let width = min(geometry.size.width * 0.85, 400)
            // While the phone is half open, the gap of 8 pt after the Sidebar lies on the fold. Its own
            // width returns after that.
            let fold = geometry.fold.map { $0 - 4 }
            let side = fold ?? besideWidth ?? SidebarWidth.dragged(to: savedBesideWidth)
            ZStack(alignment: .leading) {
                stack
                    .modifier(BesidePanel(beside: beside, sidebar: side))
                    // The pages change with the phone, so none slides in or out.
                    .transaction(value: beside) { $0.animation = nil; $0.disablesAnimations = true }
                    .gesture(SidebarEdgePan(enabled: !beside && !sidebar.open && currentPath.isEmpty,
                                            began: edgeDragBegan,
                                            changed: { sidebar.drag($0, width: width) },
                                            ended: { edgeDragEnded(velocity: $0, width: width) }))
                if beside { staying(width: side, folded: fold != nil) }
                if !beside, sidebar.shown {
                    SidebarOverlay(presentation: sidebar, width: width, current: destination, reviewBadge: reviewBadge,
                                   select: select, openSettings: openSettings, openConnections: openConnections, close: closeSidebar,
                                   beginDrag: sidebar.beginDrag,
                                   drag: { sidebar.drag($0, width: width) },
                                   endDrag: { sidebar.endDrag(velocity: $0, width: width, reduceMotion: reduceMotion) })
                        // The presentation mounts and removes the layer once it has settled, so no transition plays.
                        .transition(.identity)
                }
            }
            .onChange(of: beside, initial: true) { _, beside in
                frame.setBeside(beside)
                if beside { sidebar.reset() }
            }
            .onChange(of: destination, initial: true) { _, shown in frame.inReview = shown == .review }
            .onChange(of: OpenChats(all: openChats, last: currentPath.indices.last), initial: true) { _, open in show(open) }
            .onChange(of: width, initial: true) { _, width in
                sidebarWidth = width
                sidebar.fit(width: width)
            }
        }
    }

    private var watchingUpdates: some View {
        pages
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
    }

    private var takingNotifications: some View {
        watchingUpdates
        .allowsHitTesting(!store.contentCovered)
        .accessibilityHidden(store.contentCovered)
        .environment(savedReviewWork)
        .environment(reviewSession)
        .environment(rowActions)
        .environment(frame)
        .resourceDemand(store.healthResources)
        .resourceDemand(connections)
        .modifier(OffersMemory(memory: store.memory, reads: offersMemory) { select(.review) })
        .modifier(FollowsPageAccess(store: store))
        .sheet(item: $connecting) { ConnectSheet($0, store: store) }
        .onChange(of: notifications.verifiedMove, initial: true) { _, _ in store.adoptSavedMove() }
        .onChange(of: scenePhase) { _, phase in if phase == .active { store.adoptSavedMove() } }
        .task(id: notifications.pendingOpen?.id) { openNotification() }
        .task(id: "push:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await notifications.refresh(using: store.client) }
        }
        .alert("Notification", isPresented: Binding(get: { notifications.routingError != nil }, set: { if !$0 { notifications.routingError = nil } })) {
            Button("OK") { notifications.routingError = nil }
        } message: { Text(notifications.routingError ?? "") }
    }

    private var followingReview: some View {
        takingNotifications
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
        .onChange(of: reviewInputs, initial: true) { _, _ in
            reviewSession.update(store: store, savedWork: savedReviewWork)
        }
        .resourceDemand(reviewQueue)
        .onChange(of: scenePhase) { _, phase in
            if phase == .background {
                saveWorkerTypes()
                notifications.leftScreen()
            }
        }
    }

    private var followingPlaces: some View {
        followingReview
        // Khushal chose that a destination change gives a selection haptic, and that pushes and
        // back navigation give a light impact. One observer, because Settings and a notification
        // change both at once.
        .onChange(of: ShownPage(destination: destination, path: currentPath.map(\.asOwnChat))) { old, new in
            Haptics.play(old.destination != new.destination ? .selection : .tap)
        }
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in
            cardClose?.dropSwitch()
            paths = [:]; reviewSession = ReviewSession(); sidebar.reset()
            places.closeAll()
            if destination != .review { showDestination(.review) }
        }
        .onChange(of: store.deletedManager) { _, deleted in
            guard let deleted else { return }
            places.close(.manager(deleted.id))
            go(place.without(deleted))
        }
        .onChange(of: store.archives.leaving) { old, new in
            for id in new.subtracting(old) {
                places.close(.manager(id))
                let from = place, to = from.without(DeletedManager(id: id, ticketIDs: []))
                if from != to { go(to); archivedFrom[id] = (from, to) }
            }
            // A failed archive takes a person back, only if they are still where the press left them.
            for id in old.subtracting(new) {
                if let left = archivedFrom.removeValue(forKey: id), store.archives.failures[id] != nil, place == left.to { go(left.from) }
            }
        }
        .modifier(SharePortraits())
        .modifier(SidebarPictures())
        .modifier(RowActionSheets(actions: rowActions, store: store))
    }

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
        let inputs = StackInputs(store: ObjectIdentifier(store), review: ObjectIdentifier(reviewSession), beside: beside,
                                 arriving: arrivals > 0, homeBarInset: homeBarInset, scenePhase: scenePhase)
        return OpenPlacesView(places: places, shown: shown, inputs: inputs,
                              shellSheet: connecting != nil || store.memory.setupIsOpen || notifications.routingError != nil) { stack(of: shown) }.ignoresSafeArea()
    }

    private struct StackInputs: Equatable {
        let store: ObjectIdentifier, review: ObjectIdentifier
        let beside: Bool, arriving: Bool
        let homeBarInset: CGFloat
        let scenePhase: ScenePhase
    }

    /// UIKit holds the stack, so the environment of the shell does not reach it by itself.
    private func stack(of shown: AppDestination) -> some View {
        PlaceStack(place: shown, places: places, beside: beside,
                   chats: ChatInPage(root: shown, current: { [store] in store.currentConversationID($0) })) {
            root(shown)
        }
        .onAppear {
            frame.closeChat = { if chats.open(currentPath) != nil { paths[destination]?.removeLast() } }
            frame.select = { select($0) }
        }
        .environment(\.sidebarPageArriving, arrivals > 0)
        .environment(\.homeBarInset, homeBarInset)
        .environment(\.scenePhase, scenePhase)
        .environment(store)
        .environment(notifications)
        .environment(savedReviewWork)
        .environment(reviewSession)
        .environment(rowActions)
        .environment(frame)
        .tint(RegularStaffTheme.accent)
    }

    private struct PlaceStack<Root: View>: View {
        let place: AppDestination
        let places: OpenPlaces
        let beside: Bool
        let chats: ChatInPage
        @ViewBuilder let root: () -> Root

        var body: some View {
            let _ = places.paths[place]
            RouteStack(path: Binding(
                get: { beside ? chats.pages(places.paths[place] ?? []) : places.paths[place] ?? [] },
                set: { places.paths[place] = beside ? chats.path(places.paths[place] ?? [], showing: $0) : $0 }
            ), root: root)
        }
    }

    @ViewBuilder private func root(_ destination: AppDestination) -> some View {
        switch destination {
        case .review:
            ReviewView(savedWork: savedReviewWork, session: reviewSession, isActive: (paths[.review] ?? []).isEmpty && scenePhase == .active)
            .modifier(ReviewSidebarButton(beside: beside) { sidebarButton } overPage: {
                reviewSidebarButton.padding(.leading, 16).padding(.top, 4)
            })
        case .chief: RouteDestination(route: .chief).toolbar { sidebarToolbarItem }
        case .manager(let id): RouteDestination(route: .orchestrator(id)).toolbar { sidebarToolbarItem }
        case .settings: RouteDestination(route: .settings).toolbar { sidebarToolbarItem }
        }
    }

    @ToolbarContentBuilder private var sidebarToolbarItem: some ToolbarContent {
        if !beside { ToolbarItem(placement: .topBarLeading) { sidebarButton } }
    }

    // MARK: Beside the page

    private func show(_ open: OpenChats) {
        frame.chats = open.all
        if let last = open.last, open.all[last] != nil {
            frame.openChatAt = last
            // A chat from a link is now the page's own chat, and it stays that when a new conversation starts.
            let own = currentPath[last].asOwnChat
            if currentPath[last] != own { paths[destination]?[last] = own }
        } else {
            frame.openChatAt = nil
        }
    }

    /// The Ticket of the page on screen.
    private var openTicketID: String? {
        for route in currentPath.reversed() { if case .ticket(let id) = route { return id } }
        return nil
    }

    /// The Manager or The Boss that the page on screen belongs to.
    private var holder: AppDestination? {
        for route in currentPath.reversed() {
            switch route {
            case .ticket(let id):
                guard let ticket = store.presentation?.ticketsById[id] else { continue }
                return ticket.managerId.map { .manager($0) } ?? .chief
            case .orchestrator(let id): return .manager(id)
            case .chief: return .chief
            default: continue
            }
        }
        if destination == .review, let item = reviewSession.shown {
            if case .manager(let id) = item.owner { return .manager(id) }
            return item.owningTicketID.flatMap { store.presentation?.ticketsById[$0]?.managerId }.map { .manager($0) } ?? .chief
        }
        return destination == .review || destination == .settings ? nil : destination
    }

    private var ground: Color {
        let owner: AvatarOwner = if case .manager(let id) = holder { .manager(id) } else { .chief }
        let look = AvatarDrafts.shared.shown(owner, in: store.resources.handle(AvatarResources.all).value)
        return RegularStaffTheme.Web.pageGround(look?.colour ?? "colour-steel", scheme: colorScheme)
    }

    @ViewBuilder private func staying(width side: CGFloat, folded: Bool) -> some View {
        PageGround(sidebar: side).fill(ground, style: FillStyle(eoFill: true))
            .ignoresSafeArea().allowsHitTesting(false)
        SidebarView(width: side, current: destination, reviewBadge: reviewBadge, beside: true, holder: holder, ticket: openTicketID,
                    openTicket: { id, manager in
                        var next = place
                        next.paths[manager] = [.ticket(id)]
                        next.destination = manager
                        go(next)
                    },
                    select: select, openSettings: openSettings, openConnections: openConnections)
            .frame(width: side).background(ground)
            .ignoresSafeArea()
        if !folded {
            SidebarGrip(width: side, resize: resizeBeside, ended: { savedBesideWidth = Double(besideWidth ?? side) })
                .frame(width: 24).offset(x: side - 8)
                .ignoresSafeArea()
        }
    }

    private func resizeBeside(_ next: CGFloat) {
        let now = besideWidth ?? SidebarWidth.dragged(to: savedBesideWidth)
        guard next != now else { return }
        let snaps = (next == SidebarWidth.faces) != (now == SidebarWidth.faces)
        if snaps { Haptics.play(.snap) }
        withAnimation(snaps && !reduceMotion ? RegularStaffTiming.move.animation : nil) { besideWidth = next }
    }

    private var sidebarButton: some View {
        Button { openSidebar(width: sidebarWidth) } label: { BarIcon("Open sidebar", systemImage: "sidebar.left") }
            .accessibilityLabel("Open sidebar")
            .accessibilityIdentifier("sidebar-button")
    }

    @ViewBuilder private var reviewSidebarButton: some View {
        if #available(iOS 26.0, *) {
            sidebarButton.labelStyle(.iconOnly).buttonStyle(.glass).buttonBorderShape(.circle).controlSize(.large)
        } else {
            sidebarButton.labelStyle(.iconOnly).buttonStyle(.bordered).buttonBorderShape(.circle).controlSize(.large)
        }
    }

    private var place: AppPlace { AppPlace(destination: destination, paths: paths) }

    private func go(_ next: AppPlace) {
        paths = next.paths
        showDestination(next.destination)
    }

    private func showDestination(_ next: AppDestination) {
        guard next != destination else { return }
        frame.place = next
        var transaction = Transaction(animation: nil)
        transaction.disablesAnimations = true
        withTransaction(transaction) { destination = next }
    }

    private func openSettings() {
        select(.settings)
    }

    private func openConnections(_ stopped: ConnectionAccount?) {
        Haptics.play(.press)
        if let stopped {
            connecting = .again(stopped, in: store.connectionCatalog.index?.byID[stopped.service])
        } else {
            select(.settings, arrive: {
                store.connectionCatalog.showsStopped = true
                paths[.settings] = [.settingsPage(.connections)]
            })
        }
    }

    private func select(_ next: AppDestination) { select(next, arrive: {}) }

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
        } else if frame.beside {
            // A Worker has no Back beside the Sidebar, so its Manager's card opens the Manager's page.
            // Settings has Back, so it returns to the page that was left.
            if next != .settings || next == destination { paths[next] = [] }
        }
        // The choice asks for the page. A chat covers it and marks its messages as read.
        while case .conversation = paths[next]?.last { paths[next]?.removeLast() }
        cardClose?.dropSwitch()
        let server = store.baseURL
        if next != destination, !reduceMotion, sidebar.shown {
            // Building the page holds the main thread, so its reads start at the choice and the
            // page switch waits until they are under way.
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

    private var reviewInputs: [String] {
        [store.baseURL.absoluteString, String(reviewQueue.entry.publication), String(reviewQueue.isStale),
         store.view?.contentVersion ?? "", savedReviewWork.key.map { "\($0.server):\($0.revision)" } ?? "",
         String(store.followsChanges), String(store.connectionSession), store.archives.leaving.sorted().joined()]
    }

    private struct OpenChats: Equatable {
        let all: [Int: ConversationOwner]
        let last: Int?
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
        let returned = Set(reviewSession.cards.filter(\.isReturned).map(\.historyKey))
        let counted = Set(review.items.filter { !$0.isProposal || !pending.contains($0.ticketId) }.map(\.historyKey))
        return review.reviewBadge(count: count, pendingDecisionTickets: pending) + returned.subtracting(counted).count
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
        case .settings:
            paths[.settings] = []
            showDestination(.settings)
        }
    }
}

/// The edge pan is off on pushed pages, where the same edge belongs to the system Back swipe.
private struct SidebarEdgePan: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let began: () -> Void
    let changed: (CGFloat) -> Void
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

/// A mode that changes on any device opens or closes the pages here.
private struct FollowsPageAccess: ViewModifier {
    let store: AppStore

    func body(content: Content) -> some View {
        let access = store.agentsAskFirst
        content
            .resourceDemand(access)
            .onChange(of: access.isStale ? nil : access.value, initial: true) { _, now in
                if let now { PageAccess.shared.hear(now, server: LocalStore.server(store.baseURL)) }
            }
    }
}

/// The card for the first setup, and the setup over the whole screen.
private struct OffersMemory: ViewModifier {
    @Bindable var memory: StaffMemory
    let reads: Bool
    let toReview: () -> Void

    func body(content: Content) -> some View {
        content
            .resourceDemand(memory.meta)
            .resourceDemand(memory.page, active: reads)
            .fullScreenCover(isPresented: $memory.setupIsOpen) {
                MemorySetup { memory.setupIsOpen = false; toReview() }
            }
    }
}
