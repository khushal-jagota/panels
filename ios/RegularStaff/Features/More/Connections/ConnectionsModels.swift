import Foundation

/// A list from the home. A row that this app cannot read leaves the other rows on the screen.
@propertyWrapper struct ReadableRows<Row: Codable & Sendable & Equatable>: Codable, Sendable, Equatable {
    private struct Skip: Decodable { init(from decoder: Decoder) throws {} }
    var wrappedValue: [Row]
    init(wrappedValue: [Row]) { self.wrappedValue = wrappedValue }
    init(from decoder: Decoder) throws {
        var list = try decoder.unkeyedContainer(), rows: [Row] = []
        while !list.isAtEnd {
            if let row = try? list.decode(Row.self) { rows.append(row) } else { _ = try list.decode(Skip.self) }
        }
        wrappedValue = rows
    }
    func encode(to encoder: Encoder) throws { try wrappedValue.encode(to: encoder) }
}

struct ConnectionAccount: Codable, Sendable, Identifiable, Equatable {
    let accountId: String
    let service: String
    let serviceName: String
    /// The address that the service gives. Nil when the service gives none.
    let name: String?
    let authType: String
    let permission: String
    let state: String
    let stoppedAt: Double?
    /// The scripts that a person approved. Each asks again without its approval.
    @ReadableRows var scripts: [Script]
    struct Script: Codable, Sendable, Identifiable, Equatable {
        let approvalId: String
        let name: String
        let covers: String
        /// A script of Regular Staff itself. It never asks, so a person can only turn it off.
        let builtIn: Bool
        var id: String { approvalId }
    }
    /// What a machine that is away can still do after Disconnect. An older home sends none.
    var disconnectNote: String?
    /// Only for iMessage. Every page shows this one state.
    var mac: ConnectedMac?
    var id: String { accountId }
    var isStopped: Bool { state == "signed_out" }
    var label: String { name ?? serviceName }
    /// The same words as on the web. The end of a login from a GitHub code can reach the other logins of the person.
    var disconnectQuestion: String {
        let question = service == "github" && authType == "short_code"
            ? "Disconnect GitHub on every machine? This can also sign out gh in your own terminals."
            : "Disconnect for every agent?"
        return [question, disconnectNote].compactMap(\.self).joined(separator: " ")
    }
}
struct ConnectedMac: Codable, Sendable, Equatable {
    struct Access: Codable, Sendable, Equatable { let disk: Bool; let contacts: Bool }
    let machineId: String
    let name: String?
    let isAway: Bool
    /// Nil before the first look.
    let access: Access?
    let sending: Bool
    /// Only the memory says this.
    var learnsContacts: Bool?
    var line: String { (name ?? "Your Mac") + (isAway ? ", away" : "") }
    /// An away Mac cannot be asked, so it is never shown as a Mac without access.
    func lacksAccess(_ right: MessagesRight) -> Bool {
        guard let access, !isAway else { return false }
        return right == .disk ? !access.disk : right == .contacts && !access.contacts
    }
}
/// One Mac that can read and send with Messages.
struct MessagesMac: Decodable, Sendable, Identifiable {
    let machineId: String
    let name: String
    let isAway: Bool
    var sending: Bool?
    /// The first step on this Mac brings the helper to it.
    var needsHelper: Bool?
    var id: String { machineId }
}
struct MessagesAccess: Decodable, Sendable { let disk: Bool; let contacts: Bool; let automation: Bool }
struct MessagesSetupAnswer: Decodable, Sendable { let access: MessagesAccess; let helper: String; var turnOffFullDiskAccess: String? }
/// The words of web/src/components/connections/MessagesSetup.svelte. The raw value is the step that the home knows.
enum MessagesRight: String, CaseIterable, Identifiable {
    case disk, contacts, automation
    var id: Self { self }
    var title: String { switch self { case .disk: "Chat history"; case .contacts: "Contact names"; case .automation: "Sending" } }
    var key: String { switch self { case .disk: "Allow reading"; case .contacts: "Allow names"; case .automation: "Allow sending" } }
    var reason: String {
        switch self {
        case .disk: "Read messages, check recipients in existing chats and send files. Full Disk Access also covers your other files."
        case .contacts: "Match numbers and email addresses to names in Contacts. You still see the exact recipients."
        case .automation: "Off until you allow it. Agents can then send an iMessage to an exact number or email."
        }
    }
    func help(_ helper: String) -> String {
        switch self {
        case .disk: "Drag \(helper) from Finder into Full Disk Access and turn it on."
        case .contacts: "Check Privacy & Security → Contacts on the Mac."
        case .automation: "Open Messages and sign in. Check Privacy & Security → Automation → Messages."
        }
    }
    func isGranted(_ access: MessagesAccess) -> Bool { switch self { case .disk: access.disk; case .contacts: access.contacts; case .automation: access.automation } }
    /// macOS can allow sending before the person allows it here.
    func isAllowed(_ access: MessagesAccess, on mac: MessagesMac) -> Bool { isGranted(access) && (self != .automation || mac.sending == true) }
}
struct ConnectionAccounts: Codable, Sendable { @ReadableRows var accounts: [ConnectionAccount] }

