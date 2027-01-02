import Foundation
import Observation

struct TicketDetail: Codable, Identifiable, Sendable {
    var locale: String? = nil
    var machineId: String? = nil
    var machineName: String? = nil
    var startingBranch: String? = nil
    let id: String
    let title: String
    let workerType: String?
    var workflow: TicketWorkerType? = nil
    let employeeBackend: String
    let employeeLaunchModel: String?
    let employeeLaunchReasoningEffort: String?
    /// Nil when nobody named an account, and from an older home.
    var employeeAccountId: String? = nil
    let employeeConfigurationEditable: Bool
    let stage: String
    let ticketStatus: String
    struct DecisionFeedback: Codable, Sendable {
        let status: String
        let decision: String?
        let fieldLabel: String?
        let decidedBy: Principal?
        let decidedByLabel: String?
    }
    var unresolvedDecisionFeedback: [DecisionFeedback]? = nil
    var workerErrorReason: String? = nil
    /// Why the Worker waits for GitHub before it starts.
    var githubWait: String? = nil
    let isBacklogged: Bool
    let blocked: Bool
    let blockerSummary: BlockerSummary?
    /// Nil only from a home that is older than review plans.
    var stageReviewers: [String: Principal?]? = nil
    var reviewerOff: String? { HomeNeed.reviewerChoice(reviewPlanSent: stageReviewers != nil).reason(homeLevel: nil) }
    let ceiling: String
    let ceilingHolder: Principal
    let manager: Principal
    let deadline: String?
    let projectId: String?
    let project: String?
    let managerId: String?
    let managerTitle: String?
    /// When its Manager was archived, and this Worker with it. An older home does not send it.
    var managerArchivedAt: Double? = nil
    let conversationId: String?
    let recap: String
    var recapRequestedAt: Double? = nil
    let recordSha256: String
    let fieldValues: [String: String]
    let fieldSummaries: [String: FieldSummary]?
    let fieldApprovals: [String: FieldApproval]
    struct ReviewChoice: Codable, Sendable { let stage: String; let approve: Bool; let scope: Bool }
    var reviewChoices: [ReviewChoice]? = nil
    var approvalLabels: [String: String]? = nil
    struct LastDecision: Codable, Sendable { var decision: String?; var proposalId: Int?; var actor: Principal?; var actorLabel: String? }
    var decision: LastDecision? = nil
    var sentBackNotes: [String: String]? = nil
    struct ReviewConversation: Codable, Sendable { let stage: String; let conversationId: String }
    /// Nil only from a home that is older than agent Reviewers.
    var reviewConversations: [ReviewConversation]? = nil
    let pendingProposal: TicketProposal?
    var reviewNote = TicketReviewNote.unsupported
    let agentState: String?
    let conversationSignal: ConversationSignal?
    let assigned: Bool?
    let awaitingApproval: Bool?
    let group: String?
}
enum TicketReviewNote: Codable, Sendable, Equatable {
    /// An older home sends no such field, and refuses an edit that has it.
    case unsupported
    case empty
    case text(String)

    init(from decoder: Decoder) throws {
        let value = try decoder.singleValueContainer()
        self = value.decodeNil() ? .empty : .text(try value.decode(String.self))
    }
    func encode(to encoder: Encoder) throws {
        var value = encoder.singleValueContainer()
        if case .text(let text) = self { try value.encode(text) } else { try value.encodeNil() }
    }
}
/// A missing field is not the same as null.
extension KeyedDecodingContainer {
    func decode(_ type: TicketReviewNote.Type, forKey key: Key) throws -> TicketReviewNote {
        guard contains(key) else { return .unsupported }
        return try decodeIfPresent(type, forKey: key) ?? .empty
    }
}
extension KeyedEncodingContainer {
    mutating func encode(_ value: TicketReviewNote, forKey key: Key) throws {
        if value != .unsupported { try encodeIfPresent(value, forKey: key) }
    }
}
struct BlockerSummary: Codable, Sendable { let blockedBy: [TicketBlocker] }
struct TicketBlocker: Codable, Sendable { let ticketId: String; let title: String; let stage: String; let href: String; var archived: Bool? = nil }
struct FieldSummary: Codable, Sendable { let byteCount: Int; let revision: String }
struct FieldApproval: Codable, Sendable {
    let method: String; let principal: Principal?; let displayLabel: String
    var sentBack: SentBack? = nil
    var wasSentBack: Bool { method == "sent_back" }
    /// The record of a command that failed, before the stages that repair it.
    var commandFailed: Bool { method == "failed" }
    struct SentBack: Codable, Sendable { var filesWithoutCopy: [String]? = nil }
}
struct TicketProposal: Codable, Sendable, Hashable {
    /// The Brief, or a new round of it.
    var isBrief: Bool { field.wholeMatch(of: /brief(_\d+)?/) != nil }
    var allowsSendBack: Bool { !isBrief }
    /// A reviewer handoff changes only the decision number, never the text under review.
    func sameContent(as other: Self) -> Bool {
        field == other.field && createdAt == other.createdAt && proposedBy == other.proposedBy && body == other.body
    }

