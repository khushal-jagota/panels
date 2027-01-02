import Foundation

enum RoleName {
    static let user = "You"
    static let boss = "The Boss"
    static let manager = "Manager"
    static let worker = "Task"

    static func title(_ kind: String, fallback: String) -> String {
        switch kind {
        case "owner": user
        case "chief": boss
        case "manager": manager
        case "ticket": worker
        default: fallback
        }
    }
}

enum ConversationOwner: Codable, Hashable, Sendable {
    case chief, manager(String), ticket(String)
    var path: String {
        switch self {
        case .chief: return Self.manager("chief").path
        case .manager(let id): return "/api/managers/\(id)/conversation"
        case .ticket(let id): return "/api/tickets/\(id)/conversation"
        }
    }
    /// The phone files drafts and share suggestions under this name. Older builds named The Boss by
    /// the old address, so that name stays.
    var savedName: String { self == .chief ? "/api/chief/conversation" : path }
}
struct ConversationSend: Codable, Sendable {
    let conversationId: String?
    var content: [Piece]
    var senderLabel = "You"
    var mode = "steer"
    var backendKey: String? = nil
    /// An explicit account choice for this message. Omit to keep the current account.
    var accountId: String? = nil
    var model: String? = nil
    var reasoningEffort: String? = nil
    // Presence distinguishes an explicit reset from an unchanged omitted effort.
    var reasoningEffortIsSet = false
    let senderMessageId: String
    let sentAtUnixMilliseconds: Int64
    var ownerReadThroughSequence: Int? = nil
    var ownerFinishedSequences: [Int]? = nil
    /// A resend names the refused row it sends again, so the view folds that row away.
    var reconcilesSequence: Int? = nil
    /// The name on the alert that this message answers. Home then tells this iPhone of a late refusal.
    var notificationName: String? = nil
    /// The live page that this message answers.
    var answersPage: AnsweredPage? = nil
    var answersPages: [AnsweredPage]? = nil
    var answeredPages: [AnsweredPage] {
        get { answersPages ?? answersPage.map { [$0] } ?? [] }
        set {
            answersPage = newValue.count == 1 ? newValue.first : nil
            answersPages = newValue.count > 1 ? newValue : nil
        }
    }
    struct Piece: Codable, Equatable, Sendable {
        var piece = "text"
        var text: String? = nil
        /// The bytes of a photo or file. Only work that an older build saved has them.
        var data: String? = nil
        var mediaType: String? = nil
        var fileName: String? = nil
        var savedFile: SavedFile? = nil
        var uploadId: String? = nil
        var preparationError: String? = nil
        var width: Int? = nil
        var height: Int? = nil

        /// `localVideo` is the name in saved drafts and messages. With another name they lose their files.
        enum CodingKeys: String, CodingKey {
            case piece, text, data, mediaType, fileName, savedFile = "localVideo", uploadId, preparationError, width, height
        }
    }
}
/// The home takes one answer for each live page, from the first device that sends it.
struct AnsweredPage: Codable, Equatable, Sendable {
    let sequence: Int
    let place: Int
    let fields: [Field]
    var key: String { Self.key(sequence: sequence, place: place) }
    /// As the home names it in the status of a conversation.
    static func key(sequence: Int, place: Int) -> String { "\(sequence):\(place)" }

