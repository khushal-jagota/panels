import Foundation

struct NativePushRegistration: Codable, Sendable, Equatable {
    let deviceToken: String
    let bundleId: String
    let environment: String

    enum CodingKeys: String, CodingKey {
        case deviceToken = "device_token", bundleId = "bundle_id", environment
    }
}

/// It stays on disk until that home stops its notifications, or until the erase after Remove.
struct HomePushRegistration: Codable, Equatable {
    let home: URL
    let device: NativePushRegistration
    /// The id that the home knows, so the request does not add a second iPhone to its Devices list.
    let deviceID: String
    var told = false
}

protocol NativePushRegistering: Sendable {
    func register(_ device: NativePushRegistration) async throws
    func unregister(_ device: NativePushRegistration) async throws
}

enum NotificationDestination: Equatable, Sendable {
    case review(ticketID: String?)
    case ticket(String)
    case orchestrator(String)
    case chief
    /// Only a link leads here.
    case settings
}

struct NotificationOpen: Equatable, Sendable {
    let id: UUID
    let serverURL: URL
    let destination: NotificationDestination
    var conversationID: String?
}

struct NotificationReply: Equatable, Sendable {
    let serverURL: URL
    let conversationID: String
    let messageID: String
    let owner: ConversationOwner
    var name: String = "Regular Staff"
}

enum NotificationActions {
    static let messageCategory = "REGULAR_STAFF_MESSAGE_REPLY"
    /// A home before level 3 sends this, and so does each home until this app registered again.
    static let earlierMessageCategory = "PANELS_MESSAGE_REPLY"
    static let reply = "REGULAR_STAFF_REPLY"
    static let homeBack = "connection-home-back"
    static let backgroundAttemptSeconds: Double = 15
}
