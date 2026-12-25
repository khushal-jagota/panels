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
    var input: String? = nil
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
    /// What the request is about, and who gets it: "To ada@example.com, bcc eve@example.com".
    var about: String? = nil
    var recipients: String? = nil
}

/// The whole request in plain lines. The names of its fields stay, so nothing in it is hidden.
struct ConnectionRequestData: Equatable {
    let text: String

    init(_ card: ConnectionCard) {
        guard let input = card.input, let object = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? NSDictionary else {
            text = Self.visible(card.input ?? ""); return
        }
        func rank(_ key: String) -> Int {
            let name = key.lowercased()
            if ["to", "recipient", "recipients"].contains(name) { return 0 }
            if ["cc", "bcc"].contains(name) { return 1 }
            if Self.headlines.contains(name) { return 2 }
            return Self.bodies.contains(name) ? 4 : 3
        }
        // A Swift dictionary takes two spellings of the same letter as one key, and then one field is lost.
        let fields = object.map { (key: "\($0.key)", value: $0.value) }.sorted { (rank($0.key), $0.key) < (rank($1.key), $1.key) }
        text = fields.enumerated().map { place, field in
            let value = Self.visible(Self.words(field.value))
            let gap = rank(field.key) == 4 && place > 0 ? "\n" : ""
            return gap + Self.visible(ConnectionWords.field(field.key)) + (value.contains(where: \.isNewline) ? ":\n" : ": ") + value
        }.joined(separator: "\n")
    }
    private static let headlines: Set<String> = ["subject", "title", "summary", "name"]
    private static let bodies: Set<String> = ["body", "text", "message", "content", "html", "description"]
    /// The rule of `requestLines` on the web. Emoji use two of these characters, and there they hide nothing.
    private static let hidden = try! NSRegularExpression(pattern: #"(?<!\p{Extended_Pictographic})\x{FE0F}|(?<!\p{Extended_Pictographic}[\x{FE0F}\x{1F3FB}-\x{1F3FF}]?)\x{200D}|(?![\n\t\x{FE0F}\x{200D}]|\r\n)[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]"#)
    /// A character that the screen does not show gets its code in its place, such as "[U+202E]".
    private static func visible(_ text: String) -> String {
        let source = text as NSString, shown = NSMutableString(string: text)
        for match in hidden.matches(in: text, range: NSRange(location: 0, length: source.length)).reversed() {
            guard let found = source.substring(with: match.range).unicodeScalars.first else { continue }
            shown.replaceCharacters(in: match.range, with: String(format: "[U+%04X]", found.value))
        }
        return shown as String
    }
    private static func words(_ value: Any) -> String {
        if let text = value as? String { return text }
        if let list = value as? [String] { return list.joined(separator: ", ") }
        if value is NSNull { return "none" }
        guard let data = try? JSONSerialization.data(withJSONObject: value, options: [.fragmentsAllowed, .prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) else { return "\(value)" }
        return String(decoding: data, as: UTF8.self)
    }
}