/// One row of the Connected list: a service with all of its accounts.
struct ConnectedService: Identifiable, Equatable {
    let service: String
    let accounts: [ConnectionAccount]
    var id: String { service }
    var name: String { accounts[0].serviceName }
    var stopped: ConnectionAccount? { accounts.first(where: \.isStopped) }
    var withoutAccess: ConnectionAccount? { accounts.first { $0.mac?.lacksAccess(.disk) == true } }

    static func group(_ accounts: [ConnectionAccount]) -> [ConnectedService] {
        var order: [String] = [], byService: [String: [ConnectionAccount]] = [:]
        for account in accounts {
            if byService[account.service] == nil { order.append(account.service) }
            byService[account.service, default: []].append(account)
        }
        return order.map { ConnectedService(service: $0, accounts: byService[$0]!) }
            .sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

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
struct ConnectionTool: Codable, Sendable, Identifiable, Equatable {
    let tool: String
    let description: String
    let effect: String
    var choice: String
    let label: String
    var id: String { tool }
}
struct ConnectionTools: Codable, Sendable, Equatable {
    var account: ConnectionAccount
    @ReadableRows var tools: [ConnectionTool]

    struct Group: Identifiable, Equatable {
        let id: String
        let title: String
        let tools: [ConnectionTool]
        /// Nil when the tools of the group differ.
        var choice: ConnectionToolChoice? {
            let choices = Set(tools.map(\.choice))
            return choices.count == 1 ? choices.first.flatMap(ConnectionToolChoice.init(rawValue:)) : nil
        }
    }
    var groups: [Group] {
        [("read", "Reading"), ("change", "Changing"), ("delete", "Deleting"), ("unknown", "Does not say")].compactMap { effect, title in
            let found = tools.filter { $0.effect == effect }
            return found.isEmpty ? nil : Group(id: effect, title: title, tools: found)
        }
    }
}

enum ConnectionWords {
    /// "reply_to" and "replyTo" both read as "Reply to".
    static func field(_ id: String) -> String {
        let words = id.replacing(/([a-z0-9])([A-Z])/) { "\($0.1) \($0.2)" }.split(whereSeparator: { "_-. ".contains($0) }).map { $0.lowercased() }.joined(separator: " ")
        return words.prefix(1).uppercased() + words.dropFirst()
    }
}

struct ConnectionService: Codable, Sendable, Identifiable, Equatable {
    let service: String
    let name: String
    let aliases: [String]
    let categories: [Int]
    /// The place of the icon in the sprite, in pixels. Nil shows the first letter.
    let icon: [Double]?
    /// The recommended way first.
    let ways: [String]
    var id: String { service }
}
struct ConnectionServiceList: Codable, Sendable {
    struct Group: Codable, Sendable { let name: String; let first: [String] }
    let categories: [String]
    @ReadableRows var services: [ConnectionService]
    let suggested: [String]
    let groups: [Group]
}

/// The services in the order that the page shows them.
struct ConnectionServiceIndex: Sendable {
    static let popular = "Popular"
    let count: Int
    let byID: [String: ConnectionService]
    let chips: [String]
    private let services: [ConnectionService]
    private let searchable: [(name: String, others: [String])]
    private let inChip: [String: [ConnectionService]]
    private let wellKnown: Set<String>

    init(_ list: ConnectionServiceList) {
        count = list.services.count
        services = list.services
        searchable = list.services.map { ($0.name.lowercased(), $0.aliases.map { $0.lowercased() } + [$0.service.replacingOccurrences(of: "_", with: " ")]) }
        let byID = Dictionary(list.services.map { ($0.service, $0) }, uniquingKeysWith: { first, _ in first })
        self.byID = byID
        var inChip: [String: [ConnectionService]] = [:]
        func add(_ chip: String, first: [String], rest: [ConnectionService]) {
            let leading = first.compactMap { byID[$0] }, seen = Set(leading.map(\.service))
            inChip[chip] = leading + rest.filter { !seen.contains($0.service) }
        }
        add(Self.popular, first: list.suggested, rest: list.services)
        for group in list.groups {
            let category = list.categories.firstIndex(of: group.name)
            add(group.name, first: group.first, rest: category.map { index in list.services.filter { $0.categories.contains(index) } } ?? [])
        }
        self.inChip = inChip
        chips = [Self.popular] + list.groups.map(\.name)
        wellKnown = Set(list.suggested + list.groups.flatMap(\.first))
    }

    /// A name that starts with the search comes first, and a well-known service before another.
    func find(_ search: String) -> [ConnectionService] {
        let wanted = search.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !wanted.isEmpty else { return [] }
        var starts: [ConnectionService] = [], holds: [ConnectionService] = [], others: [ConnectionService] = []
        for (service, words) in zip(services, searchable) {
            if words.name.hasPrefix(wanted) { starts.append(service) }
            else if words.name.contains(wanted) { holds.append(service) }
            else if words.others.contains(where: { $0.contains(wanted) }) { others.append(service) }
        }
        return [starts, holds, others].flatMap { found in
            found.filter { wellKnown.contains($0.service) } + found.filter { !wellKnown.contains($0.service) }
        }
    }
    /// Popular leaves out what is connected, as its place is above.
    func list(_ chip: String, connected: Set<String>) -> [ConnectionService] {
        let found = inChip[chip] ?? []
        return chip == Self.popular ? found.filter { !connected.contains($0.service) } : found
    }
}

struct ConnectionSetupField: Codable, Sendable, Identifiable, Equatable {
    let key: String
    let label: String
    let inputType: String
    let required: Bool
    let secret: Bool
    let placeholder: String?
    let description: String?
    var id: String { key }
}
struct ConnectionSetup: Codable, Sendable, Equatable {
    struct KeyWay: Codable, Sendable, Equatable {
        let authType: String
        let fields: [ConnectionSetupField]
        /// The help text of the service names the page that makes its key.
        var keyPage: URL? {
            for text in fields.compactMap(\.description) {
                guard let range = text.range(of: #"https://[^\s)\]"'<>]+"#, options: .regularExpression) else { continue }
                let address = String(text[range]).trimmingCharacters(in: CharacterSet(charactersIn: ".,;:"))
                if !address.contains("{"), let url = URL(string: address), url.host != nil { return url }
            }
            return nil
        }
    }
    struct Saved: Codable, Sendable, Equatable, Identifiable {
        let accountId: String
        let name: String?
        var id: String { accountId }
    }
    let service: String
    let keyWays: [KeyWay]
    let clientFields: [ConnectionSetupField]
    /// One step for a person who makes an own ID and secret. The home writes the words, for the web too.
    struct Step: Codable, Sendable, Equatable {
        struct Page: Codable, Sendable, Equatable { let label: String; let address: String }
        /// `**` stands around the words that the person sees on the page of the service.
        let text: String
        var page: Page? = nil
        var copy: String? = nil
        var afterCopy: String? = nil
        var fields = false
        var help: String? = nil
    }
    let returnAddress: String
    /// A home from before these steps sends none.
    var steps: [Step]? = nil
    /// Why the person cannot make an own ID and secret here.
    var setupProblem: String? = nil
    let savedSetups: [Saved]
}
struct ConnectionSignIn: Codable, Sendable, Equatable {
    let attemptId: String
    let signInUrl: String
    /// Only GitHub sends one.
    var userCode: String? = nil
    let expiresAt: Double
}
struct ConnectionSignInResult: Codable, Sendable, Equatable {
    let attemptId: String
    let state: String
    let accountId: String?
    /// What went wrong, in the words of the home.
    var message: String? = nil
}

struct ConnectionSignInBody: Encodable, Sendable, Equatable {
    var service: String?
    var mcpAddress: String?
    var accountId: String?
    var client: [String: String]?
    var setupOf: String?
    let returnTo = "iphone_app"
    enum CodingKeys: String, CodingKey {
        case service, client, mcpAddress = "mcp_address", accountId = "account_id", setupOf = "setup_of", returnTo = "return_to"
    }
}
struct ConnectionKeyBody: Encodable, Sendable, Equatable {
    var service: String?
    var mcpAddress: String?
    var accountId: String?
    let authType: String
    let fields: [String: String]
    enum CodingKeys: String, CodingKey {
        case service, fields, mcpAddress = "mcp_address", accountId = "account_id", authType = "auth_type"
    }
}

enum ConnectionResources {
    static let accounts = ResourceRegistration<ConnectionAccounts>(key: "/api/connections", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let dangerousMode = ResourceRegistration<SettingsDangerousMode>(key: "/api/connections/dangerous-mode", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static func tools(_ account: String) -> ResourceRegistration<ConnectionTools> {
        .init(key: "/api/connections/accounts/" + account + "/tools", versioned: false)
    }
}

extension APIClient {
    func connectionServices() async throws -> ConnectionServiceList { try await get("/api/connections/catalog") }
    func connectionSetup(_ service: String) async throws -> ConnectionSetup { try await get("/api/connections/services/\(service)/setup") }
    func connectionSignIn(_ attempt: String) async throws -> ConnectionSignInResult { try await get("/api/connections/sign-ins/\(attempt)") }
    func startConnectionSignIn(_ body: ConnectionSignInBody) async throws -> ConnectionSignIn {
        try await connectionWrite("/api/connections/sign-ins", method: "POST", body: body)
    }
    func messagesMacs(of account: String?) async throws -> [MessagesMac] {
        try await get("/api/connections/imessage/macs" + (account.map { "?account_id=\($0)" } ?? ""))
    }
    /// The Mac can wait for the person, so this has the long limit of a connection.
    func messagesSetup(_ machine: String, action: String) async throws -> MessagesSetupAnswer {
        try await connectionWrite("/api/connections/imessage/setup", method: "POST", body: ["machine_id": machine, "action": action])
    }
    func connectWithKey(_ body: ConnectionKeyBody) async throws -> ConnectionAccount {
        try await connectionWrite("/api/connections/keys", method: "POST", body: body)
    }
    /// False when the service did not confirm that the login ended there too.
    func disconnect(_ account: String) async throws -> Bool {
        struct Done: Decodable, Sendable { let ended: Bool? }
        let done: Done = try await connectionWrite("/api/connections/accounts/\(account)", method: "DELETE", body: String?.none)
        return done.ended != false
    }
    func setConnectionPermission(_ account: String, permission: ConnectionPermission? = nil, choices: [String: ConnectionToolChoice]? = nil) async throws {
        struct Body: Encodable { let permission: String?; let choices: [String: String]? }
        struct Done: Decodable, Sendable {}
        let _: Done = try await connectionWrite("/api/connections/accounts/\(account)/permissions", method: "PATCH",
                                                body: Body(permission: permission?.rawValue, choices: choices?.mapValues(\.rawValue)))
    }
    func takeBackScript(_ script: ConnectionAccount.Script, of account: String) async throws {
        struct Done: Decodable, Sendable {}
        let _: Done = try await connectionWrite("/api/connections/accounts/\(account)/scripts/\(script.approvalId)", method: "DELETE", body: String?.none)
    }
    func setConnectionDangerousMode(enabled: Bool) async throws -> SettingsDangerousMode {
        try await connectionWrite("/api/connections/dangerous-mode", method: "PUT", body: ["enabled": enabled])
    }
    func undoConnectionChange(_ card: String) async throws -> ConversationBody { try await connectionCard(card, "undo") }
    func retryConnectionDelivery(_ card: String) async throws -> ConversationBody { try await connectionCard(card, "retry-delivery") }
    func answerConnectionCard(_ card: String, answer: String) async throws -> ConversationBody {
        try await connectionWrite("/api/connections/cards/\(card)/answer", method: "POST", body: ["answer": answer])
    }
    private func connectionCard(_ card: String, _ action: String) async throws -> ConversationBody {
        try await connectionWrite("/api/connections/cards/\(card)/\(action)", method: "POST", body: [String: String]())
    }

    func connectionWrite<Body: Encodable, Answer: Decodable>(_ path: String, method: String, body: Body?) async throws -> Answer {
        var request = try self.request(try url(path))
        request.httpMethod = method
        // The service itself must answer before the home does.
        request.timeoutInterval = 60
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(Answer.self, from: data)
    }
}
