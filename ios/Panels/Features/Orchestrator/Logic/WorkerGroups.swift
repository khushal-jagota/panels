import Foundation

protocol GroupedWorker: Identifiable where ID == String {
    var integrityError: TicketIntegrityIssue? { get }
    var locale: String? { get }
    var machineId: String? { get }
    var machineName: String? { get }
    var title: String { get }
    var recapPreview: String { get }
    var stage: String { get }
    var group: String? { get }
    var awaitingApproval: Bool { get }
    var awaitingAgentApproval: Bool { get }
    var awaitingAnswer: Bool { get }
    var assigned: Bool { get }
    var agentState: String { get }
    var stageDisplay: ViewTicketValue.StageDisplay? { get }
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
        case .yours: "With you"
        case .errored: "Stuck"
        case .agent: "With staff"
        case .agentApproval: "Needs Manager review"
        case .empty: "Empty"
        case .blocked: "Blocked"
        case .backlogged: "For later"
        case .done: "Done"
        }
    }
    var mark: TicketRowMark? {
        switch self {
        case .approval: .review
        case .answer: .answer
        case .yours: .paired
        case .errored: .errored
        case .agentApproval: .agentReview
        case .agent: .working
        case .empty: nil
        case .blocked: .blocked
        case .backlogged: .backlogged
        case .done: .done
        }
    }

    // The original titles remain part of the automation identifiers.
    var identifierTitle: String {
        switch self {
        case .approval: "Needs Your Approval"
        case .answer: "Needs Your Answer"
        case .agent: "Agent owned"
        case .yours: "Paired"
        case .errored: "Errored"
        case .backlogged: "Backlogged"
        case .agentApproval: "Awaiting an Agent’s Approval"
        default: title
        }
    }
    var initiallyExpanded: Bool { self == .approval || self == .answer || self == .yours }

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

/// This mark order must match web/src/lib/railMark.ts, where a hidden spinner takes priority over
/// agent approval.
enum TicketRowMark: String {
    case message = "Unread message"
    case review = "Needs your approval"
    case answer = "Needs your answer"
    case permission = "Needs your permission"
    case paired = "With you"
    case errored = "Stuck"
    case agentReview = "Awaiting an agent's approval"
    case working = "Working"
    case runningCommand = "Running command"
    case settingUp = "Setting up"
    case blocked = "Blocked"
    case backlogged = "For later"
    case done = "Done"

    static let runningCommandState = "running_command"

    var spokenLabel: String {
        switch self {
        case .review: WorkerGroup.approval.title
        case .answer: WorkerGroup.answer.title
        case .permission: UserAttentionLabel.permission
        case .agentReview: WorkerGroup.agentApproval.title
        default: rawValue
        }
    }

    static func visible(for ticket: some GroupedWorker, health: ExecutorHealth?, decided: Bool = false, stageDisplay: ViewTicketValue.StageDisplay? = nil) -> Self? {
        if ticket.conversationSignal?.messageForOwner == true { return .message }
        if ticket.awaitingApproval && !decided { return WorkerGroup.approval.mark }
        let group = WorkerGroup.classify(ticket)
        switch group {
        case .answer:
            return (stageDisplay ?? ticket.stageDisplay)?.label == UserAttentionLabel.permissionFromServer ? .permission : group.mark
        case .yours, .errored, .blocked: return group.mark
        default: break
        }
        let done = group == .done
        let working = !done && ticket.conversationSignal?.working == true
        if ticket.awaitingAgentApproval && !working { return WorkerGroup.agentApproval.mark }
        guard !done, !TicketMachine.activityUnknown(ticket.locale, health: health) else { return nil }
        if working { return WorkerGroup.agent.mark }
        switch ticket.agentState {
        case runningCommandState: return .runningCommand
        case "setting_up": return .settingUp
        default: return nil
        }
    }
}