    let field: String; let body: String; let proposedBy: String; let createdAt: Double; let proposalID: Int
    let usesProposalRevision: Bool
    var commandRun: CommandRun? = nil
    var card: ProposalCard? = nil
    /// The HTML that shows live in the proposal.
    var pages: [ShownPage]? = nil
    struct CommandRun: Codable, Sendable, Hashable {
        let runRecord: String
        let checkoutChanged: Bool
        func recordPath(ticketID: String) -> String { "/files/tickets/\(ticketID)/artifacts/\(runRecord)/run.json" }
    }

    private enum CodingKeys: String, CodingKey {
        case field, body, proposedBy, createdAt, revision, commandRun, card, pages
        case proposalID = "proposalId"
    }

    init(field: String, body: String, proposedBy: String, createdAt: Double, proposalID: Int, usesProposalRevision: Bool = false) {
        self.field = field; self.body = body; self.proposedBy = proposedBy; self.createdAt = createdAt
        self.proposalID = proposalID; self.usesProposalRevision = usesProposalRevision
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        field = try values.decode(String.self, forKey: .field)
        body = try values.decode(String.self, forKey: .body)
        proposedBy = try values.decode(String.self, forKey: .proposedBy)
        createdAt = try values.decode(Double.self, forKey: .createdAt)
        commandRun = try values.decodeIfPresent(CommandRun.self, forKey: .commandRun)
        card = try? values.decodeIfPresent(ProposalCard.self, forKey: .card)
        pages = try values.decodeIfPresent([ShownPage].self, forKey: .pages)
        let id = try values.decodeIfPresent(Int.self, forKey: .proposalID)
        usesProposalRevision = id == nil
        proposalID = try id ?? values.decode(Int.self, forKey: .revision)
    }

    func encode(to encoder: Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(field, forKey: .field)
        try values.encode(body, forKey: .body)
        try values.encode(proposedBy, forKey: .proposedBy)
        try values.encode(createdAt, forKey: .createdAt)
        try values.encode(proposalID, forKey: usesProposalRevision ? .revision : .proposalID)
        try values.encodeIfPresent(commandRun, forKey: .commandRun)
        try values.encodeIfPresent(card, forKey: .card)
        try values.encodeIfPresent(pages, forKey: .pages)
    }
}
struct ShownPage: Codable, Sendable, Hashable { let address: String; let byteCount: Int }
extension [ShownPage]? {
    var sizes: [String: Int] { Dictionary((self ?? []).map { ($0.address, $0.byteCount) }) { first, _ in first } }
}
struct TicketFieldBody: Codable, Sendable {
    let ticketId: String; let field: String; let value: String; let revision: String
    /// A result in parts. A card that this app cannot read leaves the text to show.
    let card: ProposalCard?
    /// What an edit of a result in parts changes.
    let editableText: String?
    let pages: [ShownPage]?

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        ticketId = try values.decode(String.self, forKey: .ticketId)
        field = try values.decode(String.self, forKey: .field)
        value = try values.decode(String.self, forKey: .value)
        revision = try values.decode(String.self, forKey: .revision)
        card = try? values.decodeIfPresent(ProposalCard.self, forKey: .card)
        editableText = try values.decodeIfPresent(String.self, forKey: .editableText)
        pages = try values.decodeIfPresent([ShownPage].self, forKey: .pages)
    }
}

enum ModelResources {
    /// The same ID in every home: `HOME_MACHINE_ID` in server/execution_identity.ts.
    static let homeMachineID = "75a49e78-97de-4e28-8dc5-79646761c46f"
    private static let path = "/api/conversation/backends"

    static func catalog(_ owner: ConversationOwner, machineID: String?) -> ResourceRegistration<TicketBackendCatalog> {
        var key = path
        if let machineID {
            if machineID != homeMachineID { key += "?machine_id=" + encoded(machineID) }
        } else if case .ticket(let id) = owner {
            key += "?ticket_id=" + encoded(id)
        }
        return ResourceRegistration(key: key, read: read)
    }

