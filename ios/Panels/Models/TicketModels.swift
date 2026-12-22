import Foundation
import Observation

struct TicketDetail: Codable, Identifiable, Sendable {
    var locale: String? = nil
    var machineId: String? = nil
    /// Nil means the Project default.
    var startingBranch: String? = nil
    let id: String
    let title: String
    let workerType: String?
    var workflow: TicketWorkerType? = nil
    let employeeBackend: String
    let employeeLaunchModel: String?
    let employeeLaunchReasoningEffort: String?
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
    let isBacklogged: Bool
    let blocked: Bool
    let blockerSummary: BlockerSummary?
    /// Nil only from a home that is older than review plans.
    var stageReviewers: [String: Principal?]? = nil
    /// Why the Reviewer cannot change on this home.
    var reviewerOff: String? { HomeNeed.reviewerChoice(reviewPlanSent: stageReviewers != nil).reason(homeLevel: nil) }
    let ceiling: String
    let ceilingHolder: Principal
    let manager: Principal
    let deadline: String?
    let projectId: String?
    let project: String?
    let managerId: String?
    let managerTitle: String?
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
    let pendingProposal: TicketProposal?
    var reviewNote = TicketReviewNote.unsupported
    let agentState: String?
    let conversationSignal: ConversationSignal?
    let assigned: Bool?
    let awaitingApproval: Bool?
    /// Where the server placed the Ticket.
    let group: String?
}
/// What the User asked the Reviewer of the waiting proposal to check.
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
/// `TicketDetail` reads and writes the note with these, because a missing field is not the same as null.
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
struct TicketBlocker: Codable, Sendable { let ticketId: String; let title: String; let stage: String; let href: String }
struct FieldSummary: Codable, Sendable { let byteCount: Int; let revision: String }
struct FieldApproval: Codable, Sendable { let method: String; let principal: Principal?; let displayLabel: String }
struct TicketProposal: Codable, Sendable, Hashable {
    /// A reviewer handoff changes only the decision number, never the text under review.
    func sameContent(as other: Self) -> Bool {
        field == other.field && createdAt == other.createdAt && proposedBy == other.proposedBy && body == other.body
    }

    let field: String; let body: String; let proposedBy: String; let createdAt: Double; let proposalID: Int
    let usesProposalRevision: Bool
    /// Set when a command wrote this proposal.
    var commandRun: CommandRun? = nil
    /// The proposal in parts. A card that this app cannot read leaves the text to show.
    var card: ProposalCard? = nil
    struct CommandRun: Codable, Sendable, Hashable {
        let runRecord: String
        let checkoutChanged: Bool
        func recordPath(ticketID: String) -> String { "/files/tickets/\(ticketID)/artifacts/\(runRecord)/run.json" }
    }

    private enum CodingKeys: String, CodingKey {
        case field, body, proposedBy, createdAt, revision, commandRun, card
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
    }
}
struct TicketFieldBody: Codable, Sendable {
    let ticketId: String; let field: String; let value: String; let revision: String
    /// A result in parts. A card that this app cannot read leaves the text to show.
    let card: ProposalCard?
    /// What an edit of a result in parts changes.
    let editableText: String?

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        ticketId = try values.decode(String.self, forKey: .ticketId)
        field = try values.decode(String.self, forKey: .field)
        value = try values.decode(String.self, forKey: .value)
        revision = try values.decode(String.self, forKey: .revision)
        card = try? values.decodeIfPresent(ProposalCard.self, forKey: .card)
        editableText = try values.decodeIfPresent(String.self, forKey: .editableText)
    }
}

/// Each machine's model list is one shared resource, whose key names the machine.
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

    func pickerChoices() -> [TicketBackend] {
        backends.filter { card in
            card.installed
                && card.identity?.status != "unauthenticated"
                && card.availableModels.contains(where: \.enabled)
        }
    }
}
/// What a model sheet says in place of its choices. After a failed read the error stands alone.
enum ModelListNote: Equatable {
    case loading, unavailable

    static func of(loaded: Bool, failed: Bool, selected: TicketBackend?) -> Self? {
        guard selected == nil, !failed else { return nil }
        return loaded ? .unavailable : .loading
    }
}

/// The picks in an open model sheet. They stay in the sheet until its own button writes them.
struct ModelChoice: Equatable, Sendable {
    var backend = ""
    var model = ""
    var effort = ""
    private var filled = false
    /// What the sheet started from: a list decides only what else the picker shows.
    private var savedBackend = "", savedModel = "", savedEffort = ""
    /// The row that stands for the saved model. Lists can name one model by different IDs.
    private var savedRow = ""

    init(backend: String = "", model: String = "", effort: String = "") {
        self.backend = backend; self.model = model; self.effort = effort
    }

    /// Fills in the setup that the sheet starts from, as soon as the list has its card. Later
    /// lists leave the picks alone, but fill in a default model that no earlier list had.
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

