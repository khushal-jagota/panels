import Foundation
import SwiftUI
extension APIClient {
    func get(_ path:String)async throws->AgentAccounts {.init(accounts:[])}
    func get(_ path:String)async throws->AccountUse {throw APIError(status:501)}
}
extension ProcessInfo {var arguments:[String]{[]}}
extension TicketBackend.Account {
    typealias Model=TicketBackend.Model
    typealias Identity=TicketBackend.Identity
}
