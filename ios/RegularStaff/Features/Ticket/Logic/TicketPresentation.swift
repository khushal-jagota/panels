import Foundation

struct TicketPresentation {
    let ticket: TicketDetail
    let manifest: TicketWorkerType
    /// The live navigation view's Ticket, which carries the server's group. The Ticket read does not.
    var live: NavigationTicket? = nil
    var currentStage: TicketWorkerType.Stage? { manifest.stages.first { $0.id == ticket.stage } }
    var currentField: String? { currentStage?.gatingField }

    func currentMark(health: ExecutorHealth?) -> TicketRowMark? {
        if let live, live.stage == ticket.stage {
            if live.isBacklogged { return .backlogged }
            if live.blocked { return .blocked }
            return TicketRowMark.visible(for: live.summary, health: health)
        }
        if ticket.isBacklogged { return .backlogged }
        if ticket.blocked { return .blocked }
        if ticket.ticketStatus == "errored" { return .errored }
        if ticket.pendingProposal != nil {
            return ticket.currentReviewer.kind == "owner" ? .review : .agentReview
        }
        return nil
    }

    func isComplete(_ field: String) -> Bool {
        guard let current = manifest.stages.firstIndex(where: { $0.id == ticket.stage }),
              let gate = manifest.stages.firstIndex(where: { $0.gatingField == field }) else { return false }
        return current > gate
    }
    var finalApproval: Bool { ReviewWorkerManifest(workflow: manifest).isFinalApproval(at: ticket.stage) }
    var runsCommand: Bool { live?.stage == ticket.stage && live?.agentState == TicketRowMark.runningCommandState }
}

/// The words of `reviewWaiting` in web/src/lib/ceilingHolder.ts and of a passed step in
/// web/src/components/TicketStageSection.svelte.
enum ReviewWords {
    static func waiting(_ person: Principal?) -> String {
        switch person?.kind {
        case nil: "No review"
        case "owner": "Your review"
        case "chief": "The Boss’s review"
        case "agent": "\(person?.agentName ?? "Agent") review"
        default: "Manager review"
        }
    }
    /// `label` is the home's own line for this approval. An older home sends none.
    static func passed(_ approval: FieldApproval, label: String?) -> String {
        if approval.commandFailed { return "Failed" }
        if approval.principal != nil { return label ?? approval.displayLabel }
        return approval.method == "auto_accept" ? "Not reviewed" : "Reviewed"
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
    var isCommandStage: Bool { workflow?.stages.first { $0.id == stage }?.ownershipMode == "command" }
    var canSendBack: Bool { conversationId != nil || isCommandStage }
    /// A restart ends the errored conversation. A rerun keeps it, but each run's reason names its
    /// own files.
    func restarted(since earlier: TicketDetail?, rerun: Bool) -> Bool {
        if workerErrorReason == nil { return true }
        return rerun ? stage != earlier?.stage || workerErrorReason != earlier?.workerErrorReason
            : conversationId != earlier?.conversationId
    }
    var reviewerRole: String { reviewerRole(ceilingHolder) }
    func reviewerRole(_ principal: Principal) -> String {
        principal.agentName ?? RoleName.title(principal.kind, fallback: RoleName.worker)
    }
    var currentReviewer: Principal { (stageReviewers?[stage] ?? nil) ?? ceilingHolder }
    var takesAgentReviewer: Bool { reviewConversations != nil }
    /// A note goes only to a home that knows it. A home without agent Reviewers takes it only with
    /// a move from the User.
    var canNoteReview: Bool { reviewNote != .unsupported && (takesAgentReviewer || currentReviewer.kind == "owner") }
    /// The first agent on offer runs like the Worker of this Ticket.
    var firstAgentReviewer: Principal? {
        guard takesAgentReviewer else { return nil }
        return .agent(backend: PickerRow.id(employeeBackend, account: employeeAccountId), model: employeeLaunchModel ?? "", effort: employeeLaunchReasoningEffort ?? "")
    }
    var holders: [Principal] {
        [Principal(kind: "owner", id: "owner"), manager] + (firstAgentReviewer.map { [$0] } ?? [])
    }
    /// The people, the agent that is chosen now, or else the first agent on offer.
    func holders(chosen: Principal?, drivers: DriverCatalog?) -> [Principal] {
        let people = holders.filter { $0.kind != "agent" }
        guard takesAgentReviewer, let drivers, let agent = (chosen?.agentRun == nil ? firstAgentReviewer : chosen),
              let run = agent.agentRun, drivers.driver(run.backend)?.workerOnly != true else { return people }
        return people + [agent]
    }
    func canReview(_ person: Principal) -> Bool {
        holders.contains(person) || (takesAgentReviewer && person.agentRun != nil)
    }
}

/// The port of `commandErrorWords` in web/src/lib/workerError.ts.
struct CommandErrorPresentation {
    struct File: Equatable { let label: String; let href: String }
    let line = "The command failed."
    let explanation: String
    let ends: String?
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
            line = "\(subject ?? "The latest message") may not have reached the task."
            explanation = "\(machine) lost contact while it was sent."
            return
        }

