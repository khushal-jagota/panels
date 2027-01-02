import Foundation

/// Drawn from the same paths as web/src/components/conversation/items/ItemIcon.svelte.
enum ConversationItemIconName: String, CaseIterable, Sendable {
    case read, search, exec, edit, agent, ticket, background, shield, shieldX, question, key, command
    case info, regularStaff, message, model, compact, check, sendBack, clock, stop, copy, dots, eye, chevron
}

/// One mark: a named 16-point icon or a tool's 24-point glyph.
enum ConversationItemMark: Equatable, Sendable {
    case icon(ConversationItemIconName)
    case glyph(ConversationToolKind)
    /// The own icon of a connected service.
    case service(String, String)
}

/// The words are the web's (web/src/components/conversation/ConversationTranscript.svelte and
/// items/).
struct ConversationItemLine: Equatable {
    enum Status: Equatable { case done, running, waiting }
    var mark: ConversationItemMark
    var status: Status = .done
    var label: String
    var preview: String? = nil
    var previewLiteral = false
    var displayLabel: String { InlineMarkdown.label(label) }
    var displayPreview: String? { previewLiteral ? preview : preview.map(InlineMarkdown.label) }
    var ended: String? = nil
    var failed = false
    var words: String { [displayLabel, displayPreview, ended].compactMap { $0 }.joined(separator: " ") }
}

struct ConversationStatusLine: Equatable {
    enum Mark: Equatable { case ring, dot, failure, waiting, icon(ConversationItemIconName) }
    var mark: Mark?
    var words: String
}

enum ConversationItemPresentation {
    static func agentName(_ principal: ConversationBody.Principal?, senderLabel: String?, title: String?) -> String {
        if principal?.kind == "chief" { return RoleName.boss }
        if let title = title?.trimmingCharacters(in: .whitespaces), !title.isEmpty { return title }
        let fromLabel = nameFromSenderLabel(senderLabel ?? "")
        if !fromLabel.isEmpty { return fromLabel }
        switch principal?.kind {
        case "ticket": return "Task \(principal!.id)"
        case "manager": return "Manager \(principal!.id)"
        default: return principal?.id ?? "another Manager or task"
        }
    }

