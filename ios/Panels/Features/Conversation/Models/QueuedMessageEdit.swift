import Foundation

/// A queued message on its way back into the message box. It is saved before the home is asked
/// to remove the message, so an app that closes in between can ask again with the same ID.
struct QueuedMessageEdit: Codable, Sendable {
    nonisolated static let recordKind = "queued-edit"
    let editID: String
    let conversationID: String
    let heldPromptID: String
    let senderMessageID: String
    let text: String
    /// Copies on this phone.
    let files: [ConversationSend.Piece]
}
