import Foundation
import SwiftUI
struct BackendReadiness:Decodable {
    struct Read:Decodable {
        let state:String?
        let loading:Bool?
        let lastGoodAt:String?
        let stale:Bool
        let reason:String?
    }
    let models:Read
    let login:Read
    let selectable:Bool
    let reason:String?
}
struct TicketBackend:Identifiable {
    typealias Identity=BackendCard.Identity
    struct Model:Decodable {let modelId:String;var enabled:Bool {true}}
    let backendKey:String
    var identity:Identity?=nil
    var installed=true
    var availableModels:[Model]=[]
    var reasoningEffortOptions:[String]=[]
    var defaultModelId:String?=nil
    var defaultReasoningEffort:String?=nil
    var reportsAllowanceUsage=false
    var readiness:BackendReadiness?=nil
    var modelRead=""
    var accounts:[Account]?=nil
    var account:Account?=nil
    var id:String {PickerRow.id(backendKey,account:account?.accountId)}
    var selectable:Bool {true}
    var choices:[Model]{availableModels}
    func label(in drivers:DriverCatalog?)->String {backendKey}
}
extension TicketBackend {init(id:String){self.init(backendKey:id,availableModels:[.init(modelId:id)],defaultModelId:id)}}
extension Array where Element==String {var drivers:[DemoDriver]{[]}}
extension DemoDriver {
    var signsOut:Bool {false}
    var driverKind:String {"Birch"}
    var label:String {driverKind}
    var checksForUpdates:Bool? {false}
    var signOutWarning:String? {nil}
    var providerCanListLogin:Bool {false}
    func showsAddAccount()->Bool {false}
}
extension AppStore {func refreshAgentAccounts()async {}}
extension RequestLimits {static let backendOperation=15.0}
extension APIClient {
    func get(_ path:String)async throws->AgentAccounts {.init(accounts:[])}
    func get(_ path:String)async throws->AccountUse {throw APIError(status:501)}
}
extension ProcessInfo {var arguments:[String]{[]}}
extension APIError {var homeDidNotAnswer:Bool {false}}
struct UnconfirmedAction:Error {}
extension ServerActionFailure {static let notDone="No change"}
extension RequestLimits {static let backendUpdate=20.0}
extension TicketBackend.Account {
    typealias Model=TicketBackend.Model
    typealias Identity=TicketBackend.Identity
}