    /// `Worker on "Title" (ticket t_…), under Chief` and `Manager "Title" (manager m_…)` give
    /// their title; any other label is kept.
    static func nameFromSenderLabel(_ label: String) -> String {
        let trimmed = label.trimmingCharacters(in: .whitespaces)
        guard let expression = try? NSRegularExpression(pattern: #"^(?:Worker on|Manager) "(.+)" \((?:ticket|manager) [^)]+\)"#),
              let match = expression.firstMatch(in: trimmed, range: NSRange(trimmed.startIndex..., in: trimmed)),
              let range = Range(match.range(at: 1), in: trimmed) else { return trimmed == "User" ? "You" : trimmed }
        return String(trimmed[range])
    }

    static func oneLine(_ text: String) -> String {
        InlineMarkdown.label(text).replacingOccurrences(of: #"`([^`]*)`"#, with: "$1", options: .regularExpression)
            .replacingOccurrences(of: #"(\*\*|__)(.+?)\1"#, with: "$2", options: .regularExpression)
            .replacingOccurrences(of: #"\s+"#, with: " ", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
    }

    static func taskEnding(_ status: String?) -> String? {
        if status == "timed_out" { return "Timed out" }
        return status == "failed" ? "Failed" : status == "killed" || status == "stopped" ? "Stopped" : nil
    }

    static func backgroundTask(_ body: ConversationBody, gone: Bool) -> ConversationItemLine {
        let subagent = body.kind == "background_task_started" && body.launchesSubagent == true
        let status = body.kind == "background_task_ended" ? (body.taskStatus ?? "completed") : body.taskStatus
        return ConversationItemLine(mark: .icon(subagent ? .agent : .background), status: status == nil && !gone ? .running : .done,
            label: subagent ? ConversationToolPresentation.subagentLabel : "Background task",
            preview: body.taskDescription, ended: taskEnding(status), failed: status == "failed" || status == "timed_out")
    }

    static func messageSent(_ body: ConversationBody, name: String) -> ConversationItemLine {
        let failed = body.deliveryFailure?.isEmpty == false
        return ConversationItemLine(mark: .icon(.message), label: "Message sent", preview: "to \(name)",
                                    ended: failed ? "Failed" : nil, failed: failed)
    }

    static func messageReceived(_ body: ConversationBody, name: String) -> ConversationItemLine {
        let outcome: String? = switch body.kind {
        case "prompt_refused": "Not delivered"
        case "prompt_discarded": "Discarded"
        default: nil
        }
        return ConversationItemLine(mark: .icon(.message), label: outcome == nil && body.kind != "prompt_uncertain" ? "Message received" : "Message",
            preview: "from \(name)", ended: outcome, failed: body.kind == "prompt_refused")
    }

    static func sentFailureSentence(_ failure: String?) -> String? {
        guard let said = failure?.trimmingCharacters(in: .whitespacesAndNewlines), !said.isEmpty else { return nil }
        let isCode = said.range(of: #"^[a-z]+(?:_[a-z]+)+$"#, options: .regularExpression) != nil
        return notDeliveredSentence(isCode ? ConversationDelivery.refusalText(said) : said)
    }

    static func notDeliveredSentence(_ reason: String) -> String {
        let plain = reason.trimmingCharacters(in: .whitespaces)
            .replacingOccurrences(of: #"(?i)^(?:not delivered\b[\s·:.]*)+"#, with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespaces)
        guard !plain.isEmpty else { return "Not delivered. The backend did not receive it." }
        let sentence = plain.prefix(1).uppercased() + plain.dropFirst()
        return "Not delivered. \(sentence)\(sentence.last.map { ".!?".contains($0) } == true ? "" : ".")"
    }

    static func stepFailure(_ body: ConversationBody) -> String {
        switch body.reason {
        case "backend_did_not_start": "The task did not start"
        case "model_resolution_failed": "The task’s model is unavailable"
        default: ConversationDelivery.refusalText(body.reason)
        }
    }

    static func stepDecision(_ decision: ConversationBody.StepDecision) -> ConversationItemLine {
        let name = decision.decidedBy.kind == "owner" ? "you" : RoleName.title(decision.decidedBy.kind, fallback: "Manager or task")
        let approved = decision.decision == "approve"
        return ConversationItemLine(mark: .icon(approved ? .check : .sendBack),
            label: (approved ? "Approved " : "Sent back ") + decision.fieldLabel, preview: "by \(name)")
    }

    static func proposal(_ body: ConversationBody) -> ConversationItemLine {
        let mark: ConversationItemIconName = body.kind == "proposal_filed" ? .ticket : body.decision == "approve" ? .check : .sendBack
        return ConversationItemLine(mark: .icon(mark), label: body.shownText, preview: body.ticketTitle)
    }

    static func workerStep(_ opener: ConversationBody.WorkerStep, lens: ConversationLens, failed: Bool = false)
        -> (decisions: [ConversationBody.StepDecision], brief: String?) {
        let brief = opener.brief.trimmingCharacters(in: .whitespacesAndNewlines)
        if lens != .full {
            if !failed { return (opener.decisions.filter(\.inFocus), nil) }
            if !opener.decisions.isEmpty { return (opener.decisions, nil) }
        }
        return (opener.decisions, brief.isEmpty && opener.briefAttachments.isEmpty ? nil : brief)
    }

    static func workerBrief(_ brief: String) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.regularStaff), label: "Task brief", preview: oneLine(brief))
    }

    static func regularStaffMessage(memoryPages: Int?) -> ConversationItemLine {
        let label = memoryPages.map { $0 == 0 ? "The memory added how to work with you" : "The memory added \($0) \($0 == 1 ? "page" : "pages")" } ?? "Regular Staff system"
        return ConversationItemLine(mark: .icon(.regularStaff), label: label)
    }

    static func safetyCheck(_ body: ConversationBody) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.shieldX), label: "Safety check blocked", preview: body.toolName, previewLiteral: true)
    }

