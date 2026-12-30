import SwiftUI
import Foundation

struct UIImage {
    enum Mode { case alwaysTemplate, alwaysOriginal }
    let name: String
    init?(named name: String) { return nil }
    init?(data: Data) { return nil }
    init(local: String) { name = local }
    func withRenderingMode(_ mode: Mode) -> Self { self }
}
extension Image { init(uiImage: UIImage) { self.init(uiImage.name) } }
enum DriverMark: Equatable {
    case initials(String), bundled(String), remote(URL, Bool)
    static func resolve(key: String, catalog: [String]?, bundled: (String) -> Bool, server: URL) -> Self { .initials(initials(key)) }
    static func initials(_ text: String) -> String { String(text.prefix(1)) }
}
extension RegularStaffTheme { static let recessed = surface }
extension RegularStaffTheme.Radius { static let sm: CGFloat = 5 }
struct APIClient {
    func driverIcon(_ url: URL) async throws -> Data { throw APIError(status: 404) }
    func saveNextConversation(_ next: EmployeeConfiguration, for id: String) async throws { throw APIError(status: 501) }
}
struct DemoAccount { let name: String, accountId: String }
struct Accounts {
    func of(_ key: String) -> [DemoAccount] { [] }
    func removedName(_ id: String?) -> String? { nil }
    func shownName(_ id: String?, of program: String) -> String? { nil }
}
extension AppStore {
    var client: APIClient { .init() }
    var agentAccounts: Accounts? { nil }
    func machineName(_ id: String?) -> String { "Demo" }
    func savedChoice(_ owner: ConversationOwner) -> EmployeeConfiguration? { nil }
    func refreshSavedChoice(_ owner: ConversationOwner) async {}
    func modelCatalog(_ owner: ConversationOwner, machineID: String?) -> ResourceHandle<TicketBackendCatalog> { modelCatalog(machineID: machineID) }
}
extension ConversationOwner {
    var savesNextAccount: Bool { false }
    var launchDefaultsID: String? { nil }
}
extension TicketBackend {
    var backendKey: String { id }
    var account: Account? { nil }
    func accountToSend(replacing: String?, of: String, in accounts: Accounts?) -> String? { nil }
}
extension SettingsModelWords {
    var employeeLaunchModel: String? { model }
    var employeeLaunchReasoningEffort: String? { effort }
    var employeeAccountId: String? { account }
    init(employeeBackend: String, employeeLaunchModel: String?, employeeLaunchReasoningEffort: String?, employeeAccountId: String?) {
        self.init(model: employeeLaunchModel ?? employeeBackend, effort: employeeLaunchReasoningEffort, account: employeeAccountId)
    }
}
enum DriverCatalog { static func composerBackend(_ id: String?, in drivers: [String]?) -> String? { "Birch" } }
struct ModelChoice { var backend = "", model = "", effort = "" }
struct ModelListRead {}
extension TicketBackendCatalog {
    func row(_ program: String, account: String?, in accounts: Accounts?) -> String { program }
    func card(_ program: String, account: String?, in accounts: Accounts?) -> TicketBackend? { nil }
    func pickerChoices(saved: String) -> [TicketBackend] { backends }
    func newConversationStart(chosen: EmployeeConfiguration?, saved: EmployeeConfiguration?, standard: String?, known: Accounts?, cards: [TicketBackend]) -> ModelChoice { .init() }
}
@Observable final class ConversationModel {
    var presentedMachineId: String?
    var conversationID: String?
    var backendKey: String?
    var accountID: String?
    var selectedModel: String?
    var reasoningEffort: String?
    func choose(_ picks: ModelChoice, on card: TicketBackend, account: String?) { selectedModel = picks.model }
}
struct SheetAction {
    var busy = false
    var error: String?
    func start(_ save: @escaping () async throws -> Void, onSuccess: @escaping () -> Void) { Task { try await save(); onSuccess() } }
}
struct ModelListLoading: ViewModifier {
    let catalog: ResourceHandle<TicketBackendCatalog>
    @Binding var read: ModelListRead
    @Binding var picks: ModelChoice
    let saved: String?, worker: Bool, start: ([TicketBackend]) -> ModelChoice
    func body(content: Content) -> some View { content }
}
func ModelChoiceSections(catalog: ResourceHandle<TicketBackendCatalog>, read: ModelListRead, picks: Binding<ModelChoice>, saved: String?, machine: String, locked: Bool, unlockedProgram: String?, needsAccount: Bool, note: String?, useTitle: String?, worker: Bool, canUse: Bool, saveError: String?, use: @escaping (TicketBackend) -> Void) -> some View { Unsupported("Model selector") }