        let cause: String
        if reason.hasPrefix("could not start (") {
            let start = Self.accountStart(reason)
            line = start?.line ?? "This task couldn’t start."
            cause = start?.cure ?? (reason == "could not start (model_resolution_failed)"
                ? "\(machine) could not find the task’s model." : "\(machine) did not start the task.")
        } else {
            line = "This task is stuck."
            if let match = reason.firstMatch(of: /^the step was cut off (\d+) times in a row/) {
                cause = "Its work was cut off \(match.1) times in a row, so Regular Staff stopped trying."
            } else if reason.hasPrefix("the resume opener was refused") {
                cause = "It was interrupted, and it could not pick up its work again."
            } else {
                let why = ConversationItemPresentation.turnFailure(reason, focus: true).reason
                let next = ConversationItemPresentation.UsageLimit(reason).map { (limit) -> String in
                    limit.thisModelOnly
                        ? " Choose another model in the conversation\(limit.namesAccount ? " or another account here" : ""), or press Restart and retry after the limit resets."
                        : " Press Restart and retry after the limit resets\(limit.namesAccount ? ", or choose another account" : ""). Another \(limit.tool) model does not help, but a backend that does not use this account can, in a new conversation."
                } ?? ""
                cause = why == "An error" ? "The turn stopped because of an error." : why + "." + next
            }
        }
        explanation = cause + (subject.map { " \($0) did not reach it." } ?? "")
    }

    /// The port of `startCure` in web/src/lib/workerError.ts for the account of the task: the
    /// server's first sentence is the red line, and the cure goes under it.
    private static func accountStart(_ reason: String) -> (line: String, cure: String)? {
        guard let match = reason.wholeMatch(of: /could not start \((account_\w+|machine_code_old)\): (.+)/) else { return nil }
        let detail = String(match.2)
        switch match.1 {
        case "account_removed": return (detail, "Choose another account, then press Restart and retry.")
        case "account_not_in_cloud":
            let parts = detail.firstMatch(of: /^(.*?"\.) (Choose the account "[^"\n]+")/)
            return (parts.map { String($0.1) } ?? detail, "\(parts.map { String($0.2) } ?? "Choose another account") here, then press Restart and retry.")
        case "account_not_signed_in", "machine_code_old": return (detail, "This task couldn’t start.")
        default: return nil
        }
    }

    private static func subject(_ feedback: [TicketDetail.DecisionFeedback]) -> String? {
        guard let first = feedback.first else { return nil }
        guard feedback.count == 1 else { return "\(feedback.count) decisions" }
        guard let decision = first.decision, let field = first.fieldLabel else { return "The latest decision" }
        let who = switch first.decidedBy?.kind {
        case "chief": RoleName.boss + "’s"
        case "owner": "Your"
        default: (first.decidedByLabel ?? "A Manager") + "’s"
        }
        return "\(who) \(decision == "approve" ? "approval" : "send-back") of \(field)"
    }
}
