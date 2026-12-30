import Foundation
import SwiftUI
extension AppStore {func refreshAgentAccounts()async {}}
extension APIClient {
    func get(_ path:String)async throws->AgentAccounts {.init(accounts:[])}
    func get(_ path:String)async throws->AccountUse {throw APIError(status:501)}
}
extension ProcessInfo {var arguments:[String]{[]}}
struct UnconfirmedAction:Error {}
extension ServerActionFailure {static let notDone="No change"}
extension TicketBackend.Account {
    typealias Model=TicketBackend.Model
    typealias Identity=TicketBackend.Identity
}
