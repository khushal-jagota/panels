import Foundation

struct Principal: Codable, Hashable, Sendable { let kind: String; let id: String }
/// An agent Reviewer. Its ID is `backend/model/reasoning` or `backend@account/model/reasoning`, and a model name can hold a slash.
extension Principal {
    /// `backend` is the row of a model picker, so it can name an account.
    static func agent(backend: String, model: String, effort: String) -> Principal {
        Principal(kind: "agent", id: "\(backend)/\(model)/\(effort)")
    }
    var agentRun: ModelChoice? {
        guard kind == "agent", let first = id.firstIndex(of: "/"), let last = id.lastIndex(of: "/"), first < last else { return nil }
        // The program can have an account after it: PROGRAM@ACCOUNT.
        return ModelChoice(backend: String(id[..<first].prefix { $0 != "@" }), model: String(id[id.index(after: first)..<last]),
                           effort: String(id[id.index(after: last)...]))
    }
    /// The account that the ID names.
    var agentAccount: String? {
        kind == "agent" ? id.firstIndex(of: "/").flatMap { PickerRow.account(String(id[..<$0])) } : nil
    }
    /// The port of `agentReviewerName` in server/shared/agentReviewer.ts.
    var agentName: String? {
        guard kind == "agent" else { return nil }
        guard let run = agentRun else { return "Agent" }
        var words = ModelName.format(run.model.isEmpty ? run.backend : run.model).split(separator: " ").map(String.init)
        if words.count > 1, words[0].lowercased() == run.backend { words.removeFirst() }
        else if words.first == "Gpt" { words[0] = "GPT" }
        return words.joined(separator: " ")
    }
}
enum UserAttentionLabel {
    static let review = "Needs your review"
    static let answer = "Needs your answer"
    static let permission = "Needs your permission"
    /// The server still sends this label, because released apps match it.
    static let permissionFromServer = "Needs User permission"
    static let input = "Needs your input"
    static let key = "Needs a key"
}

enum ConversationActivity: String, Codable, Sendable {
    case starting, working, waitingForYou = "waiting_for_you", background, idle, failed
    var holdsWork: Bool { self != .idle && self != .failed }
    var busyWords: String {
        switch self {
        case .starting: "Starting"
        case .waitingForYou: UserAttentionLabel.input
        default: "Working"
        }
    }
}
/// A conversation's mark: what its agent is doing, and whether a message waits for the owner.
struct ConversationSignal: Codable, Equatable, Sendable {
    let activity: ConversationActivity
    let messageForOwner: Bool
    var working: Bool { activity.holdsWork }
    var spokenState: String { messageForOwner ? "Unread message" : working ? activity.busyWords : "" }
    init(activity: ConversationActivity, messageForOwner: Bool) {
        self.activity = activity
        self.messageForOwner = messageForOwner
    }
    private enum CodingKeys: String, CodingKey { case working, messageForOwner, activity }
    private enum RowKeys: String, CodingKey { case conversationSignal, conversationActivity }
    /// The wire's signal carries only `working`; a saved signal also carries its activity.
    /// Without an activity, as from an older server, `working` reads as working or idle.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        messageForOwner = try c.decode(Bool.self, forKey: .messageForOwner)
        if let saved = try? c.decodeIfPresent(ConversationActivity.self, forKey: .activity) { activity = saved }
        else { activity = try c.decode(Bool.self, forKey: .working) ? .working : .idle }
    }
    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(working, forKey: .working)
        try c.encode(messageForOwner, forKey: .messageForOwner)
        try c.encode(activity, forKey: .activity)
    }
    /// A row's `conversation_signal`, read with the `conversation_activity` the server sends
    /// beside it. An older server sends no activity, or this build cannot name it: the signal
    /// alone then decides.
    static func row(from decoder: Decoder) throws -> ConversationSignal? {
        let c = try decoder.container(keyedBy: RowKeys.self)
        guard let signal = try c.decodeIfPresent(ConversationSignal.self, forKey: .conversationSignal) else { return nil }
        guard let activity = try? c.decodeIfPresent(ConversationActivity.self, forKey: .conversationActivity) else { return signal }
        return ConversationSignal(activity: activity, messageForOwner: signal.messageForOwner)
    }
}
struct PageFacts: Codable, Sendable {
    let matchCount: Int
    let returnCount: Int
    let limit: Int
    let offset: Int
    let complete: Bool
    let nextOffset: Int?
}
struct TicketsResponse: Codable, Sendable { let tickets: [TicketSummary]; let page: PageFacts }
struct ManagersResponse: Codable, Sendable { let managers: [ManagerSummary]; let page: PageFacts }
struct TicketSummary: Codable, Identifiable, Sendable {
    var integrityError: TicketIntegrityIssue? = nil
    var locale: String? = nil
    var machineId: String? = nil
    var machineName: String? = nil
    let id: String
    let title: String
    let workerType: String?
    var stage: String
    let ticketStatus: String
    var group: String?
    let isBacklogged: Bool
    let blocked: Bool?
    let recapPreview: String
    let activityAt: Double?
    let projectId: String?
    let project: String?
    let manager: Principal?
    let managerId: String?
    let managerTitle: String?
    let awaitingReply: Bool
    let awaitingAnswer: Bool
    var awaitingApproval: Bool
    var awaitingAgentApproval: Bool
    let assigned: Bool
    var agentState: String
    var stageDisplay: ViewTicketValue.StageDisplay? = nil
    var conversationSignal: ConversationSignal?
    enum CodingKeys: String, CodingKey { case integrityError, locale, machineId, machineName, id, title, workerType, stage, ticketStatus, group, isBacklogged, blocked, recapPreview, activityAt, projectId, project, manager, managerId, managerTitle, awaitingReply, awaitingAnswer, awaitingApproval, awaitingAgentApproval, assigned, agentState, stageDisplay, conversationSignal }
}
protocol LiveMarkedWorker {
    var stage: String { get set }
    var awaitingApproval: Bool { get set }
    var awaitingAgentApproval: Bool { get set }
    var id: String { get }
    var group: String? { get set }
    var agentState: String { get set }
    var conversationSignal: ConversationSignal? { get set }
}
extension TicketSummary: LiveMarkedWorker {}
struct ManagerSummary: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let projectId: String?
    let project: String?
    let settled: Bool?
    let createdAt: Double
    let updatedAt: Double
    let awaitingReply: Bool
    let awaitingAnswer: Bool
    let awaitingApproval: Bool
    let awaitingAgentApproval: Bool
    let conversationSignal: ConversationSignal?
}