    /// `encodeURIComponent`, because the server compares the whole key.
    private static func encoded(_ id: String) -> String {
        let plain = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        return id.addingPercentEncoding(withAllowedCharacters: plain) ?? id
    }

    /// The backend route also finds models that the home has not saved yet; `/api/resource-body`
    /// gives saved facts only.
    @Sendable private static func read(_ api: APIClient, key: String) async throws -> ResourceRead {
        let items = URLComponents(string: key)?.queryItems ?? []
        let ticketID = items.first { $0.name == "ticket_id" }?.value
        let data = try await api.modelCatalogData(ticketID: ticketID, query: (ticketID == nil ? items : []) + [.init(name: "versioned", value: "true")])
        let answer = try JSONSerialization.jsonObject(with: data) as? [String: Any]
        // An older home answers with the list alone. The oldest gives its own list for any
        // machine, so a list for another machine must say whose it is.
        if answer?["backends"] != nil {
            guard !items.contains(where: { $0.name == "machine_id" }) else {
                throw APIError(status: 0, message: "Update the home to list this machine's models.")
            }
            return ResourceRead(data: data)
        }
        guard answer?["key"] as? String == key, let body = answer?["body"],
              let epoch = answer?["epoch"] as? String, let revision = answer?["revision"] as? String else { throw URLError(.badServerResponse) }
        return ResourceRead(data: try JSONSerialization.data(withJSONObject: body, options: [.fragmentsAllowed, .sortedKeys]), epoch: epoch, revision: revision)
    }
}

/// Match server/conversation/logic/model_name.ts even before the catalog arrives.
enum ModelName {
    static func display(_ id: String?, in backend: TicketBackend?) -> String? {
        guard let id = id ?? backend?.defaultModelId else { return nil }
        let row = backend?.availableModels.first { $0.id == id }
            ?? backend?.availableModels.first { $0.resolvedModelId == id }
        return row?.name ?? format(id)
    }

    static func format(_ id: String, label: String? = nil) -> String {
        if let name = label?.trimmingCharacters(in: .whitespacesAndNewlines), !name.isEmpty, name != id { return name }
        if id.isEmpty { return "Tool default" }
        var text = id
        if let suffix = text.range(of: #"\[([^\]]+)\]$"#, options: .regularExpression) {
            let size = text[suffix].dropFirst().dropLast().uppercased()
            text.replaceSubrange(suffix, with: " (\(size))")
        }
        return text.replacingOccurrences(of: #"(\d)-(?=\d(?:\D|$))"#, with: "$1.", options: .regularExpression)
            .split { $0.isWhitespace || "-_:/".contains($0) }
            .map { $0.prefix(1).uppercased() + $0.dropFirst() }
            .joined(separator: " ")
    }
}

struct TicketBackendCatalog: Decodable, Sendable {
    let backends: [TicketBackend]
}

/// The home's own answer about an agent. Older homes omit it.
struct BackendReadiness: Decodable, Sendable {
    struct Read: Decodable, Sendable {
        /// Login only: `signed_in`, `signed_out`, `unconfirmed` or `unknown`.
        var state: String? = nil
        var loading: Bool? = nil
        let lastGoodAt: String?
        let stale: Bool
        let reason: String?
    }
    let selectable: Bool
    let reason: String?
    let login: Read
    let models: Read
}
enum ModelListNote: Equatable {
    case loading, unavailable

    static func of(loaded: Bool, failed: Bool, selected: TicketBackend?) -> Self? {
        guard selected == nil, !failed else { return nil }
        return loaded ? .unavailable : .loading
    }
}

struct ModelChoice: Equatable, Sendable {
    /// The row of the picker (`PickerRow`): a program, or one account of it.
    var backend = ""
    var model = ""
    var effort = ""
    private var filled = false
    private var savedBackend = "", savedModel = "", savedEffort = ""
    /// Lists can name one model by different IDs.
    private var savedRow = ""

    init(backend: String = "", model: String = "", effort: String = "") {
        self.backend = backend; self.model = model; self.effort = effort
    }

