import WebKit
import SwiftUI
import SwiftUIWebBrowser

@main
struct RegularPreview: BrowserApp {
    @State private var store = AppStore()
    @State private var notifications = NotificationController()
    @State private var routes = Routes()
    @State private var shelf = ConversationModelShelf()
    var body: some Scene {
        WindowGroup {
            NavigationStack(path: $routes.path) {
                List {
                    NavigationLink("Settings", value: AppRoute.settings)
                    NavigationLink("Review", value: AppRoute.review)
                    NavigationLink("Task types", value: AppRoute.settingsPage(.workerTypes))
                    NavigationLink("Chat",value:AppRoute.conversation(owner:.chief,id:"demo"))
                    NavigationLink("Files", value: AppRoute.artifact(.init(owner:.chief,path:"Lake poster.md",title:"Lake poster"),dock:.conversation(.chief)))
                    NavigationLink("The Boss",value:AppRoute.chief)
                    NavigationLink("Lake studio",value:AppRoute.orchestrator("lake"))
                    NavigationLink("Self-improving staff",value:AppRoute.settingsPage(.memory))
                    NavigationLink("Sealed page test", value: AppRoute.sealed)
                }.navigationTitle("Regular Staff")
                    .navigationDestination(for: AppRoute.self) { route in
                        // A destination owns the lifecycle of its modifiers. A new
                        // route at the same depth must get a new state scope.
                        Group {
                        switch route {
                        case .conversation(let owner,let id,let linked): ConversationScreen(owner:owner,conversationID:id,linked:linked)
                        case .file(let file, let owner): ArtifactViewerView(owner:file.owner,path:file.path,title:file.title,dock:.conversation(owner))
                        case .ticket(let id): TicketView(ticketID:id)
                        case .chief: ChiefView(editOwner:.init())
                        case .orchestrator(let id): OrchestratorView(managerID:id,editOwner:.init())
                        case .settings: SettingsView()
                        case .settingsPage(.machines): MachinesView()
                        case .settingsPage(.backends): BackendsView()
                        case .settingsPage(.memory): MemoryPage()
                        case .settingsPage(.memoryChannels(let account)): MemoryChannelsPage(account:account)
                        case .settingsPage(.connections): ConnectionsView()
                        case .settingsPage(.connection(let service)): ConnectionServiceView(service:service,accountID:nil)
                        case .settingsPage(.connectionAccount(let service,let id)): ConnectionServiceView(service:service,accountID:id)
                        case .settingsPage(.archived): ArchivedManagersView()
                        case .settingsPage(.staff): StaffView()
                        case .settingsPage(.staffMember(let member)): StaffMemberView(member:member)
                        case .settingsPage(.skill(let name)): SettingsSkillView(name:name)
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
                        }.id(route)
                        // Reserve the toolbar position during asynchronous loads.
                        // Adding a leading sibling later remounts the destination.
                        .toolbar {
                            ToolbarItem(placement: .topBarLeading) {
                                Color.clear.frame(width: 0, height: 0).accessibilityIdentifier("toolbar-reservation")
                            }
                        }
                    }
            }.environment(\.conversationModels, shelf).environment(RowActions()).environment(store).environment(\.openRoute, { route in routes.path.append(route) })
            .task {
                // A fixture answers locally. Let the app leave its immediate
                // reconnect loop before a conversation requests its first tail.
                let connection=store.serverConnection
                guard !connection.isConnected else{return}
                connection.begin()
                let trial=await connection.nextTry(server:store.baseURL)
                connection.connected(trial)
            }
        }
    }
}

struct Unsupported: View {
    let name: String
    init(_ name: String) { self.name = name }
    var body: some View {
        Text("⚠ Unsupported in preview • " + name)
            .font(.footnote).foregroundStyle(Color.red).padding(6)
            .accessibilityIdentifier("preview-missing")
    }
}
enum StaffMember:Hashable {case boss, manager, workerSkill}
enum SettingsPage: Hashable {
    case appearance, notifications, staff, workerTypes, archived, schedules, machines, backends, connections, memory
    case memoryChannels(account:String),connection(service:String),connectionAccount(service:String,account:String)
    case staffMember(StaffMember), workerType(String), workerTypeStage(type: String, stage: String?), skill(String)
}
enum AppRoute: Hashable {
    case file(ArtifactTarget,ConversationOwner), unsupportedFile
    static func artifact(_ file:ArtifactTarget,dock:ArtifactDock)->Self { if case .conversation(let owner) = dock {return .file(file,owner)}; return .unsupportedFile }
    case chief, orchestrator(String), ticket(String), conversation(owner: ConversationOwner, id: String?, linked: Bool=false)
    case review, sealed, usage, vps, settings, updates, devices, settingsPage(SettingsPage)
}
@Observable final class Routes { var path: [AppRoute] = [] }
