import SwiftUI

struct OpenRouteAction {
    let open: (AppRoute) -> Void
    func callAsFunction(_ route: AppRoute) { open(route) }
}

struct CloseArtifactsAction {
    let close: () -> Void
    func callAsFunction() { close() }
}

extension EnvironmentValues {
    @Entry var openRoute = OpenRouteAction { _ in }
    @Entry var closeArtifacts = CloseArtifactsAction {}
}

struct ProseLinkNavigation: ViewModifier {
    let dock: ArtifactDock
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry

    func body(content: Content) -> some View {
        content.environment(\.openURL, OpenURLAction { url in
            guard let route = AppRoute.proseLink(url, baseURL: store.baseURL, dock: dock)
            else { return .systemAction }
            if let textEntry { textEntry.endEditingBeforeNavigation { openRoute(route) } }
            else { openRoute(route) }
            return .handled
        })
        .environment(\.artifactDock, dock)
    }
}

/// Made once: a new action in the environment redraws every page that reads it, and the shell
/// redraws at each live change. An open toolbar menu loses a tap that lands during a redraw.
@MainActor private final class RouteActions {
    var path: Binding<[AppRoute]> = .constant([])
    private(set) lazy var openRoute = OpenRouteAction { [weak self] in self?.path.wrappedValue.append($0) }
    private(set) lazy var closeArtifacts = CloseArtifactsAction { [weak self] in
        guard let path = self?.path else { return }
        var trimmed = path.wrappedValue
        while case .artifact = trimmed.last { trimmed.removeLast() }
        if trimmed != path.wrappedValue { path.wrappedValue = trimmed }
    }
}

struct RouteStack<Root: View>: View {
    @Binding var path: [AppRoute]
    @ViewBuilder let root: () -> Root
    @State private var conversationModels = ConversationModelShelf()
    @State private var actions = RouteActions()
    var body: some View {
        actions.path = $path
        return NavigationStack(path: $path) {
            root()
                .modifier(ServerConnectionBannerInset())
                .navigationDestination(for: AppRoute.self) { RouteDestination(route: $0).modifier(ServerConnectionBannerInset()).readsBarSide() }
                .readsBarSide()
        }
        .environment(\.openRoute, actions.openRoute)
        .environment(\.closeArtifacts, actions.closeArtifacts)
        .environment(\.conversationModels, conversationModels)
    }
}

struct RouteDestination: View {
    let route: AppRoute
    @Environment(AppStore.self) private var store
    @Environment(ReviewSavedWork.self) private var savedReviewWork
    @Environment(ReviewSession.self) private var reviewSession
    private var pageEdits: PageSessionRoute { store.pageEdits }
    var body: some View {
        page
            .onChange(of: pageEdits.unfinishedKeys) { _, _ in pageEdits.prune() }
    }

    @ViewBuilder private var page: some View {
        if case .review = route { destination } else { destination.modifier(SaveErrorInset()) }
    }

    @ViewBuilder private var destination: some View {
        switch route {
        case .chief: ChiefView(editOwner: pageEdits)
        case .review:
            ReviewView(savedWork: savedReviewWork, session: reviewSession, startsOnSummary: true)
                .toolbar(.visible, for: .navigationBar)
        case .conversation(let owner, let id, let linked):
            ConversationScreen(owner: owner, conversationID: id, linked: linked)
        case .orchestrator(let id): OrchestratorView(managerID: id, editOwner: pageEdits)
        case .ticket(let id): TicketView(ticketID: id)
        case .artifact(let owner, let path, let title, let dock):
            ArtifactViewerView(owner: owner, path: path, title: title, dock: dock)
        case .usage: UsageView()
        case .vps: VPSView()
        case .updates: UpdatesView()
        case .devices: DevicesView()
        case .settings: SettingsView()
        case .settingsPage(let page): settingsPage(page)
        }
    }

    @ViewBuilder private func settingsPage(_ page: SettingsPage) -> some View {
        switch page {
        case .appearance: AppearanceSettingsView()
        case .notifications: NotificationSettingsView()
        case .staff: StaffView()
        case .staffMember(let member): StaffMemberView(member: member)
        case .workerTypes: WorkerTypesView()
        case .workerType(let type): WorkerTypeView(workerType: type)
        case .workerTypeStage(let type, let stage): WorkerTypeStageView(workerType: type, stageID: stage)
        case .skill(let name): SettingsSkillView(name: name)
        case .schedules: SchedulesView()
        case .archived: ArchivedManagersView()
        case .machines: MachinesView()
        case .backends: BackendsView()
        case .connections: ConnectionsView()
        case .memory: MemoryPage()
        case .memoryChannels(let account): MemoryChannelsPage(account: account)
        case .connection(let service): ConnectionServiceView(service: service, accountID: nil)
        case .connectionAccount(let service, let account): ConnectionServiceView(service: service, accountID: account)
        }
    }
}
