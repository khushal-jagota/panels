import Foundation

/// Native push wire contract, shared by registration and owner-scoped revocation.
struct NativePushRegistration: Codable, Sendable, Equatable {
    let deviceToken: String
    let bundleId: String
    let environment: String

    enum CodingKeys: String, CodingKey {
        case deviceToken = "device_token", bundleId = "bundle_id", environment
    }
}

/// A home that this iPhone registered with. It stays on disk until that home stops its
/// notifications, or until the erase after Remove.
struct HomePushRegistration: Codable, Equatable {
    let home: URL
    let device: NativePushRegistration
    /// The id that the home knows, so the request does not add a second iPhone to its Devices list.
    let deviceID: String
    /// The person already heard that this home can still notify them.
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
}

struct NotificationOpen: Equatable, Sendable {
    let id: UUID
    let serverURL: URL
    let destination: NotificationDestination
    var conversationID: String?
}

/// Only message notifications carry an immutable reply destination.
struct NotificationReply: Equatable, Sendable {
    let serverURL: URL
    let conversationID: String
    let messageID: String
    let owner: ConversationOwner
    var name: String = "Regular Staff"
}

enum NotificationActions {
    static let messageCategory = "PANELS_MESSAGE_REPLY"
    static let reply = "PANELS_REPLY"
    /// "studio is back." from this iPhone. A tap only opens the app where it was.
    static let homeBack = "connection-home-back"
    static let backgroundAttemptSeconds: Double = 15
}