    /// The home writes it as `[name, [values]]`.
    struct Field: Codable, Equatable, Sendable {
        let name: String
        let values: [String]
        init(name: String, values: [String]) { self.name = name; self.values = values }
        init(from decoder: any Decoder) throws {
            var pair = try decoder.unkeyedContainer()
            name = try pair.decode(String.self)
            values = try pair.decode([String].self)
        }
        func encode(to encoder: any Encoder) throws {
            var pair = encoder.unkeyedContainer()
            try pair.encode(name)
            try pair.encode(values)
        }
    }
}
extension ConversationSend {
    enum CodingKeys: String, CodingKey {
        case conversationId, content, senderLabel, mode, backendKey, accountId, model, reasoningEffort
        case senderMessageId, sentAtUnixMilliseconds, ownerReadThroughSequence, ownerFinishedSequences, reconcilesSequence, notificationName, answersPage, answersPages
    }
    init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        conversationId = try c.decodeIfPresent(String.self, forKey: .conversationId)
        content = try c.decode([Piece].self, forKey: .content)
        senderLabel = try c.decodeIfPresent(String.self, forKey: .senderLabel) ?? "You"
        mode = try c.decodeIfPresent(String.self, forKey: .mode) ?? "steer"
        backendKey = try c.decodeIfPresent(String.self, forKey: .backendKey)
        accountId = try c.decodeIfPresent(String.self, forKey: .accountId)
        model = try c.decodeIfPresent(String.self, forKey: .model)
        reasoningEffort = try c.decodeIfPresent(String.self, forKey: .reasoningEffort)
        reasoningEffortIsSet = c.contains(.reasoningEffort)
        senderMessageId = try c.decode(String.self, forKey: .senderMessageId)
        sentAtUnixMilliseconds = try c.decode(Int64.self, forKey: .sentAtUnixMilliseconds)
        ownerReadThroughSequence = try c.decodeIfPresent(Int.self, forKey: .ownerReadThroughSequence)
        ownerFinishedSequences = try c.decodeIfPresent([Int].self, forKey: .ownerFinishedSequences)
        reconcilesSequence = try c.decodeIfPresent(Int.self, forKey: .reconcilesSequence)
        notificationName = try c.decodeIfPresent(String.self, forKey: .notificationName)
        answersPage = try c.decodeIfPresent(AnsweredPage.self, forKey: .answersPage)
        answersPages = try c.decodeIfPresent([AnsweredPage].self, forKey: .answersPages)
    }
    func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(conversationId, forKey: .conversationId)
        try c.encode(content, forKey: .content); try c.encode(senderLabel, forKey: .senderLabel)
        try c.encode(mode, forKey: .mode); try c.encodeIfPresent(backendKey, forKey: .backendKey)
        try c.encodeIfPresent(accountId, forKey: .accountId)
        try c.encodeIfPresent(model, forKey: .model)
        if let reasoningEffort { try c.encode(reasoningEffort, forKey: .reasoningEffort) }
        else if reasoningEffortIsSet { try c.encodeNil(forKey: .reasoningEffort) }
        try c.encode(senderMessageId, forKey: .senderMessageId)
        try c.encode(sentAtUnixMilliseconds, forKey: .sentAtUnixMilliseconds)
        try c.encodeIfPresent(ownerReadThroughSequence, forKey: .ownerReadThroughSequence)
        try c.encodeIfPresent(ownerFinishedSequences, forKey: .ownerFinishedSequences)
        try c.encodeIfPresent(reconcilesSequence, forKey: .reconcilesSequence)
        try c.encodeIfPresent(notificationName, forKey: .notificationName)
        try c.encodeIfPresent(answersPage, forKey: .answersPage)
        try c.encodeIfPresent(answersPages, forKey: .answersPages)
    }
}

struct ConversationDelivery: Decodable, Sendable {
    let conversationId: String?
    let fate: String
    let refusalReason: String?
    var reason: String? = nil
    var accepted: Bool { ["accepted", "recorded", "started", "injected", "queued", "uncertain"].contains(fate) }
    static let savedSessionMissingReason = "The saved session is missing."
    static let savedSessionMissing = savedSessionMissingReason + " Start a new conversation to go on."
    static func suppressedNote(_ reason: String?) -> String { Undelivered.note("Not delivered", reason ?? "no longer applicable") }
    static func refusalNote(_ reason: String?, detail: String? = nil) -> String {
        Undelivered.note("Not delivered", (reason == "attachment_not_supported" ? nil : detail) ?? refusalText(reason))
    }
    static func refusalText(_ reason: String?) -> String {
        switch reason {
        case "no_such_conversation": "there is no such conversation to send to"
        case "model_resolution_failed": "the selected model is unavailable"
        case "backend_rejected_prompt": "the provider rejected this prompt"
        case "backend_did_not_start": "the backend did not start"
        case "session_did_not_load": "the backend could not open the conversation"
        case "write_to_backend_failed": "the backend did not receive it"
        case "attachment_not_supported": "this agent cannot read one or more attachments. Remove the unsupported image or file, then send the message again"
        case "no_running_turn_to_steer_into": "there was no running turn to steer into"
        case "backend_cannot_steer": "this backend cannot take a message during a turn"
        case "running_turn_changed_before_steer": "the running turn changed before delivery"
        case "running_turn_cannot_accept_steer": "the running turn cannot accept steering"
        case "message_cannot_be_steered": "this message content cannot be steered"
        case "backend_rejected_steer": "the backend did not accept the message during this turn"
        case "command_cannot_join_running_turn": "a command cannot join a turn that is already running"
        case "remote_steer_not_delivered": "the machine did not take this steer in time"
        case "stopped_before_delivery": "it was stopped before the agent got it"
        case "refused_before_acceptance": "Regular Staff refused this message"
        case "recipient_unavailable": "the recipient no longer exists"
        case "machine_unavailable": "its machine can no longer join"
        case "conversation_save_failed": "the conversation could not save"
        case "home_restarted_before_acceptance": "Regular Staff restarted before it accepted this message"
        case "page_answered": "this page has its answer already"
        case "recipient_conversation_replaced": "the recipient's conversation was replaced"
        default: "the backend could not receive the message"
        }
    }
}
