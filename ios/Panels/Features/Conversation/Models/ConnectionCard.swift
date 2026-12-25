import Foundation

/// What a connection card asks or tells. The body around it has the state.
struct ConnectionCard: Equatable, Codable, Sendable {
    let type: String
    let service: String
    let serviceName: String
    let accountId: String?
    let accountName: String?
    var reason: String? = nil
    /// Nil is a request to the service outside its list of tools.
    var tool: String? = nil
    var description: String? = nil
    var input: String? = nil
    var outcome: String? = nil
    var failure: String? = nil
    var scriptName: String? = nil
    var before: String? = nil
    var after: String? = nil
    var tools: [ToolChange]? = nil
    struct ToolChange: Equatable, Codable, Sendable { let tool: String; let before: String?; let after: String }

    var account: String { accountName ?? serviceName }
}

extension ConversationBody {
    var isConnectionAsk: Bool { kind == "connection_card" && state == "pending" && ["action", "script"].contains(card?.type) }

    /// A connection ask takes the same way as every permission: the same card, the outbox and Review.
    var connectionPermission: ReviewAskState.Permission? {
        guard kind == "connection_card", state == "pending", let card, let cardId else { return nil }
        func option(_ id: String, _ label: String, _ kind: String) -> ReviewAskState.PermissionOption { .init(optionId: id, label: label, optionKind: kind) }
        let options: [ReviewAskState.PermissionOption]
        switch card.type {
        case "sign_in": options = [option("decline", "Decline", "reject_once")]
        // The home gives a script and a request outside the tool list one approval only.
        case "action" where card.tool != nil:
            options = [option("once", "Allow once", "allow_once"), option("always", "Always allow", "allow_always"),
                       option("everything", "Always allow everything in \(card.serviceName)", "allow_always"), option("decline", "No", "reject_once")]
        case "action": options = [option("once", "Allow once", "allow_once"), option("decline", "No", "reject_once")]
        case "script": options = [option("once", "Allow this script", "allow_once"), option("decline", "No", "reject_once")]
        default: return nil
        }
        return .init(askId: cardId, title: ConnectionCardWords.title(card), detail: nil, options: options, connection: self)
    }

    /// The home answers a card that is not open with its present state.
    func took(_ answer: String) -> Bool {
        ["once": "allowed_once", "always": "always_allowed", "everything": "everything_allowed", "decline": "declined"][answer] == state
    }
}

enum ConnectionCardWords {
    static func title(_ card: ConnectionCard) -> String {
        switch card.type {
        case "sign_in": card.serviceName
        case "script": "Run a script that uses \(card.serviceName)"
        default: card.tool.map(ConnectionWords.tool) ?? "Send a request to \(card.serviceName)"
        }
    }
    static func ask(_ card: ConnectionCard) -> String { card.type == "sign_in" ? UserAttentionLabel.signIn : UserAttentionLabel.permission }

    /// The end of a card in words.
    static func ended(_ body: ConversationBody) -> String {
        guard let card = body.card else { return "" }
        let sends = card.tool.map { $0.lowercased().split(whereSeparator: { !$0.isLetter }).contains { ["send", "reply"].contains($0) } } == true
        let outcome = switch card.outcome {
        case "done": sends ? " Sent." : " Done."
        case "failed": " It failed."
        case "unknown": " The result is not known."
        default: ""
        }
        return switch body.state {
        case "connected": "Connected"
        case "allowed_once": "Allowed once." + outcome
        case "always_allowed": "Always allowed." + outcome
        case "everything_allowed": "Everything in \(card.serviceName) is allowed." + outcome
        case "allowed_by_dangerous_mode": "Permission allowed once by Dangerous mode for connections"
        case "declined" where card.type == "sign_in": "Declined"
        case "declined": "You said no. Nothing was \(sends ? "sent" : "done")."
        case "canceled": card.type == "sign_in" ? "Canceled" : "Canceled. Nothing was \(sends ? "sent" : "done")."
        case "changed": "Changed permissions"
        case "undone": "Undone"
        default: ask(card)
        }
    }
    static func permission(_ value: String?) -> String { value.flatMap(ConnectionPermission.init(rawValue:))?.label.lowercasedFirst ?? "" }
    static func preview(_ body: ConversationBody) -> String {
        guard let card = body.card else { return "" }
        switch card.type {
        case "sign_in": return card.accountName.map { "\(card.serviceName), \($0)" } ?? card.serviceName
        case "script": return card.scriptName ?? card.serviceName
        case "permission_change":
            let change = card.before != card.after ? permission(card.after) : card.tools.map { $0.count == 1 ? choice($0[0], after: true) : "\($0.count) tools" } ?? ""
            return "\(card.account): \(change)"
        default: return ConnectionRequestData(card).headline ?? title(card)
        }
    }
    static func before(_ card: ConnectionCard) -> String {
        guard card.before == card.after, let tools = card.tools, !tools.isEmpty else { return "Before: \(permission(card.before))." }
        return "Before: " + tools.map { choice($0, after: false) }.joined(separator: ", ") + "."
    }
    private static func choice(_ change: ConnectionCard.ToolChange, after: Bool) -> String {
        let value = after ? change.after : change.before
        return ConnectionWords.tool(change.tool) + " " + (value.flatMap(ConnectionToolChoice.init(rawValue:))?.label.lowercasedFirst ?? "not set")
    }
    static func tooLate(_ body: ConversationBody) -> String {
        "Your answer came too late, so it did not count. This request is closed: \(ended(body))"
    }
}
extension String { var lowercasedFirst: String { prefix(1).lowercased() + dropFirst() } }

/// The whole request in plain lines. The names of its fields stay, so nothing in it is hidden.
struct ConnectionRequestData: Equatable {
    let headline: String?
    let text: String

    init(_ card: ConnectionCard) {
        guard let input = card.input, let object = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? [String: Any] else {
            headline = nil; text = card.input ?? ""; return
        }
        func rank(_ key: String) -> Int {
            let name = key.lowercased()
            if ["to", "recipient", "recipients"].contains(name) { return 0 }
            if ["cc", "bcc"].contains(name) { return 1 }
            if Self.headlines.contains(name) { return 2 }
            return Self.bodies.contains(name) ? 4 : 3
        }
        let keys = object.keys.sorted { (rank($0), $0) < (rank($1), $1) }
        headline = keys.first { rank($0) == 2 && (object[$0] as? String)?.isEmpty == false }.flatMap { object[$0] as? String }
            ?? (card.tool == nil ? [object["method"] as? String, (object["path"] ?? object["endpoint"] ?? object["url"]) as? String].compactMap { $0 }.joined(separator: " ").nonEmpty : nil)
        text = keys.map { key in
            let value = Self.words(object[key]!)
            let gap = rank(key) == 4 && key != keys.first ? "\n" : ""
            return gap + ConnectionWords.tool(key) + (value.contains("\n") ? ":\n" : ": ") + value
        }.joined(separator: "\n")
    }
    private static let headlines: Set<String> = ["subject", "title", "summary", "name"]
    private static let bodies: Set<String> = ["body", "text", "message", "content", "html", "description"]
    private static func words(_ value: Any) -> String {
        if let text = value as? String { return text }
        if let list = value as? [String] { return list.joined(separator: ", ") }
        if value is NSNull { return "none" }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return "\(value)" }
        return String(decoding: data, as: UTF8.self)
    }
}
private extension String { var nonEmpty: String? { isEmpty ? nil : self } }
