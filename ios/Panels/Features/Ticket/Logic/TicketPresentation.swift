import Foundation

struct TicketPresentation {
    let ticket: TicketDetail
    let manifest: TicketWorkerType
    /// The live navigation view's Ticket, which carries the server's group. The Ticket read does not.
    var live: NavigationTicket? = nil
    private var group: String? { live?.group ?? ticket.group }
    private var agentState: String? { live?.agentState ?? ticket.agentState }

    var currentStage: TicketWorkerType.Stage? { manifest.stages.first { $0.id == ticket.stage } }
    var terminal: Bool { currentStage?.isTerminal == true }
    var working: Bool { ticket.conversationSignal?.working == true }
    var currentField: String? { currentStage?.gatingField }
    var heading: String {
        if terminal { return "Done" }
        let label = manifest.fields.first { $0.id == currentField }?.label ?? currentStage?.label ?? ticket.stage
        // The server's group decides the heading, as on the web Ticket page.
        let prefix: String
        switch group {
        case "awaiting_approval": prefix = "Needs User review at"
        case "status_awaiting_approval": prefix = "Needs Manager review at"
        case "awaiting_answer": prefix = "Needs User answer at"
        case "backlog": prefix = "Backlogged at"
        case "blocked": prefix = "Blocked on"
        case "errored": prefix = "Error working on"
        case "assigned": prefix = "Paired on"
        default:
            if ticket.stage == "needs_brief" { prefix = "Waiting for" }
            else if agentState == "setting_up" { prefix = "Setting up" }
            else if agentState == "working" { prefix = "Currently working on" }
            else if group == "agent" || currentField == "consequences" { prefix = "At" }
            else { prefix = "Waiting at" }
        }
        return prefix == "Setting up" ? prefix : "\(prefix) \(label)"
    }
    func isComplete(_ field: String) -> Bool {
        guard let current = manifest.stages.firstIndex(where: { $0.id == ticket.stage }),
              let gate = manifest.stages.firstIndex(where: { $0.gatingField == field }) else { return false }
        return current > gate
    }
    var completedCount: Int { manifest.fields.filter { isComplete($0.id) }.count }
    var finalApproval: Bool { ReviewWorkerManifest(workflow: manifest).isFinalApproval(at: ticket.stage) }
    var ceilingOptions: [TicketWorkerType.Stage] {
        let start = manifest.stages.firstIndex { $0.id == ticket.stage } ?? 0
        return Array(manifest.stages.dropFirst(start)).filter { manifest.ceilingRange?.contains($0.id) == true }
    }
    var ceilingLabel: String {
        manifest.stages.first { $0.id == ticket.ceiling }?.label ?? ticket.ceiling
    }
    func holderLabel(_ holder: Principal) -> String { ticket.holderLabel(holder) }
    var holders: [Principal] { ticket.holders }
}

extension TicketDetail {
    func holderLabel(_ holder: Principal) -> String {
        switch holder.kind {
        case "owner": return "User"
        case "chief": return "The Boss"
        case "manager": return holder.id == managerId ? (managerTitle ?? "Manager") : "Manager · \(holder.id)"
        default: return "Worker · \(holder.id)"
        }
    }
    var holders: [Principal] {
        [Principal(kind: "owner", id: "owner"), manager]
    }
}

extension TicketRecapDelivery {
    var note: String? {
        switch fate {
        case "refused":
            let reasons = [
                "no_such_conversation": "there is no such conversation to send to",
                "model_resolution_failed": "the selected model could not be resolved",
                "backend_did_not_start": "the backend would not start",
                "session_did_not_load": "the backend's session would not load",
                "write_to_backend_failed": "the write to the backend did not succeed",
                "no_running_turn_to_steer_into": "there was no running turn to steer into",
                "backend_cannot_steer": "this backend cannot take text into a running turn",
                "running_turn_changed_before_steer": "the running turn changed before delivery",
                "running_turn_cannot_accept_steer": "the running turn cannot accept steering",
                "message_cannot_be_steered": "this message content cannot be steered",
                "backend_rejected_steer": "the backend rejected steering for this turn",
                "command_cannot_join_running_turn": "a command cannot join a turn that is already running"
            ]
            return "Not delivered · \(reasons[refusalReason ?? ""] ?? "the delivery was impossible")"
        default: return nil  // The recap request reached the server. Nothing more is worth saying.
        }
    }
}

struct WorkerErrorPresentation {
    let line: String
    let explanation: String
    let uncertain: Bool

    init(reason: String, feedback: [TicketDetail.DecisionFeedback], machine: String) {
        let subject = Self.subject(feedback)
        uncertain = reason == "delivery uncertain" || feedback.contains { $0.status == "uncertain" }
        if uncertain {
            line = "\(subject ?? "The latest message") may not have reached the Worker."
            explanation = "\(machine) lost contact while it was sent."
            return
        }

        let cause: String
        if reason.hasPrefix("could not start (") {
            line = "The Worker could not start."
            cause = reason == "could not start (model_resolution_failed)"
                ? "\(machine) could not find the Worker's model." : "\(machine) did not start the Worker."
        } else {
            line = "The Worker stopped with an error."
            if let match = reason.firstMatch(of: /^the step was cut off (\d+) times in a row/) {
                cause = "Its work was cut off \(match.1) times in a row, so Regular Staff stopped trying."
            } else if reason.hasPrefix("the resume opener was refused") {
                cause = "It was interrupted, and it could not pick up its work again."
            } else {
                let why = ConversationItemPresentation.turnFailure(reason, focus: true).reason
                cause = why == "An error" ? "The turn stopped because of an error." : why + "."
            }
        }
        explanation = cause + (subject.map { " \($0) did not reach it." } ?? "")
    }

    private static func subject(_ feedback: [TicketDetail.DecisionFeedback]) -> String? {
        guard let first = feedback.first else { return nil }
        guard feedback.count == 1 else { return "\(feedback.count) decisions" }
        guard let decision = first.decision, let field = first.fieldLabel else { return "The latest decision" }
        let who = switch first.decidedBy?.kind {
        case "chief": "The Boss"
        case "owner": "User"
        default: first.decidedByLabel ?? "A staff member"
        }
        return "\(who)'s \(decision == "approve" ? "approval" : "send-back") of \(field)"
    }
}
