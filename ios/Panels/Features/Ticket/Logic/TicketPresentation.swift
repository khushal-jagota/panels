import Foundation

struct TicketPresentation {
    let ticket: TicketDetail
    let manifest: TicketWorkerType
    /// The live navigation view's Ticket, which carries the server's group. The Ticket read does not.
    var live: NavigationTicket? = nil
    var currentStage: TicketWorkerType.Stage? { manifest.stages.first { $0.id == ticket.stage } }
    var currentField: String? { currentStage?.gatingField }
    var display: ViewTicketValue.StageDisplay? { live?.stage == ticket.stage ? live?.stageDisplay : nil }

    func isComplete(_ field: String) -> Bool {
        guard let current = manifest.stages.firstIndex(where: { $0.id == ticket.stage }),
              let gate = manifest.stages.firstIndex(where: { $0.gatingField == field }) else { return false }
        return current > gate
    }
    var finalApproval: Bool { ReviewWorkerManifest(workflow: manifest).isFinalApproval(at: ticket.stage) }
    var runsCommand: Bool { live?.stage == ticket.stage && live?.agentState == TicketRowMark.runningCommandState }
    var ceilingLabel: String {
        manifest.stages.first { $0.id == ticket.ceiling }?.label ?? ticket.ceiling
    }
}

enum TicketActionState {
    case unknown, open, done

    init(ticket: TicketDetail?, manifest: TicketWorkerType?, liveTerminal: Bool?) {
        if liveTerminal == true { self = .done; return }
        guard let ticket, let terminal = (ticket.workflow ?? manifest)?.stages.first(where: { $0.id == ticket.stage })?.isTerminal
            ?? liveTerminal else { self = .unknown; return }
        self = terminal ? .done : .open
    }

    var showsChanges: Bool { self != .done }
    enum Row { case change, copyLink, maintenance }
    func disabled(_ row: Row) -> Bool {
        switch row {
        case .copyLink: false
        case .change: self != .open
        case .maintenance: self == .unknown
        }
    }

    func reason(_ loss: ServerConnectionLoss?, server: String) -> String? {
        guard self == .unknown else { return nil }
        switch loss {
        case .offline: return "You’re offline."
        case .tailscaleOff: return "Tailscale is off."
        case .homeUnreachable: return "Can’t reach \(server)."
        case nil: return nil
        }
    }
}

extension TicketDetail {
    /// Panels runs a command at this stage, and no Worker needs to exist.
    var isCommandStage: Bool { workflow?.stages.first { $0.id == stage }?.ownershipMode == "command" }
    /// A send back needs the Worker's conversation, or the next run of the command, which takes the note.
    var canSendBack: Bool { conversationId != nil || isCommandStage }
    /// Whether the home recorded a restart or rerun after `earlier` was read. A restart ends the
    /// errored conversation. A rerun keeps it, but each run's reason names its own files.
    func restarted(since earlier: TicketDetail?, rerun: Bool) -> Bool {
        if workerErrorReason == nil { return true }
        return rerun ? stage != earlier?.stage || workerErrorReason != earlier?.workerErrorReason
            : conversationId != earlier?.conversationId
    }
    var reviewerRole: String { reviewerRole(ceilingHolder) }
    func reviewerRole(_ principal: Principal) -> String {
        RoleName.title(principal.kind, fallback: RoleName.worker)
    }
    /// The Reviewer of the current stage.
    var currentReviewer: Principal { (stageReviewers?[stage] ?? nil) ?? ceilingHolder }
    /// A note goes only with a move from the User to another Reviewer, and only to a home that knows it.
    var canNoteReview: Bool { reviewNote != .unsupported && currentReviewer.kind == "owner" }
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

/// The port of `commandErrorWords` in web/src/lib/workerError.ts.
struct CommandErrorPresentation {
    struct File: Equatable { let label: String; let href: String }
    let line = "The command failed."
    let explanation: String
    /// The last lines that the command wrote.
    let ends: String?
    /// The file that keeps the rest.
    let file: File?

    init(reason: String) {
        let form = /(.*?)\. (?:Its (?:log|output) ends:\n(.*)\n)?(Log|Output|Run record): (\/files\/\S+)/.dotMatchesNewlines()
        let match = reason.wholeMatch(of: form)
        let said = match.map { String($0.1) } ?? reason
        explanation = said.prefix(1).uppercased() + said.dropFirst() + "."
        ends = match?.2.map(String.init).flatMap { $0.isEmpty ? nil : $0 }
        file = match.map { File(label: String($0.3), href: String($0.4)) }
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
        case "chief": RoleName.boss
        case "owner": RoleName.user
        default: first.decidedByLabel ?? "A staff member"
        }
        return "\(who)'s \(decision == "approve" ? "approval" : "send-back") of \(field)"
    }
}
