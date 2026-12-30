import WebKit
import SwiftUI
import SwiftUIWebBrowser

@main
struct RegularPreview: BrowserApp {
    @State private var store = AppStore()
    @State private var notifications = NotificationController()
    @State private var routes = Routes()
    var body: some Scene {
        WindowGroup {
            NavigationStack(path: $routes.path) {
                List {
                    NavigationLink("Settings", value: AppRoute.settings)
                    NavigationLink("Review", value: AppRoute.review)
                    NavigationLink("Task types", value: AppRoute.settingsPage(.workerTypes))
                    NavigationLink("Sealed page test", value: AppRoute.sealed)
                }.navigationTitle("Regular Staff")
                    .navigationDestination(for: AppRoute.self) { route in
                        switch route {
                        case .settings: SettingsView()
                        case .updates: UpdatesView()
                        case .devices: DevicesView()
                        case .vps: VPSView()
                        case .usage: UsageView()
                        case .settingsPage(.notifications): NotificationSettingsView().environment(notifications)
                        case .review: ReviewStudy()
                        case .sealed: SealedBrowserPage("<p>Lake poster proof</p>").frame(width: 300, height: 160)
                        case .settingsPage(.appearance): AppearanceSettingsView()
                        case .settingsPage(.schedules): SchedulesView()
                        case .settingsPage(.workerTypes): WorkerTypesView()
                        case .settingsPage(.workerType(let name)): WorkerTypeView(workerType: name)
                        case .settingsPage(.workerTypeStage(let name, let id)): WorkerTypeStageView(workerType: name, stageID: id)
                            .toolbar { ToolbarItem(placement:.topBarLeading) {
                                Button("Back") {if routes.path.last == route {routes.path.removeLast()}}.accessibilityIdentifier("path-pop")
                            } }
                        default: Unsupported(String(describing: route))
                        }
                    }
            }.environment(store).environment(\.openRoute, { route in routes.path.append(route) })
        }
    }
}

struct Unsupported: View {
    let name: String
    init(_ name: String) { self.name = name }
    var body: some View {
        Text("⚠ Unsupported in preview • " + name).foregroundStyle(Color.red).padding()
    }
}
enum SettingsPage: Hashable {
    case appearance, notifications, staff, workerTypes, archived, schedules, machines, backends, connections, memory
    case workerType(String), workerTypeStage(type: String, stage: String?), skill(String)
}
enum AppRoute: Hashable {
    case chief, ticket(String), conversation(owner: ConversationOwner, id: String)
    case review, sealed, usage, vps, settings, updates, devices, settingsPage(SettingsPage)
}
@Observable final class Routes { var path: [AppRoute] = [] }
