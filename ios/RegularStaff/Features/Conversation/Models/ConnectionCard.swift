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
    /// Only a command has these: what Regular Staff runs, and its whole text.
    var runs: String? = nil
    var text: String? = nil

    var detail: String? = nil
    var outcome: String? = nil
    var ticketId: String? = nil
    var isCommand: Bool { type == "command" }
}

extension ConnectionCard {
    /// The home can get a new type before this app does. Its card then shows only the words of the home.
    var isKnown: Bool { ["action", "script", "sign_in", "permission_change", "command", "cloud_setup", "subagent_ask"].contains(type) }
    static let elsewhere = "Do this on the web or in the Mac app."

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        self.init(type: try values.decode(String.self, forKey: .type), service: "", serviceName: "", accountId: nil, accountName: nil)
        guard isKnown else { return }
        if type == "cloud_setup" {
            ticketId = try values.decode(String.self, forKey: .ticketId)
            return
        }
        if type == "subagent_ask" {
            detail = try values.decodeIfPresent(String.self, forKey: .detail)
            return
        }
        if isCommand {
            runs = try values.decode(String.self, forKey: .runs)
            text = try values.decode(String.self, forKey: .text)
            return
        }
        self.init(type: type, service: try values.decode(String.self, forKey: .service), serviceName: try values.decode(String.self, forKey: .serviceName),
                  accountId: try values.decodeIfPresent(String.self, forKey: .accountId), accountName: try values.decodeIfPresent(String.self, forKey: .accountName),
                  reason: try values.decodeIfPresent(String.self, forKey: .reason), tool: try values.decodeIfPresent(String.self, forKey: .tool),
                  input: try values.decodeIfPresent(String.self, forKey: .input), outcome: try values.decodeIfPresent(String.self, forKey: .outcome))
    }
}

extension ConversationBody {
    var isConnectionAsk: Bool { kind == "connection_card" && state == "pending" && ["action", "script", "command", "subagent_ask"].contains(card?.type) }

    /// A connection ask takes the same way as every permission: the same card, the outbox and Review.
    var connectionPermission: ReviewAskState.Permission? {
        guard kind == "connection_card", state == "pending", let card, let cardId else { return nil }
        func option(_ id: String, _ label: String, _ kind: String) -> ReviewAskState.PermissionOption { .init(optionId: id, label: label, optionKind: kind) }
        let options: [ReviewAskState.PermissionOption]
        switch card.type {
        case "sign_in", "cloud_setup": options = [option("decline", "No", "reject_once")]
        // The home gives a script and a request outside the tool list one approval only.
        case "action" where card.tool != nil:
            options = [option("once", "Allow once", "allow_once"), option("always", "Always allow", "allow_always"),
                       option("everything", "Always allow everything in \(card.serviceName)", "allow_always"), option("decline", "No", "reject_once")]
        case "action", "subagent_ask": options = [option("once", "Allow once", "allow_once"), option("decline", "No", "reject_once")]
        case "script": options = [option("once", "Allow this script", "allow_once"), option("decline", "No", "reject_once")]
        case "command": options = [option("allow_command", card.runs == "command" ? "Allow this command" : "Allow this script", "allow_once"), option("decline", "No", "reject_once")]
        default: return nil
        }
        return .init(askId: cardId, title: words?.title ?? card.serviceName, detail: words?.line, options: options, connection: self)
    }

    /// The home answers a card that is not open with its present state.
    func took(_ answer: String) -> Bool {
        ["once": "allowed_once", "allow_command": "allowed_once", "always": "always_allowed", "everything": "everything_allowed", "decline": "declined"][answer] == state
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
    var parts: [PermissionPart]? = nil
}

struct PermissionPart: Equatable, Codable, Sendable {
    var row, v, strong, text, label, code, date, serviceId: String?
    var mono: Bool?

    static func agentRequest(title: String, detail: String?) -> [Self] {
        guard let detail, !detail.isEmpty else { return [] }
        let shown = HiddenCharacters.visible(detail)
        guard title == "Change files" else { return [.init(code: shown)] }
        let labels = ["update": "Changed", "add": "New", "delete": "Deleted"]
        return shown.components(separatedBy: "\n").map { line in
            guard let space = line.firstIndex(of: " "), let label = labels[String(line[..<space])] else {
                return .init(code: line)
            }
            return .init(row: String(line[line.index(after: space)...]), v: label)
        }
    }

    func value(in zone: TimeZone = .current) -> String {
        guard let date, let v else { return v ?? "" }
        let raw = date.replacing(/(T\d\d:\d\d)(Z|[+-]\d\d:\d\d)$/) { $0.1 + ":00" + $0.2 }
        guard let instant = (try? Date(raw, strategy: .iso8601)) ?? (try? Date(raw, strategy: .iso8601.time(includingFractionalSeconds: true))),
              let offset = TimeZone(identifier: date.hasSuffix("Z") ? "GMT" : "GMT" + date.suffix(6)) else { return v }
        let base = v.components(separatedBy: " (UTC")[0]
        let seconds = offset.secondsFromGMT()
        if zone.secondsFromGMT(for: instant) == seconds { return base }
        if seconds == 0 { return base + " (UTC)" }
        let label = seconds % 3600 == 0 ? String(format: "%+d", seconds / 3600) : String(date.suffix(6))
        return base + " (UTC" + label + ")"
    }
}

extension ConversationBody {
    var requestParts: [PermissionPart] {
        if let parts = words?.parts { return parts }
        if let text = card?.text ?? card?.detail {
            return [PermissionPart(code: HiddenCharacters.visible(text))] + [words?.detail].compactMap { $0.map { PermissionPart(text: $0) } }
        }
        guard let card else { return [] }
        if card.type == "permission_change", let detail = words?.detail { return [.init(text: detail)] }
        return ConnectionRequestData(card).fields.map { .init(row: $0.name, v: $0.value) }
    }
}

/// The whole request, field by field. A value and a name stay apart, so no value can look like a field.
struct ConnectionRequestData: Equatable {
    struct Field: Equatable { let name, value: String }
    let fields: [Field]

    init(_ card: ConnectionCard) { self.init(input: card.input) }
    init(input: String?) {
        guard let input, let object = (try? JSONSerialization.jsonObject(with: Data(input.utf8))) as? NSDictionary else {
            fields = input.flatMap { $0.isEmpty ? nil : [Field(name: "Request", value: HiddenCharacters.visible($0))] } ?? []; return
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
            .map { Field(name: HiddenCharacters.visible(ConnectionWords.field($0.key)), value: HiddenCharacters.visible(Self.words($0.value))) }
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