    /// Later lists leave the picks alone, but fill in a default model that no earlier list had.
    mutating func fill(from start: ModelChoice, in cards: [TicketBackend]) {
        savedBackend = start.backend; savedModel = start.model; savedEffort = start.effort
        guard let card = cards.first(where: { $0.id == start.backend }) else {
            if backend.isEmpty { backend = start.backend; model = start.model; effort = start.effort }
            return
        }
        let offered = card.choice(start.model.isEmpty ? card.defaultModelId : start.model)?.id ?? start.model
        if backend == start.backend, !start.model.isEmpty, !savedRow.isEmpty, model == savedRow { model = offered }
        savedRow = offered
        let first = !filled && (backend.isEmpty || backend == start.backend)
        guard first || (filled && model.isEmpty && backend == start.backend && !offered.isEmpty) else { return }
        backend = start.backend
        model = offered
        if first || effort.isEmpty { effort = start.effort }
        filled = true
        dropMissingEffort(in: cards)
    }

    /// An agent that cannot be picked lists only its saved model.
    func rows(in card: TicketBackend?) -> [TicketBackend.Model] {
        guard let card else { return [] }
        let listed = card.selectable ? card.choices : []
        guard card.id == savedBackend, !savedModel.isEmpty else { return listed }
        if let offered = card.choice(savedModel) { return card.selectable ? listed : [offered] }
        return listed + [.init(modelId: savedModel, displayName: ModelName.display(savedModel, in: card),
                               enabled: true, reasoningEffortOptions: nil)]
    }
    func picked(in card: TicketBackend?) -> TicketBackend.Model? {
        rows(in: card).first { $0.id == model } ?? (card?.selectable == true ? card?.choice(model) : nil)
    }

    /// The list knows no levels of an unlisted model, so its saved level stays.
    func efforts(in card: TicketBackend?) -> [String] {
        guard let card else { return [] }
        guard card.selectable else { return card.id == savedBackend && !savedEffort.isEmpty ? [savedEffort] : [] }
        let offered = card.efforts(for: model)
        let unlisted = card.id == savedBackend && model == savedModel && card.choice(model) == nil
        return unlisted && !savedEffort.isEmpty && !offered.contains(savedEffort) ? offered + [savedEffort] : offered
    }

    mutating func dropMissingEffort(in cards: [TicketBackend]) {
        guard let card = cards.first(where: { $0.id == backend }), !efforts(in: card).contains(effort) else { return }
        effort = ""
    }

    /// Whether the sheet's button can write these picks.
    func usable(in card: TicketBackend?) -> Bool { card?.selectable == true && picked(in: card) != nil }

    mutating func selectBackend(_ key: String, in cards: [TicketBackend], keepingModel: Bool = false) {
        guard key != backend else { return }
        filled = true
        let card = cards.first { $0.id == key }
        let sameProgram = PickerRow.program(key) == PickerRow.program(backend)
        backend = key
        // Another account of the same program keeps the model and the reasoning.
        if sameProgram, let kept = card?.choice(model) { model = kept.id; return }
        // A second account can omit the open chat's model from its list.
        if sameProgram, keepingModel, !model.isEmpty {
            let start = ModelChoice(backend: key, model: model, effort: effort)
            self = start
            fill(from: start, in: cards)
            return
        }
        // Back on an agent that cannot be picked, the saved model is still the choice.
        if card?.selectable == false, key == savedBackend {
            model = savedRow; effort = savedEffort
        } else {
            model = card?.choice(card?.defaultModelId)?.id ?? ""
            effort = card?.defaultReasoningEffort ?? ""
        }
    }
}

struct TicketBackend: Decodable, Identifiable, Sendable {
    struct Model: Decodable, Identifiable, Sendable {
        let modelId: String
        let displayName: String?
        var resolvedModelId: String? = nil
        let enabled: Bool
        let reasoningEffortOptions: [String]?
        /// The server's readable name for the model this one resolves to. Older servers omit it.
        var resolvedDisplayName: String? = nil
        var id: String { modelId }
        var name: String { ModelName.format(id, label: resolvedDisplayName ?? displayName) }
    }
    let backendKey: String
    struct Identity: Decodable, Sendable {
        let status: String
        var accountLabel: String? = nil
    }
    let identity: Identity?
    let installed: Bool
    let availableModels: [Model]
    let reasoningEffortOptions: [String]
    let defaultModelId: String?
    let defaultReasoningEffort: String?
    /// The backend reports allowance usage. Older servers omit it.
    var reportsAllowanceUsage: Bool? = nil
    var readiness: BackendReadiness? = nil
    /// Says what a finished model read lacks.
    var modelRead: String? = nil
    /// The accounts of the program on this machine. Older homes omit it.
    var accounts: [Account]? = nil
    /// Set only on a card that stands for one of several accounts.
    var account: Account? = nil
    var id: String { PickerRow.id(backendKey, account: account?.accountId) }
    /// A home without `readiness` lists only agents that can be picked.
    var selectable: Bool { readiness?.selectable ?? true }
    var offersReasoning: Bool {
        !reasoningEffortOptions.isEmpty || availableModels.contains { !($0.reasoningEffortOptions ?? []).isEmpty }
    }
    var choices: [Model] { availableModels.filter(\.enabled) }

