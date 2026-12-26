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

extension ConnectionCard {
    /// The home can get a new type before this app does. Its card then shows only the words of the home.
    var isKnown: Bool { ["action", "script", "sign_in", "permission_change"].contains(type) }
    static let elsewhere = "Do this on the web or in the Mac app."

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(type: try values.decode(String.self, forKey: .type), service: "", serviceName: "", accountId: nil, accountName: nil)
        guard isKnown else { return }
        self.init(type: type, service: try values.decode(String.self, forKey: .service), serviceName: try values.decode(String.self, forKey: .serviceName),
                  accountId: try values.decodeIfPresent(String.self, forKey: .accountId), accountName: try values.decodeIfPresent(String.self, forKey: .accountName),
                  reason: try values.decodeIfPresent(String.self, forKey: .reason), tool: try values.decodeIfPresent(String.self, forKey: .tool),
                  input: try values.decodeIfPresent(String.self, forKey: .input))
    }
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

/// The whole request, field by field. A value and a name stay apart, so no value can look like a field.
struct ConnectionRequestData: Equatable {
    struct Field: Equatable { let name, value: String }
    let fields: [Field]

    init(_ card: ConnectionCard) {
        guard let input = card.input, let object = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? NSDictionary else {
            fields = card.input.flatMap { $0.isEmpty ? nil : [Field(name: "Request", value: Self.visible($0))] } ?? []; return
        }
        func rank(_ key: String) -> Int {
            let name = key.lowercased()
            if ["to", "recipient", "recipients"].contains(name) { return 0 }
            if ["cc", "bcc"].contains(name) { return 1 }
            if Self.headlines.contains(name) { return 2 }
            return Self.bodies.contains(name) ? 4 : 3
        }
        // A Swift dictionary takes two spellings of the same letter as one key, and then one field is lost.
        fields = object.map { (key: "\($0.key)", value: $0.value) }.sorted { (rank($0.key), $0.key) < (rank($1.key), $1.key) }
            .map { Field(name: Self.visible(ConnectionWords.field($0.key)), value: Self.visible(Self.words($0.value))) }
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
