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
extension Image { init(uiImage: UIImage) { if uiImage.name=="arrow.down" {self.init(systemName:uiImage.name)} else {self.init(uiImage.name)} } }
extension RegularStaffTheme { static let recessed = surface }
extension RegularStaffTheme.Radius { static let sm: CGFloat = 5 }
struct APIClient {
    func driverIcon(_ url: URL) async throws -> Data { throw APIError(status: 404) }
}
extension AppStore {
    var client: APIClient { .init() }
    var agentAccounts: AgentAccounts? { nil }
    func machineName(_ id: String?) -> String { "Demo" }
    func modelCatalog(_ owner: ConversationOwner, machineID: String?) -> ResourceHandle<TicketBackendCatalog> { modelCatalog(machineID: machineID) }
}
extension SettingsModelWords {
    var employeeLaunchModel: String? { model }
    var employeeLaunchReasoningEffort: String? { effort }
    var employeeAccountId: String? { account }
    init(employeeBackend: String, employeeLaunchModel: String?, employeeLaunchReasoningEffort: String?, employeeAccountId: String?) {
        self.init(model: employeeLaunchModel ?? employeeBackend, effort: employeeLaunchReasoningEffort, account: employeeAccountId)
    }
}
@Observable final class ConversationModel {
    var rows = SampleChat.rows
    var ownSends = 0
    let pages = ChatPages()
    var bodyErrors:[String:PartFailure]=[:]
    var visibleRows=Set<String>()
    var moving=false
    let composer = ComposerDraft()
    var focusReplies = FocusReplyLayouts()
    var lens = ConversationLens.focus
    var asksForNewConversation=false
    var machineId:String?
    var machineLocale:String?
    var newConversationFor:String?
    var presentedMachineId: String?
    var conversationID: String?
    var backendKey: String?
    var accountID: String?
    var selectedModel: String?
    var reasoningEffort: String?
    func choose(_ picks: ModelChoice, on card: TicketBackend, account: String?) { selectedModel = picks.model }
}
extension AppStore {var pickerDrivers:DriverCatalog? {drivers}}
extension TicketBackend.Account.Usage {func leftText()->String? {nil}}
extension LaunchModelOwner {func refresh(_ resources:Resources)async {}}
@MainActor final class LaunchModelSave {
    enum Refusal:Error {case changedElsewhere}
    let owner:LaunchModelOwner,opened:EmployeeConfiguration
    init(_ owner:LaunchModelOwner,opened:EmployeeConfiguration){self.owner=owner;self.opened=opened}
    func next(_ picks:ModelChoice,on card:TicketBackend,accounts:AgentAccounts?)->EmployeeConfiguration? {
        guard picks.usable(in:card) else{return nil}
        return .init(model:picks.model,effort:picks.effort.isEmpty ? nil : picks.effort)
    }
    func isStored(_ next:EmployeeConfiguration,using:APIClient)async throws->Bool {StaffData.shared.models[owner]==next}
    func send(_ next:EmployeeConfiguration,using:APIClient)async throws {StaffData.shared.models[owner]=next}
}
