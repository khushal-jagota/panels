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
enum DriverMark: Equatable {
    case initials(String), bundled(String), remote(URL, Bool)
    static func resolve(key: String, catalog: [String]?, bundled: (String) -> Bool, server: URL) -> Self { .initials(initials(key)) }
    static func initials(_ text: String) -> String { String(text.prefix(1)) }
}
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
typealias DriverCatalog=[String]
extension Array where Element==String { static func composerBackend(_ id: String?, in drivers: [String]?) -> String? { "Birch" } }
struct ModelChoice { var backend = "", model = "", effort = "" }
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
extension AppStore {var pickerDrivers:[String]? {drivers}}
extension DemoDriver {var workerOnly:Bool {false}}
extension TicketBackend.Account.Usage {func leftText()->String? {nil}}
enum ModelListNote {
    case loading,unavailable
    static func of(loaded:Bool,failed:Bool,selected:TicketBackend?)->Self? {
        if selected != nil || failed {return nil}
        return loaded ? .unavailable : .loading
    }
}
extension ModelChoice {
    struct Row:Identifiable {let id:String;var name:String {id}}
    func rows(in card:TicketBackend?)->[Row] {guard let card,card.selectable else{return []};return card.choices.map{Row(id:$0.modelId)}}
    func picked(in card:TicketBackend?)->Row? {rows(in:card).first{$0.id==model}}
    func usable(in card:TicketBackend?)->Bool {picked(in:card) != nil}
    func efforts(in card:TicketBackend?)->[String] {card?.reasoningEffortOptions ?? []}
    mutating func selectBackend(_ key:String,in cards:[TicketBackend]){backend=key;let card=cards.first{$0.id==key};model=card?.defaultModelId ?? "";effort=card?.defaultReasoningEffort ?? "";dropMissingEffort(in:cards)}
    mutating func fill(from initial:Self,in cards:[TicketBackend]){if backend.isEmpty{self=initial}
        if backend.isEmpty,let key=cards.first?.id{selectBackend(key,in:cards)}
        if model.isEmpty,let card=cards.first(where:{$0.id==backend}){
            model=card.defaultModelId ?? ""
            dropMissingEffort(in:cards)
        }
    }
    mutating func dropMissingEffort(in cards:[TicketBackend]){if !efforts(in:cards.first{$0.id==backend}).contains(effort){effort=""}}
}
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
