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
        return .init(askId: cardId, title: words?.title ?? card.serviceName, detail: words?.line, options: options, connection: self)
    }

    /// The home answers a card that is not open with its present state.
    func took(_ answer: String) -> Bool {
        ["once": "allowed_once", "always": "always_allowed", "everything": "everything_allowed", "decline": "declined"][answer] == state
    }
}

/// The home chooses these words, so that the web and this app say the same.
struct ConnectionCardWords: Equatable, Codable, Sendable {
    let title: String
    let line: String?
    /// What the open row says, such as the reason of a failure.
    let detail: String?
    /// Nil while the card waits.
    let settled: String?
}

/// The whole request in plain lines. The names of its fields stay, so nothing in it is hidden.
struct ConnectionRequestData: Equatable {
    let headline: String?
    let to: String?
    let text: String

    init(_ card: ConnectionCard) {
        guard let input = card.input, let object = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? [String: Any] else {
            headline = nil; to = nil; text = card.input ?? ""; return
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
        to = keys.first { rank($0) == 0 }.map { Self.words(object[$0]!) }
        text = keys.map { key in
            let value = Self.words(object[key]!)
            let gap = rank(key) == 4 && key != keys.first ? "\n" : ""
            return gap + ConnectionWords.field(key) + (value.contains("\n") ? ":\n" : ": ") + value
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