// These executor health rules mirror the web's ticketMachines and must change together with it.
struct ExecutorHealth: Codable, Sendable {
    struct Identity: Codable, Sendable {
        let executorIncarnation: String
        let connectionGeneration: Int
    }
    let mode: String
    let identity: Identity?
    let connectionState: String
    let lastContactAtMs: Double?
    var presence: String? = nil
    var sinceMs: Double? = nil
    var refusal: Refusal? = nil
    var update: Update? = nil
    var cleanupUncertainties: [Cleanup]? = nil
    var legacyCleanupNotice: String? = nil
    struct Refusal: Codable, Sendable {
        struct Version: Codable, Sendable {
            let applicationRevision: String
            let protocolVersion: Int
            let spoolFormatVersion: Int
            var text: String { "\(applicationRevision.prefix(12)), protocol \(protocolVersion), outbox \(spoolFormatVersion)" }
        }
        let reason: String
        let peerIdentity: Version?
        let serverIdentity: Version
        let refusedAtMs: Double
    }
    struct Update: Codable, Sendable { let targetRevision: String; let phase: String; let detail: String? }
    struct Cleanup: Codable, Sendable { let ticketId: String; let reason: String }
    var activityKnown: Bool {
        if let presence { return mode == "remote" && presence == "present" }
        return mode == "remote" && connectionState == "ready" && (identity?.connectionGeneration ?? 0) > 0
    }
    var contactSentence: String {
        guard let lastContactAtMs else { return "Last contact: unknown." }
        return "Last contact: \(Date(timeIntervalSince1970: lastContactAtMs / 1000).formatted(date: .abbreviated, time: .standard)), \(TimeZone.current.identifier)."
    }
}
struct MachineCatalog: Decodable, Sendable {
    struct Machine: Decodable, Sendable {
        let machineId: String
        let name: String
        var icon: String? = nil
        /// Whether the machine is connected now. An older server does not say.
        var available: Bool? = nil
        var isHome: Bool? = nil
        var color: String? = nil
        var runningWorkers: Int? = nil
        var waitingTickets: Int? = nil
        /// Only for a machine that is away and has a copy of the connections.
        var worksAlone: WorksAlone? = nil
    }
    struct WorksAlone: Decodable, Sendable {
        let sinceMs: Double
        let untilMs: Double
    }
    let machines: [Machine]
}

