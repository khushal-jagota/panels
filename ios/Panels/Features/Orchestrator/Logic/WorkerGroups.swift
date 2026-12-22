import Foundation

/// The facts already supplied by the two existing worker endpoints.
protocol GroupedWorker: Identifiable where ID == String {
    var integrityError: TicketIntegrityIssue? { get }
    var locale: String? { get }
    var machineId: String? { get }
    var title: String { get }
    var recapPreview: String { get }
    var stage: String { get }
    /// Where the server placed the Ticket.
    var group: String? { get }
    var awaitingApproval: Bool { get }
    var awaitingAgentApproval: Bool { get }
    var awaitingAnswer: Bool { get }
    var assigned: Bool { get }
    var agentState: String { get }
    var activityAt: Double? { get }
    var conversationSignal: ConversationSignal? { get }
}
extension ManagerTicket: GroupedWorker {}
extension TicketSummary: GroupedWorker {}

enum WorkerGroup: String, CaseIterable, Identifiable {
    case approval = "awaiting_approval", answer = "awaiting_answer", yours = "assigned", errored
    case agentApproval = "status_awaiting_approval", agent, empty, blocked, backlogged = "backlog", done
    static let active = allCases.filter { $0 != .backlogged && $0 != .done }
    var id: String { rawValue }
    var title: String {
        switch self {
        case .approval: UserAttentionLabel.review
        case .answer: UserAttentionLabel.answer
        case .yours: "Paired"
        case .errored: "Errored"
        case .agent: "Staff owned"
        case .agentApproval: "Needs Manager review"
        case .empty: "Empty"
        case .blocked: "Blocked"
        case .backlogged: "Backlogged"
        case .done: "Done"
        }
    }
    // The original titles remain part of the automation identifiers.
    var identifierTitle: String {
        switch self {
        case .approval: "Needs Your Approval"
        case .answer: "Needs Your Answer"
        case .agent: "Agent owned"
        case .agentApproval: "Awaiting an Agent’s Approval"
        default: title
        }
    }
    // Only the groups that wait on the owner start open; the reader's choice then holds for the visit.
    var initiallyExpanded: Bool { self == .approval || self == .answer || self == .yours }

    /// The server places every Ticket in one group. This names it on the iPhone.
    static func classify(_ ticket: some GroupedWorker) -> Self {
        ticket.group.flatMap(Self.init(rawValue:)) ?? .empty
    }

    static func ordered<T: GroupedWorker>(_ rows: [T]) -> [T] {
        rows.sorted {
            if ($0.activityAt ?? 0) != ($1.activityAt ?? 0) { return ($0.activityAt ?? 0) > ($1.activityAt ?? 0) }
            let order = $0.title.localizedCaseInsensitiveCompare($1.title)
            return order == .orderedSame ? $0.id < $1.id : order == .orderedAscending
        }
    }
}

/// Matches web/src/lib/railMark.ts. A hidden spinner still takes priority over agent approval.
enum TicketRowMark: String {
    case message = "Unread message"
    case review = "Needs your approval"
    case answer = "Needs your answer"
    case paired = "Paired"
    case errored = "Errored"
    case agentReview = "Awaiting an agent's approval"
    case working = "Working"
    case runningCommand = "Running command"
    case settingUp = "Setting up"

    static let runningCommandState = "running_command"

    var spokenLabel: String {
        switch self {
        case .review: WorkerGroup.approval.title
        case .answer: WorkerGroup.answer.title
        case .agentReview: WorkerGroup.agentApproval.title
        default: rawValue
        }
    }

    /// `decided`: the owner's decision is saved on this phone, so the row asks for nothing.
    static func visible(for ticket: some GroupedWorker, health: ExecutorHealth?, decided: Bool = false) -> Self? {
        if ticket.conversationSignal?.messageForOwner == true { return .message }
        if ticket.awaitingApproval && !decided { return .review }
        switch ticket.group {
        case "awaiting_answer": return .answer
        case "assigned": return .paired
        case "errored": return .errored
        default: break
        }
        let done = WorkerGroup.classify(ticket) == .done
        let working = !done && ticket.conversationSignal?.working == true
        if ticket.awaitingAgentApproval && !working { return .agentReview }
        guard !done, !TicketMachine.activityUnknown(ticket.locale, health: health) else { return nil }
        if working { return .working }
        switch ticket.agentState {
        case runningCommandState: return .runningCommand
        case "setting_up": return .settingUp
        default: return nil
        }
    }
}