    /// The list's models, and the saved model as one more row if the list does not offer it.
    func rows(in card: TicketBackend?) -> [TicketBackend.Model] {
        guard let card else { return [] }
        guard card.id == savedBackend, !savedModel.isEmpty, card.choice(savedModel) == nil else { return card.choices }
        return card.choices + [.init(modelId: savedModel, displayName: ModelName.display(savedModel, in: card),
                                     enabled: true, reasoningEffortOptions: nil)]
    }
    /// The picked row. Nil keeps the sheet's button off.
    func picked(in card: TicketBackend?) -> TicketBackend.Model? { rows(in: card).first { $0.id == model } ?? card?.choice(model) }

    /// The levels to pick from. The list knows no levels of an unlisted model, so its saved level stays.
    func efforts(in card: TicketBackend?) -> [String] {
        guard let card else { return [] }
        let offered = card.efforts(for: model)
        let unlisted = card.id == savedBackend && model == savedModel && card.choice(model) == nil
        return unlisted && !savedEffort.isEmpty && !offered.contains(savedEffort) ? offered + [savedEffort] : offered
    }

    /// A level that the sheet does not offer is not sent. Without a card, nothing is known.
    mutating func dropMissingEffort(in cards: [TicketBackend]) {
        guard let card = cards.first(where: { $0.id == backend }), !efforts(in: card).contains(effort) else { return }
        effort = ""
    }

    mutating func selectBackend(_ key: String, in cards: [TicketBackend]) {
        guard key != backend else { return }
        filled = true
        let card = cards.first { $0.id == key }
        backend = key
        model = card?.choice(card?.defaultModelId)?.id ?? ""
        effort = card?.defaultReasoningEffort ?? ""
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
    struct Identity: Decodable, Sendable { let status: String }
    let identity: Identity?
    let installed: Bool
    let availableModels: [Model]
    let reasoningEffortOptions: [String]
    let defaultModelId: String?
    let defaultReasoningEffort: String?
    /// The backend reports allowance usage. Older servers omit it.
    var reportsAllowanceUsage: Bool? = nil
    var id: String { backendKey }
    /// The card or any of its models offers a reasoning effort.
    var offersReasoning: Bool {
        !reasoningEffortOptions.isEmpty || availableModels.contains { !($0.reasoningEffortOptions ?? []).isEmpty }
    }
    var choices: [Model] { availableModels.filter(\.enabled) }

    func choice(_ value: String?) -> Model? {
        guard let value else { return nil }
        return choices.first { $0.id == value } ?? choices.first { $0.resolvedModelId == value }
    }

    func efforts(for model: String) -> [String] { choice(model)?.reasoningEffortOptions ?? reasoningEffortOptions }

    /// The picked row is what already runs. With no saved model, that is the backend's default,
    /// and it stays unnamed.
    func keeps(_ saved: String?, picked: String) -> Bool { choice(saved ?? defaultModelId)?.id == picked }

    func label(in drivers: DriverCatalog?) -> String {
        if drivers?.driver(id)?.machineNamed == true, let name = availableModels.first?.name { return name }
        return DriverCatalog.label(id, in: drivers)
    }
}

/// The drivers this server runs, from `GET /api/drivers`. An older server has no such
/// route; then the catalog is nil and every reader falls back.
struct DriverCatalog: Decodable, Sendable, Equatable {
    let drivers: [DriverPresentation]
    /// The backend a conversation starts on when nothing chooses one.
    var defaultBackendInstanceId: String? = nil

    func driver(_ key: String) -> DriverPresentation? { drivers.first { $0.driverKind == key } }
    /// The driver's label, else the key capitalised.
    static func label(_ key: String, in catalog: DriverCatalog?) -> String {
        catalog?.driver(key)?.label ?? key.capitalized
    }
    /// The composer's backend: the one chosen, else the server's default, else none.
    static func composerBackend(_ chosen: String?, in catalog: DriverCatalog?) -> String? {
        chosen ?? catalog?.defaultBackendInstanceId
    }
}
struct DriverPresentation: Decodable, Sendable, Equatable {
    struct Icon: Decodable, Sendable, Equatable {
        /// A same-origin path carrying a content version.
        let url: String
        let mediaType: String
        /// A single-colour glyph the app may tint.
        let monochrome: Bool
    }
    var machineNamed: Bool? = nil
    let driverKind: String
    let label: String
    /// Optional, so one driver without an icon does not cost the whole list.
    var icon: Icon? = nil
    /// "#d97757": the driver's colour for usage bars. Optional for older servers.
    var accentColor: String? = nil
    var checksForUpdates: Bool? = nil
    var signsOut: Bool? = nil
}
enum DriverResources {
    static let catalog = ResourceRegistration<DriverCatalog>(key: "/api/drivers", versioned: false)
}

/// How a backend is drawn. The bundled marks come first, so the built-in drivers look the
/// same with or without the server's list. Another driver shows its PNG icon, tinted when
/// monochrome; the app cannot draw SVG, so an SVG-only driver shows its initials.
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
            throw APIError(status: 0, message: "Broken Ticket: " + issue.reason)
        }
        detail = try TicketDetail(from: decoder)
    }
}
