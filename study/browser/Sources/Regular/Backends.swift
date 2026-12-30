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
extension TicketBackendCatalog {
    func row(_ program: String, account: String?, in accounts: Accounts?) -> String { program }
    func card(_ program: String, account: String?, in accounts: Accounts?) -> TicketBackend? { nil }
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
extension AppStore {var pickerDrivers:[String]? {drivers}}
extension DemoDriver {var workerOnly:Bool {false}}
extension DemoAccount.Usage {func leftText()->String? {nil}}
extension TicketBackend:Identifiable {
    struct Readiness {let reason:String?}
    var selectable:Bool {true}
    var readiness:Readiness? {nil}
    func modelNote(drivers:[String]?)->String? {nil}
}
enum PickerRow {
    static func account(_ key:String)->String? {nil}
    static func program(_ key:String)->String {key}
}
enum ModelListNote {
    case loading,unavailable
    static func of(loaded:Bool,failed:Bool,selected:TicketBackend?)->Self? {
        if selected != nil || failed {return nil}
        return loaded ? .unavailable : .loading
    }
}
extension TicketBackendCatalog {
    func pickerChoices(saved:String?=nil,byAccount:Bool=true,worker:Bool=false,drivers:[String]?=nil)->[TicketBackend]{backends}
}
extension ModelChoice {
    struct Row:Identifiable {let id:String;var name:String {id}}
    func rows(in card:TicketBackend?)->[Row] {guard let card else{return []};return [.init(id:card.id)]}
    func picked(in card:TicketBackend?)->Row? {rows(in:card).first{$0.id==model}}
    func usable(in card:TicketBackend?)->Bool {picked(in:card) != nil}
    func efforts(in card:TicketBackend?)->[String] {card==nil ? [] : ["low","medium","high"]}
    mutating func selectBackend(_ key:String,in cards:[TicketBackend]){backend=key;model=key;dropMissingEffort(in:cards)}
    mutating func fill(from initial:Self,in cards:[TicketBackend]){if backend.isEmpty{self=initial};if backend.isEmpty,let key=cards.first?.id{selectBackend(key,in:cards)}}
    mutating func dropMissingEffort(in cards:[TicketBackend]){if !efforts(in:cards.first{$0.id==backend}).contains(effort){effort=""}}
}
extension LaunchModelOwner {func refresh(_ resources:Resources)async {}}
@MainActor final class LaunchModelSave {
    enum Refusal:Error {case changedElsewhere}
    let owner:LaunchModelOwner,opened:EmployeeConfiguration
    init(_ owner:LaunchModelOwner,opened:EmployeeConfiguration){self.owner=owner;self.opened=opened}
    func next(_ picks:ModelChoice,on card:TicketBackend,accounts:Accounts?)->EmployeeConfiguration? {
        guard picks.usable(in:card) else{return nil}
        return .init(model:picks.model,effort:picks.effort.isEmpty ? nil : picks.effort)
    }
    func isStored(_ next:EmployeeConfiguration,using:APIClient)async throws->Bool {StaffData.shared.models[owner]==next}
    func send(_ next:EmployeeConfiguration,using:APIClient)async throws {StaffData.shared.models[owner]=next}
}
