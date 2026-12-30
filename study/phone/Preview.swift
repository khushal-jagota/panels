import SwiftUI
import Foundation

@main
struct PreviewApp: App {
    @StateObject private var store = AppStore()
    var body: some Scene {
        WindowGroup {
            NavigationStack {
                List {
                    NavigationLink("Settings", value: AppRoute.settings)
                    NavigationLink("Review", value: AppRoute.review)
                    NavigationLink("Task types", value: AppRoute.settingsPage(.workerTypes))
                }.navigationTitle("Regular Staff")
                    .navigationDestination(for: AppRoute.self) { route in
                        Destination(route: route, store: store)
                    }
            }
        }
    }
}

enum SettingsPage: String, Hashable {
    case appearance = "Appearance", notifications = "Notifications", staff = "Managers and staff"
    case workerTypes = "Task types", schedules = "Schedules", archived = "Archived", memory = "Memory"
    case connections = "Connections", machines = "Machines", backends = "Backends"
}

enum AppRoute: Hashable {
    case settings, review, workerType(String)
    case updates, usage, devices, vps, settingsPage(SettingsPage)
    var name: String {
        switch self {
        case .settings: return "Settings"
        case .review: return "Review"
        case .workerType(let name): return name
        case .updates: return "Updates"
        case .usage: return "Usage"
        case .devices: return "Devices"
        case .vps: return "Diagnostics"
        case .settingsPage(let page): return page.rawValue
        }
    }
}

struct Destination: View {
    let route: AppRoute
    @ObservedObject var store: AppStore
    var body: some View {
        switch route {
        case .settings: SettingsView(store: store)
        case .review: ReviewSample()
        case .workerType(let name): TypeDetail(name: name)
        case .settingsPage(.workerTypes): WorkerTypesView()
        case .settingsPage(.appearance): AppearanceSettingsView()
        default: Text("Preview ends here.").navigationTitle(route.name)
        }
    }
}

final class AppStore: ObservableObject {
    enum Status { case opening, reopening, current }
    struct Update {
        var appSha = ""
        var settingsDetail: String?
        var state = "up_to_date"
        var settingsNeedsAttention = false
    }
    struct Memory { let isShown = false }
    let memory = Memory()
    let viewState = Status.current
    let updateStatus: Update? = nil
    @Published var baseURL = URL(string: "https://demo.example.org")!
    func changeTypedHome(_ home: URL) async -> String? {
        baseURL = home
        return nil
    }
}

enum MemoryWords { static let name = "Memory" }
enum RegularStaffAppearance: String, CaseIterable {
    case system, light, dark
    static let key = "panels.appearance"
}

enum SettingsServerAddress {
    static func typed(_ text: String) -> URL? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let components = URLComponents(string: text.contains("://") ? text : "https://" + text),
              components.scheme == "https", let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil, components.query == nil,
              components.fragment == nil, components.path.isEmpty || components.path == "/" else { return nil }
        return components.url
    }
}

enum RegularStaffTheme {
    static let raised = Color(red: 1, green: 254/255, blue: 253/255)
    static let surface = Color(red: 251/255, green: 248/255, blue: 243/255)
    static let text = Color(red: 48/255, green: 44/255, blue: 36/255)
    static let muted = Color(red: 95/255, green: 89/255, blue: 77/255)
    static let faint = Color(red: 106/255, green: 100/255, blue: 87/255)
    static let quietLabel = faint
    static let error = Color.red
    enum TypeScale { static let small = Font.footnote }
    enum Space { static let xs: CGFloat = 4, sm: CGFloat = 8, md: CGFloat = 12 }
}

struct MoreSelectableText: View {
    let text: String
    let style: Font
    let color: Color
    init(_ text: String, style: Font = .body, color: Color = RegularStaffTheme.text) {
        self.text = text
        self.style = style
        self.color = color
    }
    var body: some View { Text(text).font(style).foregroundStyle(color) }
}

extension View {
    func regularStaffNavigationTitle(_ title: String) -> some View { navigationTitle(title) }
    func regularStaffScreen() -> some View { scrollContentBackground(.hidden).background(RegularStaffTheme.surface) }
    func systemCopyText(_ text: String) -> some View { self }
    func accessibleSegmentedPicker() -> some View { pickerStyle(.segmented) }
}