    static func modelNotice() -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.model), label: "Model")
    }

    static func command(_ name: String?) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.command), label: "Command", preview: name, previewLiteral: true)
    }

    static func ticketCreated(_ title: String, deleted: Bool) -> ConversationItemLine {
        ConversationItemLine(mark: .icon(.ticket), label: deleted ? "Task deleted" : "Task created", preview: title)
    }

    static func ask(_ body: ConversationBody, current: Bool, activityUnknown: Bool, machine: String?) -> ConversationItemLine {
        let open = body.state == "live" && body.answerFate == nil
        let waiting = open && current
        let permission = body.kind == "permission_ask"
        let questions = body.questions ?? []
        let preview = permission ? body.title : questions.isEmpty ? nil : questions.count == 1 ? questions[0].question : "\(questions.count) questions"
        let label: String
        if waiting { label = permission ? UserAttentionLabel.permission : UserAttentionLabel.answer }
        else if open { label = permission ? "Permission request" : "Question" }
        else if permission {
            let answered = permissionAnswerLabel(body.answeredOptionLabel)
            label = body.state == "dead" ? "Permission expired" : body.answeredByDangerousMode == true ? "\(answered) by Dangerous mode" : answered
        }
        else { label = body.state == "dead" ? "Question expired" : body.state == "failed" ? "Question failed" : body.state == "declined" ? "Question declined" : "Question answered" }
        let ended: String? = if waiting { activityUnknown ? "Availability on \(machine ?? "the machine") unknown" : nil }
            else if body.answerFate == "saved" { "Not delivered yet" }
            else if body.answerFate == "unconfirmed" { "Not confirmed" }
            else { nil }
        return ConversationItemLine(mark: .icon(permission ? .shield : .question), status: waiting ? .waiting : .done,
                                    label: label, preview: preview, ended: ended, failed: body.state == "failed")
    }

    static func sessionPermissionResult(_ label: String) -> String? {
        switch label.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() {
        case "always allow this session", "allow for the rest of this session", "approve for the rest of this session":
            return "Allowed for this session."
        default: return nil
        }
    }

    static func permissionAnswerLabel(_ answered: String?) -> String {
        guard let answered else { return "Permission answered" }
        if let session = sessionPermissionResult(answered) { return session }
        switch answered.trimmingCharacters(in: .whitespaces).lowercased() {
        case "allow once", "allow": return "Permission allowed once"
        case "always allow", "allow always": return "Permission always allowed"
        case "deny", "reject", "reject once", "deny once": return "Permission denied"
        case "always deny", "reject always", "always reject": return "Permission always denied"
        default: return "Permission: \(answered)"
        }
    }

    static func askRecord(_ body: ConversationBody, machine: String?) -> String? {
        let machine = machine ?? "the machine"
        var lines: [String] = []
        if body.kind == "user_input" {
            lines += body.questions?.map(\.question) ?? []
            if let answers = body.answers?.flatMap(\.answers), !answers.isEmpty { lines.append(answers.joined(separator: ", ")) }
            if body.state == "failed" { lines.append(body.failureDetail ?? "The answer could not be delivered.") }
        }
        if body.state == "dead", body.deadReason == "no_ending_recorded" { lines.append("Expired — its turn stopped without an ending.") }
        let given = body.state == "declined" ? "Decline" : "Answer"
        if body.answerFate == "saved" { lines.append("\(given) saved at home; delivery to \(machine) is pending.") }
        if body.answerFate == "unconfirmed" { lines.append("\(given) was saved; application on \(machine) is unconfirmed.") }
        return lines.isEmpty ? nil : lines.joined(separator: "\n")
    }

    static func runValuesName(model: String?, effort: String?, in backend: TicketBackend?) -> String {
        var parts = [model.flatMap { ModelName.display($0, in: backend) } ?? "the backend's own model"]
        if let effort, !effort.isEmpty { parts.append(effort.prefix(1).uppercased() + effort.dropFirst()) }
        return parts.joined(separator: " ")
    }

    static func statusLine(_ body: ConversationBody, turnDuration: Double?, backend: TicketBackend? = nil) -> ConversationStatusLine? {
        switch body.kind {
        case "model_changed":
            return .init(mark: .icon(.model), words: "Model changed to " + runValuesName(model: body.model, effort: body.reasoningEffort, in: backend))
        case "context_compacted": return .init(mark: .icon(.compact), words: "Context compacted")
        case "agent_turn_started": return body.reason.map { .init(mark: .dot, words: $0) }
        case "turn_stopped": return .init(mark: .icon(.stop), words: "Stopped before it finished")
        case "turn_ended":
            if body.automaticCompactionResult == "not_compacted" { return .init(mark: nil, words: "context was not compacted") }
            if body.ending == "interrupted" {
                let seconds = Int(turnDuration ?? 0)
                return .init(mark: .icon(.stop), words: seconds > 0 ? "Stopped after " + WorkedLine.duration(seconds) : "Stopped before it finished")
            }
            return nil
        case "unsupported": return .init(mark: .icon(.info), words: body.title ?? ConversationItem.unsupportedText)
        default: return nil
        }
    }

    struct TurnFailure: Equatable {
        var reason: String
        var detail: String?
        var offersAnotherModel: Bool
        /// Said under the line when no control can take the step.
        var next: String? = nil
    }
    struct UsageLimit: Equatable {
        let sentence: String
        let tool: String
        let thisModelOnly: Bool
        /// The server names the account while the program has several.
        let namesAccount: Bool
        /// The server's own sentence for a used-up allowance (`account_limit_message`).
        init?(_ said: String?) {
            let form = /(?:the turn failed: )?(([\w .\-]+?)( account "[^"\n]+")? is at its usage limit( for this model)?\.(?: It resets on \d{1,2} [A-Z][a-z]+ at \d{2}:\d{2} UTC\.)?)/
            guard let match = said?.trimmingCharacters(in: .whitespacesAndNewlines).wholeMatch(of: form) else { return nil }
            sentence = String(match.1)
            tool = String(match.2)
            namesAccount = match.3 != nil
            thisModelOnly = match.4 != nil
        }
    }
    static func turnFailure(_ errorSummary: String?, focus: Bool = false, savedSessionMissing: Bool = false) -> TurnFailure {
        let said = errorSummary?.trimmingCharacters(in: .whitespacesAndNewlines)
        if savedSessionMissing {
            return TurnFailure(reason: ConversationDelivery.savedSessionMissing, detail: said?.isEmpty == false ? said : nil, offersAnotherModel: false)
        }
        if let limit = UsageLimit(said) {
            return TurnFailure(reason: String(limit.sentence.dropLast()), detail: nil, offersAnotherModel: limit.thisModelOnly,
                               next: limit.thisModelOnly ? (limit.namesAccount ? "Choose another model, use another account in a new conversation, or send a message after the limit resets." : nil)
                                   : "Send a message after the limit resets. Another \(limit.tool) model does not help, but \(limit.namesAccount ? "another account, or a backend that does not use this account," : "a backend that does not use this account") can, in a new conversation.")
        }
        let causes: [(String, String, Bool)] = [
            (#"^The [\w .-]+ account has ended\."#, "The account has ended", false),
            (#"(?i)rate[ _-]?limit|usage limit|quota|too many requests|\b429\b"#, "The model's rate limit was reached", true),
            (#"(?i)unauthori[sz]ed|authenticat|\b401\b|\bapi key\b|not signed in|sign[ -]?in"#, "The provider would not accept the sign-in", false),
            (#"(?i)disconnect|connection (?:reset|closed|refused|lost)|network|socket hang up|econnreset|timed out|timeout"#, "The connection to the model dropped", false),
            (#"(?i)exited with code|exited unexpectedly|crashed|was killed|\bsignal\b|sigkill|sigterm"#, "The backend process exited", false),
        ]
        for (pattern, reason, model) in causes where (said ?? "").range(of: pattern, options: .regularExpression) != nil {
            var reason = reason
            if model, let when = rateLimitResets(said ?? "") { reason = "The model's rate limit was reached. It resets \(when)" }
            return TurnFailure(reason: reason, detail: said?.isEmpty == false ? said : nil, offersAnotherModel: model)
        }
        if focus, let said, said.range(of: #"(?i)overloaded_error|model (?:was|is) busy"#, options: .regularExpression) != nil {
            return TurnFailure(reason: "The model was busy", detail: said, offersAnotherModel: false)
        }
        return TurnFailure(reason: "An error", detail: said?.isEmpty == false ? said : nil, offersAnotherModel: false)
    }
    private static func rateLimitResets(_ said: String) -> String? {
        guard let expression = try? NSRegularExpression(pattern: #"(?i)\bresets? ((?:in|at) [^()\n;,]+?)\s*(?:\)|$|[;,\n]|\.\s)"#),
              let match = expression.firstMatch(in: said, range: NSRange(said.startIndex..., in: said)),
              let range = Range(match.range(at: 1), in: said) else { return nil }
        return said[range].trimmingCharacters(in: .whitespaces)
    }

    static func turnHead(settled: Bool, worked: WorkedLine, activityUnknown: Bool, waitingFor: String?) -> ConversationStatusLine {
        if settled {
            return .init(mark: .icon(.check), words: WorkedLine.sentence(seconds: worked.seconds, turns: worked.turns))
        }
        if activityUnknown { return .init(mark: nil, words: "Current activity is unknown") }
        if let waitingFor { return .init(mark: .waiting, words: waitingFor) }
        return .init(mark: .ring, words: "Working")
    }

    static func earlierMessages(_ count: Int) -> String {
        count <= 0 ? "" : "\(count) earlier message\(count == 1 ? "" : "s")"
    }

    static let discardedNote = "discarded without being delivered"

    static func undeliveredLine(_ note: String) -> (failed: Bool, words: String) {
        guard let range = note.range(of: #"^Not (?:delivered|sent)(?:\s*[·.]\s*)?"#, options: .regularExpression) else { return (false, note) }
        let reason = note[range.upperBound...].trimmingCharacters(in: .whitespaces)
        return (true, reason.isEmpty ? "Not delivered" : Undelivered.note("Not delivered", reason))
    }
}