    func choice(_ value: String?) -> Model? {
        guard let value else { return nil }
        return choices.first { $0.id == value } ?? choices.first { $0.resolvedModelId == value }
    }

    func efforts(for model: String) -> [String] { choice(model)?.reasoningEffortOptions ?? reasoningEffortOptions }

    func keeps(_ saved: String?, picked: String) -> Bool { choice(saved ?? defaultModelId)?.id == picked }

    func label(in drivers: DriverCatalog?) -> String {
        if drivers?.driver(backendKey)?.machineNamed == true, let name = availableModels.first?.name { return name }
        return DriverCatalog.label(backendKey, in: drivers)
    }
}

/// The drivers this server runs, from `GET /api/drivers`. An older server has no such
/// route; then the catalog is nil and every reader falls back.
struct DriverCatalog: Decodable, Sendable, Equatable {
    let drivers: [DriverPresentation]
    var defaultBackendInstanceId: String? = nil

    func driver(_ key: String) -> DriverPresentation? { drivers.first { $0.driverKind == key } }
    static func label(_ key: String, in catalog: DriverCatalog?) -> String {
        catalog?.driver(key)?.label ?? key.capitalized
    }
    static func composerBackend(_ chosen: String?, in catalog: DriverCatalog?) -> String? {
        chosen ?? catalog?.defaultBackendInstanceId
    }
}
struct DriverPresentation: Decodable, Sendable, Equatable {
    struct Icon: Decodable, Sendable, Equatable {
        let url: String
        let mediaType: String
        let monochrome: Bool
    }
    var machineNamed: Bool? = nil
    var workerOnly: Bool? = nil
    let driverKind: String
    let label: String
    /// Optional, so one driver without an icon does not cost the whole list.
    var icon: Icon? = nil
    var accentColor: String? = nil
    var checksForUpdates: Bool? = nil
    var switchesChatAccount: Bool? = nil
    var signsOut: Bool? = nil
    /// Nothing proves that its sign-out ends the login at the provider. Older homes omit it.
    var providerCanListLogin: Bool? = nil
    /// A sentence to show before a sign-out. Older homes omit it.
    var signOutWarning: String? = nil
    /// Whether Regular Staff can keep several logins of this program apart. Older homes omit it.
    var severalAccounts: Bool? = nil
    /// Whether the home offers "Add account" for this program. Older homes omit it.
    var offersAddAccount: Bool? = nil

    func showsAddAccount(testSwitch: Bool = AddAccountSwitch.isOn) -> Bool {
        severalAccounts == true && (offersAddAccount == true || testSwitch)
    }
}
enum DriverResources {
    static let catalog = ResourceRegistration<DriverCatalog>(key: "/api/drivers", versioned: false)
}

/// The app cannot draw SVG, so an SVG-only driver shows its initials.
enum DriverMark: Equatable, Sendable {
    case bundled(String)
    case remote(URL, template: Bool)
    case initials(String)

    static func resolve(key: String, catalog: DriverCatalog?, bundled: (String) -> Bool, server: URL) -> DriverMark {
        let asset = "conversation-" + key
        if bundled(asset) { return .bundled(asset) }
        if let icon = catalog?.driver(key)?.icon, icon.mediaType == "image/png",
           icon.url.hasPrefix("/"), !icon.url.hasPrefix("//"),
           let url = URL(string: icon.url, relativeTo: server)?.absoluteURL {
            return .remote(url, template: icon.monochrome)
        }
        return .initials(initials(key))
    }
    /// The web's rule: "antigravity" gives "A"; "open-code" gives "OC".
    static func initials(_ key: String) -> String {
        key.split(whereSeparator: { $0 == "-" || $0 == "_" }).prefix(2).compactMap(\.first).map { String($0).uppercased() }.joined()
    }
}


struct TicketIntegrityIssue: Codable, Sendable { let reason: String }
// A broken Ticket has only diagnostic fields, never valid lifecycle controls.
struct TicketRead: Decodable, Sendable {
    let detail: TicketDetail
    enum CodingKeys: String, CodingKey { case integrityError }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let issue = try c.decodeIfPresent(TicketIntegrityIssue.self, forKey: .integrityError) {
            throw APIError(status: 0, message: "Broken task: " + issue.reason)
        }
        detail = try TicketDetail(from: decoder)
    }
}