enum TicketMachine {
    /// Older homes still send 'macos' for external machines, so both values must count.
    static func isExternal(_ locale: String?) -> Bool { locale == "external" || locale == "macos" }
    /// `machineName` is what the home says with a Worker; it names a machine that left the list.
    static func name(_ locale: String?, machineId: String? = nil, machineName: String? = nil, machines: [MachineCatalog.Machine] = []) -> String {
        if let machineId, let name = machines.first(where: { $0.machineId == machineId })?.name ?? machineName { return name }
        switch locale { case "external", "macos": return "Remote machine"; case "vps": return "Home"; default: return "Machine" }
    }
    static func symbol(machineId: String?, machines: [MachineCatalog.Machine] = []) -> String {
        symbol(icon: machines.first(where: { $0.machineId == machineId })?.icon)
    }
    static func symbol(icon: String?) -> String {
        switch icon {
        case "laptop": "laptopcomputer"
        case "desktop": "desktopcomputer"
        case "cloud": "cloud"
        default: "server.rack"
        }
    }
    static func activityUnknown(_ locale: String?, health: ExecutorHealth?) -> Bool {
        switch locale {
        case "vps": false
        case "external", "macos": health?.activityKnown != true
        default: true
        }
    }
    static func conversationActivityUnknown(_ locale: String?, owner: ConversationOwner, health: @autoclosure () -> ExecutorHealth?) -> Bool {
        guard case .ticket = owner else { return false }
        return activityUnknown(locale, health: health())
    }
    enum DockActivity: Equatable { case known, unknown, notReadYet }
    /// "Unknown" is only for a failed read, a machine out of contact, or a status still missing
    /// when the wait has ended. A status or machine not yet read leaves the line blank, also
    /// while the connection is lost. `statusKnown` stays true through a drop, so the last words
    /// stay.
    static func dockActivity(owner: ConversationOwner, statusKnown: Bool, readFailed: Bool, connectionLost: Bool,
                             locale: String?, health: ExecutorHealth?, waitEnded: Bool) -> DockActivity {
        // During a loss the error belongs to an action, such as Stop.
        if readFailed && !connectionLost { return .unknown }
        var waiting = !statusKnown
        if case .ticket = owner {
            if locale == nil || (isExternal(locale) && health == nil) { waiting = true }
            else if activityUnknown(locale, health: health) { return .unknown }
        }
        if waiting { return waitEnded && !connectionLost ? .unknown : .notReadYet }
        return .known
    }
    static func unknownActivityText(_ locale: String?, machineId: String? = nil, machineName: String? = nil, machines: [MachineCatalog.Machine] = []) -> String {
        if let machineId, let name = machines.first(where: { $0.machineId == machineId })?.name ?? machineName {
            return "Current activity on \(name) is unknown."
        }
        return isExternal(locale) ? "Current activity on the remote machine is unknown." : "Current activity is unknown."
    }
    static func accessibilityLabel(_ title: String, locale: String?, machineId: String? = nil, machineName: String? = nil, machines: [MachineCatalog.Machine] = [], health: ExecutorHealth?) -> String {
        let machine = ", runs on " + name(locale, machineId: machineId, machineName: machineName, machines: machines)
        let unknown = unknownActivityText(locale, machineId: machineId, machineName: machineName, machines: machines)
        let activity = String(unknown.dropLast()).replacingOccurrences(of: "Current activity", with: "current activity")
        return title + machine + (activityUnknown(locale, health: health) ? ", " + activity : "")
    }
    static func signal(_ signal: ConversationSignal?, locale: String?, health: ExecutorHealth?, completed: Bool = false) -> ConversationSignal? {
        signal.map { signal in
            let masked = signal.working && (completed || activityUnknown(locale, health: health))
            return ConversationSignal(activity: masked ? .idle : signal.activity, messageForOwner: signal.messageForOwner)
        }
    }
}
extension TicketSummary {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let issue = try c.decodeIfPresent(TicketIntegrityIssue.self, forKey: .integrityError)
        func required<T: Decodable>(_ type: T.Type, _ key: CodingKeys, broken: T) throws -> T {
            if issue != nil { return try c.decodeIfPresent(type, forKey: key) ?? broken }
            return try c.decode(type, forKey: key)
        }
        integrityError = issue
        locale = try c.decodeIfPresent(String.self, forKey: .locale)
        machineId = try c.decodeIfPresent(String.self, forKey: .machineId)
        machineName = try c.decodeIfPresent(String.self, forKey: .machineName)
        id = try required(String.self, .id, broken: "")
        title = try required(String.self, .title, broken: "")
        workerType = try c.decodeIfPresent(String.self, forKey: .workerType)
        stage = try required(String.self, .stage, broken: "")
        ticketStatus = try required(String.self, .ticketStatus, broken: "")
        group = try c.decodeIfPresent(String.self, forKey: .group)
        isBacklogged = try required(Bool.self, .isBacklogged, broken: false)
        blocked = try c.decodeIfPresent(Bool.self, forKey: .blocked)
        recapPreview = try required(String.self, .recapPreview, broken: issue?.reason ?? "")
        activityAt = try c.decodeIfPresent(Double.self, forKey: .activityAt)
        projectId = try c.decodeIfPresent(String.self, forKey: .projectId)
        project = try c.decodeIfPresent(String.self, forKey: .project)
        manager = try c.decodeIfPresent(Principal.self, forKey: .manager)
        managerId = try c.decodeIfPresent(String.self, forKey: .managerId)
        managerTitle = try c.decodeIfPresent(String.self, forKey: .managerTitle)
        awaitingReply = try required(Bool.self, .awaitingReply, broken: false)
        awaitingAnswer = try required(Bool.self, .awaitingAnswer, broken: false)
        awaitingApproval = try required(Bool.self, .awaitingApproval, broken: false)
        awaitingAgentApproval = try required(Bool.self, .awaitingAgentApproval, broken: false)
        assigned = try required(Bool.self, .assigned, broken: false)
        agentState = try required(String.self, .agentState, broken: "errored")
        stageDisplay = try c.decodeIfPresent(ViewTicketValue.StageDisplay.self, forKey: .stageDisplay)
        conversationSignal = try ConversationSignal.row(from: decoder)
    }
}
