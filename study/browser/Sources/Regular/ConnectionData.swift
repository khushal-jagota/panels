import SwiftUI
enum ConnectionResources {
    @MainActor static var dangerousMode:SettingsDangerousMode {.init(enabled:StaffData.shared.connections)}
    struct Accounts {struct Account {let accountId:String};let accounts=[Account]()}
    static let accounts=Accounts()
}
struct ConnectRequest {
    let service:String,name:String
    static func again(_ account:ConnectionResources.Accounts.Account,in service:ConnectionServiceIndex.Entry?)->Self {.init(service:"demo",name:"Lake")}
    static func new(_ service:ConnectionServiceIndex.Entry)->Self {.init(service:"demo",name:"Lake")}
}
struct ConnectionCard {let service:String,accountId:String,serviceName:String}
enum ConnectionPermission: String, CaseIterable, Sendable {
    case none, changes, custom
    var label: String {
        switch self {
        case .none: "No permissions"
        case .changes: "Ask before changes"
        case .custom: "Custom"
        }
    }
}
enum ConnectionToolChoice: String, CaseIterable, Codable, Sendable {
    case allow, ask, off
    var label: String {
        switch self {
        case .allow: "Allow"
        case .ask: "Ask first"
        case .off: "Off"
        }
    }
    var symbol: String {
        switch self {
        case .allow: "checkmark"
        case .ask: "questionmark"
        case .off: "nosign"
        }
    }
}
