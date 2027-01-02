import SwiftUI
import UIKit

/// A row that leaves the screen loses its cell, so the thread keeps what the reader opened.
@MainActor @Observable final class ConversationOpenedRows {
    private var opened: Set<String> = []
    func isOpen(_ row: ConversationRow) -> Binding<Bool> {
        // The answer can arrive while the request is off screen.
        let waiting = row.body.map { body in
            switch body.kind {
            case "permission_ask", "user_input": body.state == "live" && body.answerFate == nil
            case "credential_request", "connection_card": body.state == "pending"
            default: false
            }
        } ?? false
        return isOpen(waiting ? "\(row.id)|pending" : row.id)
    }

    func isOpen(_ id: String) -> Binding<Bool> {
        Binding(get: { self.opened.contains(id) },
                set: { if $0 { self.opened.insert(id) } else { self.opened.remove(id) } })
    }

    private(set) var fullOutputs: [Int: String] = [:]
    @ObservationIgnored private var outputRows: [(sequence: Int, row: String?)] = []
    func keepOutput(_ text: String, sequence: Int, row: String?) {
        outputRows.removeAll { $0.sequence == sequence }
        outputRows.append((sequence, row))
        fullOutputs[sequence] = text
    }
    /// A row on screen keeps its output, so nothing changes size under the reader.
    func trimOutputs(visible: Set<String>) {
        // A page that covers the thread reports no rows, and the reader comes back to these.
        guard !visible.isEmpty else { return }
        var bytes = fullOutputs.values.reduce(0) { $0 + $1.utf8.count }
        for (sequence, row) in outputRows where bytes > ConversationRetention.inlineByteLimit {
            if let row, visible.contains(row) { continue }
            bytes -= fullOutputs.removeValue(forKey: sequence)?.utf8.count ?? 0
            outputRows.removeAll { $0.sequence == sequence }
        }
    }
    func clear() { opened = []; fullOutputs = [:]; outputRows = [] }
}

extension EnvironmentValues {
    @Entry var conversationOpenedRows: ConversationOpenedRows? = nil
    @Entry var conversationListRow: String? = nil
}

struct ConversationTranscriptRow: View {
    let row: ConversationRow
    @Bindable var model: ConversationModel
    let activityUnknown: Bool
    var answerNote: String? = nil
    var readOnly = false
    var steps: [ConversationRow] = []
    var nested = false
    var chooseModel: (() -> Void)? = nil
    @Environment(AppStore.self) private var store
    @Environment(\.conversationOpenedRows) private var openedRows
    @Environment(\.conversationListRow) private var listRow
    @Binding var open: Bool
    @State private var progress: String?
    @State private var undeliveredOpen = false
    @State private var fullDetailError: String?
    @State private var loadingFullDetail = false
    @State private var toolLine = ConversationToolLineMemo()
    @State private var runLine = ConversationRunLineMemo()
    @State private var pictureSet = PictureSet()
    @State private var pictureMemo = PictureMemo<PictureSource, MessagePictures>()
    private struct PictureSource: Equatable { let row: ConversationRow; let conversationID: String?; let baseURL: URL }
    /// The words, the files and the pictures of this message.
    private var held: MessagePictures {
        pictureMemo.read(.init(row: row, conversationID: model.conversationID, baseURL: store.baseURL)) { $0.row.pictures($0.conversationID, baseURL: $0.baseURL) }
    }

    private var body_: ConversationBody? { row.body }
    private var wholeDetail: String? { row.body?.cappedDetailSequence.flatMap { openedRows?.fullOutputs[$0] } }
    private var machineName: String? { store.machines.first { $0.machineId == model.presentedMachineId }?.name }

    var body: some View {
        VStack(alignment: .leading, spacing: ConversationThreadLayout.contentSpacing) {
            switch row.presentation {
            case .turn: turn
            case .workGroup: workGroup
            case .tool: tool
            case .system: system
            case .credential:
                if let body = row.body { ConversationCredentialCard(request: body, drafts: model.credentialDrafts, readOnly: readOnly) }
            case .ticket:
                if let id = row.body?.ticketId { ticketLink(id).accessibilityIdentifier("conversation-ticket-created") }
            case .message, .narration:
                if row.isArriving || row.presentation == .narration {
                    let preview = row.text.split(maxSplits: 1, whereSeparator: \.isNewline).first.map(String.init)
                    let line = ConversationItemLine(mark: .icon(.edit), status: row.isArriving ? .running : .done,
                                                    label: row.isArriving ? "Writing" : "Working note", preview: preview)
                    ConversationItemRow(line: line, turning: !activityUnknown, open: $open, copyText: { row.text }) {
                        ConversationItemWords { plainMessage }
                    }
                } else if !row.text.isEmpty, row.item?.body?.reference == nil || row.body != nil {
                    message
                        .environment(\.wholeMessageCopy, copyMessage)
                        .contentShape(Rectangle())
                        .gesture(CardHold(excludingLinks: true, present: pressed))
                } else { message }
            }
        }
        .font(ConversationTypography.body)
        // A link in the words opens the picture of the strip.
        .environment(\.pictureSet, pictureSet)
        .environment(\.pageReply, readOnly ? nil : .chat(model))
    }

    private func isOpen(_ step: ConversationRow) -> Binding<Bool> { openedRows?.isOpen(step) ?? .constant(false) }
    private func copyMessage() {
        UIPasteboard.general.string = row.text
        Haptics.play(.success)
    }
    private func pressed() {
        guard undelivered != nil else { copyMessage(); return }
        Haptics.play(.press)
        undeliveredOpen = true
    }

    // MARK: A message that did not go, or that may have arrived

    private var undelivered: Undelivered? {
        guard var value = row.undelivered else { return nil }
        if readOnly { value.place = .history } else { value.offersNewConversation = true }
        return value
    }
    private var refused: Bool { undelivered?.unconfirmed == false }
    /// The outline and the sign of one part. The last part has the sign.
    private func mark(signed: Bool) -> UndeliveredMark {
        UndeliveredMark(undelivered: undelivered, message: row.text, signed: signed, open: $undeliveredOpen, run: act)
    }
    private func act(_ action: Undelivered.Action) {
        switch action {
        case .copyMessage: copyMessage()
        case .copyError:
            UIPasteboard.general.string = row.body?.refusalDetail ?? undelivered?.error
            Haptics.play(.success)
        default:
            guard let id = row.messageID, !model.composer.sending, !model.preparingPhoto else { return }
            switch action {
            case .tryAgain, .sendAgain: Task { await model.retry(id) }
            case .edit: model.editFailed(id)
            case .chooseModel: chooseModel?()
            case .newConversation: model.newConversationFor = id
            case .dismiss: model.removeFailed(id)
            case .copyMessage, .copyError: break
            }
        }
    }

    // MARK: The turn's line

    @ViewBuilder private var turn: some View {
        if let item = row.item {
            let clock = ConversationTurnClock(model: model, key: item.key, startedAt: item.startedAtUnixMilliseconds,
                                              settled: item.settled == true, duration: item.durationSeconds, worked: row.worked, activityUnknown: activityUnknown)
            let head = clock.head
            let folded = model.lens == .team && item.settled == true && (item.foldedMessageCount ?? 0) > 0
            Group {
                if folded {
                    Button { Task { await model.toggleScope(item, using: store.client) } } label: {
                        ConversationStatusLineView(line: .init(mark: head.mark, words: head.words + ", " + ConversationItemPresentation.earlierMessages(item.foldedMessageCount ?? 0)))
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(ConversationItemPressStyle())
                    .frame(minHeight: 32)
                    .accessibilityValue(row.scopeExpanded ? "Expanded" : "Collapsed")
                    .accessibilityIdentifier("conversation-turn-disclosure")
                } else {
                    clock
                }
            }
            scopeFooter(item)
        }
    }

    // MARK: Several steps

    @ViewBuilder private var workGroup: some View {
        if let item = row.item {
            let calls = steps.compactMap { $0.body.map(ConversationToolCall.init) }
            let run = runLine.line(ConversationToolPresentation.runSentence(calls: calls, total: item.entryCount ?? calls.count, counted: item.callSummary))
            let runningCall = item.settled == true ? nil : calls.last { $0.status == "running" }
            let runningLine = runningCall.map(ConversationToolPresentation.line)
            let line = ConversationItemLine(mark: runningLine?.mark ?? run.kind.mark, status: runningLine == nil ? .done : .running,
                label: runningLine?.label ?? run.sentence, preview: runningLine?.preview, previewLiteral: runningLine?.previewIsLiteral ?? false,
                ended: run.failed > 0 ? "\(run.failed) failed" : nil, failed: run.failed > 0)
            ConversationItemRow(line: line, turning: !activityUnknown, open: Binding(
                get: { row.scopeExpanded },
                set: { _ in Task { await model.toggleScope(item, using: store.client) } })
            ) {
                VStack(alignment: .leading, spacing: 0) {
                    if row.scopeLoading && steps.isEmpty {
                        ConversationItemRing(turning: !activityUnknown).padding(.leading, 24).padding(.vertical, 8)
                    }
                    ForEach(steps) { step in
                        ConversationTranscriptRow(row: step, model: model, activityUnknown: activityUnknown,
                                                  readOnly: readOnly, nested: true, open: isOpen(step))
                    }
                }
                .padding(.leading, 24).padding(.vertical, 4).padding(.trailing, 4)
            }
            .accessibilityIdentifier("conversation-work-disclosure")
            if row.scopeExpanded { scopeFooter(item) }
        }
    }

    /// While the connection is down the banner gives the reason, and the part reads again on return.
    private func offersRetry(_ failure: ConversationModel.PartFailure) -> Bool { !failure.lost || store.followsChanges }

    @ViewBuilder private func scopeFooter(_ item: ConversationItem) -> some View {
        if row.scopeExpanded, model.scopeHasOlder(item) {
            Button("Earlier work") { Task { await model.loadEarlierScope(item, using: store.client) } }
                .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action)
                .frame(minHeight: 44).disabled(row.scopeLoading)
        }
        if let failure = model.bodyErrors[item.key] {
            HStack {
                Text(failure.text).conversationMetadata().foregroundStyle(RegularStaffTheme.Item.system)
                if offersRetry(failure) {
                    Button("Try again") {
                        Task {
                            if model.scopeHasOlder(item), row.scopeExpanded { await model.loadEarlierScope(item, using: store.client) }
                            else { await model.loadScope(item, using: store.client) }
                        }
                    }.foregroundStyle(RegularStaffTheme.Item.action).frame(minHeight: 44)
                }
            }.conversationMetadata()
        }
    }

    // MARK: One step

    @ViewBuilder private var tool: some View {
        if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil, row.body == nil || row.body?.kind != "tool_call" {
            let failure = model.bodyErrors[item.key]
            ConversationItemRow(line: .init(mark: .icon(.info), label: "Step", preview: failure?.lost == false ? failure?.text ?? "Loading" : "Loading"), open: $open)
                .task { await model.loadBody(item, using: store.client) }
        } else {
            let call = row.body.map(ConversationToolCall.init) ?? ConversationToolCall(ConversationBody(kind: "tool_call", content: nil, title: row.text, detail: nil, state: nil, ending: nil, errorSummary: nil, refusalDetail: nil, reason: nil, questions: nil))
            let presented = toolLine.line(call)
            let line = ConversationItemLine(mark: presented.mark, status: presented.running ? .running : .done, label: presented.label,
                preview: presented.preview, previewLiteral: presented.previewIsLiteral, ended: presented.ended, failed: presented.failed)
            let shown = toolOutput(presented)
            ConversationItemRow(line: line, turning: !activityUnknown, nested: nested, open: $open,
                                copyText: shown.map { text in { wholeDetail ?? text } }) {
                VStack(alignment: .leading, spacing: 0) {
                    if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil {
                        if let failure = model.bodyErrors[item.key] {
                            ConversationItemWords(failure.text)
                            if offersRetry(failure) {
                                Button("Try again") { Task { await model.loadBody(item, using: store.client) } }
                                    .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action).padding(.leading, 24).frame(minHeight: 44)
                            }
                        } else { ConversationItemRing().padding(.leading, 24).padding(.vertical, 8) }
                    } else {
                        if presented.previewInFull == nil, (wholeDetail ?? shown ?? "").isEmpty, row.body?.cappedDetailSequence == nil {
                            ConversationItemWords(line.words)
                        }
                        if let whole = presented.previewInFull {
                            if presented.previewIsLiteral { ConversationItemOutput(text: whole) }
                            else { InlineProse(whole).textSelection(.enabled) }
                        }
                        if let text = wholeDetail ?? shown, !text.isEmpty { ConversationItemOutput(text: text) }
                        if row.body?.cappedDetailSequence != nil, wholeDetail == nil {
                            Button(loadingFullDetail ? "Reading full output…" : "See full output") { Task { await loadFullDetail() } }
                                .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action)
                                .disabled(loadingFullDetail).frame(minHeight: 44).padding(.leading, 24)
                                .accessibilityIdentifier("conversation-full-tool-output")
                        }
                        if let fullDetailError { ConversationItemWords(fullDetailError) }
                    }
                }
            }
            .accessibilityIdentifier("conversation-tool-disclosure")
            .task(id: "\(open)|\(row.item?.body?.reference?.version ?? "")|\(row.body?.toolCallId ?? "")|\(model.lastKnownStatus?.liveToolProgress?.version ?? "")|\(store.connectionSession)") {
                guard open else { progress = nil; return }
                if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil {
                    await model.loadBody(item, using: store.client)
                    return
                }
                guard let id = model.conversationID, let toolID = row.body?.toolCallId,
                      model.lastKnownStatus?.liveToolKey == toolID, let reference = model.lastKnownStatus?.liveToolProgress else { progress = nil; return }
                do {
                    let value = try await store.client.conversationLiveText(id, reference: reference)
                    try Task.checkCancellation()
                    if model.conversationID == id { progress = value; fullDetailError = nil }
                } catch {
                    if !Task.isCancelled { fullDetailError = ServerReadFailure.note(error) ?? "This output did not load." }
                }
            }
            .onChange(of: row.body?.cappedDetailSequence) { _, _ in fullDetailError = nil }
        }
    }

    private func toolOutput(_ presented: ConversationToolLine) -> String? {
        if case .some(let own) = presented.ownDetail { return own }
        if presented.ended == "No matches" { return nil }
        let text = progress ?? row.body?.detail
        return text?.isEmpty == false ? text : nil
    }

    private func loadFullDetail() async {
        guard !loadingFullDetail, let id = model.conversationID, let sequence = row.body?.cappedDetailSequence else { return }
        loadingFullDetail = true; fullDetailError = nil
        defer { loadingFullDetail = false }
        do {
            let text = try await store.client.conversationToolDetail(id, sequence: sequence)
            try Task.checkCancellation()
            guard model.conversationID == id, row.body?.cappedDetailSequence == sequence else { return }
            if let text { openedRows?.keepOutput(text, sequence: sequence, row: listRow) }
            else { fullDetailError = "This output is no longer available." }
        } catch {
            if !Task.isCancelled, model.conversationID == id { fullDetailError = ServerReadFailure.note(error) ?? "This output did not load." }
        }
    }

    // MARK: The thread's other items and lines

    @ViewBuilder private var system: some View {
        if let item = row.item, item.rowKind == "connection_card", row.body == nil {
            // A large request comes on its own, so that it can be answered.
            let failure = model.bodyErrors[item.key]
            ConversationItemRow(line: .init(mark: .icon(.info), label: UserAttentionLabel.permission, preview: failure?.text ?? "Loading"), open: $open)
                .task(id: store.connectionSession) { await model.loadBody(item, using: store.client) }
        } else if let body = row.body {
            switch body.kind {
            case "background_task_started", "background_task_ended":
                let status = model.lastKnownStatus ?? model.status
                let gone = body.kind == "background_task_started" && body.taskStatus == nil && status != nil
                    && !(status?.backgroundTasks ?? []).contains { $0.taskId == body.taskId }
                let line = ConversationItemPresentation.backgroundTask(body, gone: gone)
                ConversationItemRow(line: line, turning: !activityUnknown, nested: nested, open: $open) {
                    VStack(alignment: .leading, spacing: 0) {
                        if steps.isEmpty { RegularStaffSelectableTextWrapper(text: body.taskDescription ?? line.words) }
                        ForEach(steps) { task in
                            ConversationTranscriptRow(row: task, model: model, activityUnknown: activityUnknown,
                                                      readOnly: readOnly, steps: model.threadLayout.steps[task.id] ?? [], nested: true, open: isOpen(task))
                        }
                    }
                    .padding(.leading, 24).padding(.vertical, 4).padding(.trailing, 4)
                }
                .accessibilityIdentifier("conversation-background-task")
            case "safety_check_refused":
                itemWithWords(ConversationItemPresentation.safetyCheck(body), words: body.reason)
            case "manager_created":
                if let id = body.managerId {
                    ConversationManagerRow(id: id, createdTitle: row.text)
                }
            case "system_notice":
                let text = body.noticeText ?? ""
                let label = "Chat handover: "
                let line = text.hasPrefix(label) ? ConversationItemLine(mark: .icon(.model), label: "Chat handover", preview: String(text.dropFirst(label.count))) : ConversationItemPresentation.modelNotice()
                itemWithWords(line, words: text, copies: true)
            case "command_reply":
                let reply = body.replyText ?? ""
                ConversationItemRow(line: ConversationItemPresentation.command(row.item.flatMap(model.commandName(answeredBy:))),
                                    open: $open, copyText: { reply }) {
                    ConversationItemOutput(text: reply)
                }
            case "permission_ask":
                let line = ConversationItemPresentation.ask(body, current: row.item.map { model.isCurrentRequest(body, rowKey: $0.key) } == true,
                                                            activityUnknown: activityUnknown, machine: machineName)
                let live = body.state == "live" && body.answerFate == nil
                let words = ConversationItemPresentation.askRecord(body, machine: machineName)
                PermissionCard(title: body.title ?? "Run a command", subtitle: body.reason ?? machineName, command: body.detail,
                               result: live ? line.ended : [line.label, words].compactMap { $0 }.joined(separator: " "),
                               failed: body.state == "dead" || body.answerFate == "unconfirmed")
                    .accessibilityIdentifier("conversation-ask")
            case "user_input":
                let line = ConversationItemPresentation.ask(body, current: row.item.map { model.isCurrentRequest(body, rowKey: $0.key) } == true,
                                                            activityUnknown: activityUnknown, machine: machineName)
                let words = ConversationItemPresentation.askRecord(body, machine: machineName)
                ConversationItemRow(line: line, turning: !activityUnknown, open: $open) {
                    VStack(alignment: .leading, spacing: 0) {
                        if let words { ConversationItemWords { InlineProse(words) } }
                        else { ConversationItemWords(line.words) }
                    }
                }
                .accessibilityIdentifier("conversation-ask")
            case "connection_card":
                ConversationConnectionRow(row: body, model: model, readOnly: readOnly)
            case "turn_ended" where body.ending == "failed":
                turnFailed(body)
            case "proposal_filed" where row.filedProposal(in: model.conversationID) != nil:
                ConversationItemRow(line: ConversationItemPresentation.proposal(body), open: $open) {
                    if let filed = row.filedProposal(in: model.conversationID) { ConversationFiledProposal(filed: filed) }
                }
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier("conversation-proposal")
            case "proposal_filed", "proposal_decided":
                let line = ConversationItemPresentation.proposal(body)
                Group {
                    if let text = body.text, !text.isEmpty {
                        ConversationItemRow(line: line, open: $open) {
                            ConversationItemWords { InlineProse(text) }
                        }
                    } else if let id = body.ticketId {
                        ticketLink(id, proposal: line)
                    } else {
                        ConversationItemRow(line: line, open: $open)
                    }
                }
                .accessibilityIdentifier("conversation-proposal")
            case "manager_setup":
                if let id = body.managerId {
                    ManagerSetupCards(manager: id, title: body.title ?? "Your Manager", readOnly: readOnly)
                }
            case "package_drafted":
                itemWithWords(.init(mark: .icon(.regularStaff), label: "Copy for others", preview: body.title), words: body.title)
            case "agent_turn_started":
                itemWithWords(.init(mark: .icon(.clock), label: "Turn started", preview: body.reason), words: body.reason)
            case "model_changed":
                let catalog = store.modelCatalog(model.composer.persistenceOwner ?? .chief, machineID: model.presentedMachineId)
                if let line = ConversationItemPresentation.statusLine(body, turnDuration: nil, backend: catalog.value?.backends.first { $0.id == model.backendKey }) {
                    ConversationItemRow(line: .init(mark: .icon(.model), label: line.words), open: $open).resourceDemand(catalog)
                }
            default:
                let duration = row.item?.turnKey.flatMap(model.turnDuration)
                if let line = ConversationItemPresentation.statusLine(body, turnDuration: duration) {
                    let icon: ConversationItemIconName = if case .icon(let name) = line.mark { name } else { .info }
                    ConversationItemRow(line: .init(mark: .icon(icon), label: line.words), open: $open)
                } else if !row.text.isEmpty {
                    ConversationItemRow(line: .init(mark: .icon(.info), label: row.text), open: $open)
                }
            }
        }
    }

    @ViewBuilder private func itemWithWords(_ line: ConversationItemLine, words: String?, copies: Bool = false) -> some View {
        if let words, !words.isEmpty {
            ConversationItemRow(line: line, turning: !activityUnknown, open: $open, copyText: copies ? { words } : nil) {
                ConversationItemWords { InlineProse(words) }
            }
        } else {
            ConversationItemRow(line: line, open: $open)
        }
    }

    @ViewBuilder private func turnFailed(_ body: ConversationBody) -> some View {
        let failure = ConversationItemPresentation.turnFailure(body.errorSummary, focus: true, savedSessionMissing: body.savedSessionMissing == true)
        let line = ConversationItemLine(mark: .icon(.info), label: "This turn failed", preview: failure.reason, failed: true)
        ConversationItemRow(line: line, open: $open, copyText: failure.detail.map { text in { text } }) {
            VStack(alignment: .leading, spacing: 0) {
                ConversationItemWords(failure.reason)
                if let detail = failure.detail { ConversationItemOutput(text: detail) }
                if let next = failure.next { ConversationItemWords(next) }
                if failure.offersAnotherModel, let chooseModel, !readOnly {
                    Button("Choose another model", action: chooseModel)
                        .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action).frame(minHeight: 44).padding(.leading, 24)
                        .accessibilityIdentifier("conversation-choose-model")
                }
            }
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-turn-failed")
    }

    // MARK: Messages

    @ViewBuilder private var message: some View {
        if let body = row.body, let opener = body.workerStep {
            workerStep(opener)
        } else if let body = row.body, body.kind == "message_to_agent" {
            agentMessage(ConversationItemPresentation.messageSent(body, name: agentName(body.recipient, label: nil)), body: body,
                         failure: ConversationItemPresentation.sentFailureSentence(body.deliveryFailure), principal: body.recipient)
        } else if let body = row.body, let memory = body.memory {
            ConversationItemRow(line: ConversationItemLine(mark: .icon(.regularStaff), status: memory.running ? .running : .done,
                                                           label: memory.label, preview: memory.preview), open: $open) {
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(memory.steps.indices, id: \.self) { index in
                        let step = memory.steps[index]
                        let expanded = openedRows?.isOpen("\(row.id)|memory-\(index)") ?? .constant(false)
                        let icon: ConversationItemIconName = step.label.contains("Look") ? .search :
                            (step.slug != nil || step.label == "Gave it" ? .read : .edit)
                        let line = ConversationItemLine(mark: .icon(icon), status: step.running == true ? .running : .done,
                                                        label: step.label, preview: step.preview, ended: step.ended, failed: step.failed == true)
                        ConversationItemRow(line: line, nested: true, open: expanded) {
                            if let slug = step.slug {
                                if expanded.wrappedValue {
                                    CurrentMemoryPage(slug: slug, api: model.composer.persistenceAPI)
                                }
                            } else if step.label == "Gave it" {
                                VStack(alignment: .leading, spacing: 0) {
                                    ForEach(step.lines.indices, id: \.self) { i in
                                        if i > 0 { Divider() }
                                        Text(verbatim: step.lines[i]).padding(.vertical, 8)
                                    }
                                }
                                .regularStaffScaledFont(size: 13, relativeTo: .footnote)
                                .foregroundStyle(RegularStaffTheme.Item.quiet)
                                .padding(.horizontal, 16)
                            } else {
                                ConversationItemWords {
                                    VStack(alignment: .leading, spacing: 6) {
                                        ForEach(step.lines.indices, id: \.self) { i in
                                            Text(verbatim: (i > 0 ? "• " : "") + step.lines[i])
                                        }
                                        if step.lines.isEmpty { Text(verbatim: step.preview) }
                                    }
                                }
                            }
                        }
                    }
                    if model.lens == .full {
                        ConversationItemRow(line: ConversationItemLine(mark: .icon(.read), label: "Whole text"), nested: true,
                                            open: openedRows?.isOpen("\(row.id)|memory-original") ?? .constant(false)) {
                            ConversationItemWords { piecesWithStrip }
                        }
                    }
                }.padding(.leading, 8).padding(.trailing, 4).padding(.bottom, 8)
            }
            .accessibilityIdentifier("conversation-regular-staff-message")
        } else if let body = row.body, body.isPrompt, !row.own, body.isFromRegularStaff {
            ConversationItemRow(line: ConversationItemPresentation.regularStaffMessage(memoryPages: body.memoryPages), open: $open) {
                ConversationItemWords { piecesWithStrip }
            }
            .accessibilityIdentifier("conversation-regular-staff-message")
        } else if let body = row.body, body.isPrompt, !row.own {
            let line = ConversationItemPresentation.messageReceived(body, name: agentName(body.sender, label: body.senderLabel))
            agentMessage(line, body: body, failure: line.ended == nil ? nil : row.note ?? line.ended, principal: body.sender)
        } else if model.lens == .focus {
            focusMessage
        } else {
            plainMessage
        }
    }

    @ViewBuilder private func workerStep(_ opener: ConversationBody.WorkerStep) -> some View {
        let shown = ConversationItemPresentation.workerStep(opener, lens: model.lens, failed: row.drawnNote != nil)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.decisions.enumerated()), id: \.offset) { index, decision in
                let note = decision.note ?? ""
                // One step can carry several decisions, so each keeps its own open state.
                let line = ConversationItemPresentation.stepDecision(decision)
                ConversationItemRow(line: line,
                                    open: openedRows?.isOpen("\(row.id)|decision-\(index)") ?? .constant(false)) {
                    if note.isEmpty && decision.attachments.isEmpty { ConversationItemWords(line.words) }
                    else { stepWords(note, attachments: decision.attachments) }
                }
                .accessibilityIdentifier("conversation-step-decision")
            }
            if let brief = shown.brief {
                ConversationItemRow(line: ConversationItemPresentation.workerBrief(brief), open: $open, copyText: { brief }) {
                    stepWords(brief, attachments: opener.briefAttachments)
                }
                .accessibilityIdentifier("conversation-worker-brief")
            }
        }
    }

    private func stepWords(_ text: String, attachments: [ConversationBody.Piece]) -> some View {
        ConversationItemWords {
            PicturedMessage(source: .init(pieces: [.init(piece: "text", text: text, fileName: nil)] + attachments, conversationID: model.conversationID, baseURL: store.baseURL),
                            textSize: .compact, inChat: true) { index in
                ConversationFileTile(piece: attachments[index - 1], conversationID: model.conversationID)
            }
        }
    }

    private func ticketTitle(_ id: String) -> String? {
        if let ticket = store.presentation?.ticketsById[id] { return ticket.title }
        if case .title(let title) = model.ticketTitles[id] { return title }
        return nil
    }

    private func ticketLink(_ id: String, proposal: ConversationItemLine? = nil) -> some View {
        let title = ticketTitle(id)
        let deleted = title == nil && model.ticketTitles[id] == .deleted
        let line = proposal ?? ConversationItemPresentation.ticketCreated(title ?? row.text, deleted: deleted)
        return ConversationItemLink(line: line, route: deleted ? nil : .ticket(id))
            .task(id: id) {
                if title == nil { await model.readTicketTitle(id, using: store.resources) }
            }
    }

    private func agentName(_ principal: ConversationBody.Principal?, label: String?) -> String {
        let title: String? = switch principal?.kind {
        case "ticket": principal.flatMap { ticketTitle($0.id) }
        case "manager": principal.flatMap { store.presentation?.managersById[$0.id]?.title }
        default: nil
        }
        return ConversationItemPresentation.agentName(principal, senderLabel: label, title: title)
    }

    private func agentMessage(_ line: ConversationItemLine, body: ConversationBody, failure: String?, principal: ConversationBody.Principal?) -> some View {
        let content = VStack(alignment: .leading, spacing: 8) {
            piecesWithStrip
            if let failure { Text(failure).foregroundStyle(RegularStaffTheme.Item.system) }
        }
        return ConversationItemRow(line: line, open: $open, copyText: { row.text }) {
            ConversationItemWords { content }
        }
        .accessibilityIdentifier("conversation-agent-message")
        .task(id: principal?.kind == "ticket" ? principal?.id : nil) {
            guard principal?.kind == "ticket", let id = principal?.id, ticketTitle(id) == nil,
                  ConversationItemPresentation.nameFromSenderLabel(body.senderLabel ?? "").isEmpty else { return }
            await model.readTicketTitle(id, using: store.resources)
        }
    }

    private var piecesWithStrip: some View {
        VStack(alignment: .leading, spacing: 8) { pieces; strip }
    }
    @ViewBuilder private var pieces: some View {
        if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil {
            Button("Read message") { Task { await model.loadBody(item, using: store.client) } }
                .foregroundStyle(RegularStaffTheme.Item.action)
        } else {
            VStack(alignment: .leading, spacing: 8) { parts(held.parts) }
        }
    }

    private func parts(_ parts: [MessagePictures.Part]) -> some View {
        ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
            switch part {
            case .words(let text): messageText(text)
            case .file(let index): file(index)
            }
        }
    }

    /// In a chat the strip runs to the edge of the screen.
    @ViewBuilder private var strip: some View {
        let pictures = held.pictures
        if !pictures.isEmpty {
            let focus = model.lens == .focus
            PictureStrip(pictures, in: pictureSet, place: .init(bleed: focus ? RegularStaffTheme.Focus.threadInset : 0, trailing: row.own,
                                                                radius: focus ? RegularStaffTheme.Focus.radius : 10),
                         refused: refused, preparing: row.messageID != nil && row.messageID == model.preparingOutgoingID)
                .modifier(OpensPictures(set: pictureSet, pictures: pictures))
        }
    }

    @ViewBuilder private var focusMessage: some View {
        let deferred = row.item.map { $0.body?.reference != nil && model.expandedBodies[$0.key] == nil } ?? false
        let held = held
        let files = held.parts.compactMap { if case .file(let index) = $0 { index } else { nil } }
        let words = deferred || (row.own ? !held.words.isEmpty : !held.parts.isEmpty || held.pictures.isEmpty)
        VStack(alignment: row.own ? .trailing : .leading, spacing: 3) {
            if row.own {
                strip.modifier(mark(signed: !words && files.isEmpty && !held.pictures.isEmpty))
                ForEach(files, id: \.self) { index in
                    FocusWidth {
                        file(index).clipShape(RoundedRectangle(cornerRadius: RegularStaffTheme.Focus.radius, style: .circular))
                            .modifier(RefusedMedia(refused: refused, picture: false, radius: RegularStaffTheme.Focus.radius))
                    }
                    .modifier(mark(signed: !words && index == files.last))
                }
                if row.pieces.isEmpty {
                    ForEach(Array(row.attachments.enumerated()).filter { $0.element.piece != "image" }, id: \.offset) { index, piece in
                        ConversationAttachmentTile(piece: piece)
                            .modifier(RefusedMedia(refused: refused, picture: false, radius: 10))
                            .modifier(mark(signed: !words && index == row.attachments.count - 1))
                    }
                }
            }
            if words {
                FocusBubble(own: row.own, refused: refused, fraction: row.own ? RegularStaffTheme.Focus.width : FocusWidth.fraction(held.words)) {
                    if row.own && !deferred { messageText(held.words) }
                    else { pieces }
                }
                .modifier(mark(signed: true))
            }
            if !row.own, !deferred { strip }
            if let key = row.item?.key, let failure = model.bodyErrors[key] {
                Text(failure.text).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.Item.failure)
            }
            if !row.own, let note = answerNote ?? row.drawnNote {
                Text(note).conversationMetadata().foregroundStyle(RegularStaffTheme.Item.system)
            }
        }
        .frame(maxWidth: .infinity, alignment: row.own ? .trailing : .leading)
    }

    @ViewBuilder private var plainMessage: some View {
        VStack(alignment: .leading, spacing: 8) {
            if row.item?.body?.reference != nil, let item = row.item, model.expandedBodies[item.key] == nil {
                Button("Read message") { Task { await model.loadBody(item, using: store.client) } }
                if let failure = model.bodyErrors[item.key] { Text(failure.text).foregroundStyle(RegularStaffTheme.error).conversationMetadata() }
            } else {
                let held = held, files = row.pieces.isEmpty ? row.attachments.filter { $0.piece != "image" } : []
                if row.own { strip }
                if !files.isEmpty { ConversationAttachmentTray(pieces: files) }
                parts(held.parts)
                if !row.own { strip }
                if row.isArriving, ArrivingReply.words(row.text).hasPage {
                    LiveHTMLSkeleton().frame(height: ChatPage.firstHeight).accessibilityElement().accessibilityLabel("HTML arrives")
                }
            }
            if !row.own, let note = answerNote ?? row.drawnNote {
                RegularStaffSelectableText(note, font: ConversationTypography.metadataFont, color: UIColor(RegularStaffTheme.faint)).frame(minHeight: 28)
            }
        }
        .padding(row.own ? 12 : 0)
        .background(row.own ? RegularStaffTheme.bubble : .clear, in: RoundedRectangle(cornerRadius: 12))
        .overlay {
            if refused { RoundedRectangle(cornerRadius: 12).strokeBorder(RegularStaffTheme.Focus.failureOutline, lineWidth: 1.5) }
        }
        .modifier(mark(signed: true))
    }

    @ViewBuilder private func messageText(_ source: String) -> some View {
        if row.own {
            let sent = ReplyAnswers.split(source)
            VStack(alignment: .leading, spacing: 8) {
                ForEach(sent.tiles.indices, id: \.self) { index in
                    AnswersTile(current: { sent.tiles[index] })
                }
                if !sent.words.isEmpty { markdown(sent.words) }
            }
        } else { markdown(source) }
    }

    private func markdown(_ source: String) -> some View {
        RegularStaffMarkdown(source: source, baseURL: store.baseURL, textSize: .conversation, focus: model.lens == .focus ? (row.own ? .own : .agent) : nil, inChat: true, linkedMedia: row.item?.linkedMedia, livePages: livePages)
    }
    private var livePages: LiveMessagePages? {
        guard !row.own, row.body?.kind == "agent_message", let id = model.conversationID, let sequence = row.item?.sourceSequence else { return nil }
        return LiveMessagePages(pages: model.pages, conversationID: id, sequence: sequence, owner: readOnly ? nil : model.composer.persistenceOwner)
    }
    @ViewBuilder private func file(_ index: Int) -> some View {
        if row.pieces.indices.contains(index) { ConversationFileTile(piece: row.pieces[index], conversationID: model.conversationID) }
    }
}

/// A refused picture is at half strength. It and a refused file have the outline of the bubble.
struct RefusedMedia: ViewModifier {
    let refused: Bool
    let picture: Bool
    let radius: CGFloat
    func body(content: Content) -> some View {
        content.opacity(refused && picture ? 0.5 : 1)
            .overlay {
                if refused { RoundedRectangle(cornerRadius: radius, style: .circular).strokeBorder(RegularStaffTheme.Focus.failureOutline, lineWidth: 1.5) }
            }
    }
}

struct ConversationCopyButton: View {
    let text: String
    @State private var copied = false
    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.6)); copied = false }
        } label: {
            ConversationItemIcon(mark: .icon(copied ? .check : .copy)).foregroundStyle(RegularStaffTheme.Item.quiet)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : "Copy")
    }
}

struct ConversationElapsedLine: View {
    let startedAt: Int64?
    var body: some View {
        if let startedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ConversationStatusLineView(line: .init(mark: .ring, words: "Working for " + WorkedLine.duration(max(0, Int(context.date.timeIntervalSince1970 - Double(startedAt) / 1000)))))
            }
        } else {
            ConversationStatusLineView(line: .init(mark: .ring, words: "Working"))
        }
    }
}

struct ConversationTurnClock: View {
    let model: ConversationModel
    let key: String
    let startedAt: Int64?
    let settled: Bool
    let duration: Double?
    var worked: WorkedLine? = nil
    let activityUnknown: Bool

    private var work: ConversationStatus.BackgroundWork? { model.status?.rest.backgroundWork.flatMap { $0.key == key ? $0 : nil } }
    private var live: Bool { !settled || (model.lastKnownStatus?.activity == .background && work != nil) }
    private var waitingFor: String? {
        guard live, model.lastKnownStatus?.activity == .waitingForYou else { return nil }
        return model.lastKnownStatus?.waitingWords
    }
    var head: ConversationStatusLine {
        ConversationItemPresentation.turnHead(settled: !live, worked: worked ?? WorkedLine(turns: 1, seconds: Int(work?.durationSeconds ?? duration ?? 0)),
                                              activityUnknown: activityUnknown, waitingFor: waitingFor)
    }
    var body: some View {
        if model.lens == .focus && live && !activityUnknown && waitingFor == nil {
            FocusBubble(clock: true) {
                HStack(spacing: 8) {
                    RingSpinner(size: .focus, color: RegularStaffTheme.Item.action).accessibilityHidden(true)
                    ConversationElapsedLabel(prefix: "Working for", startedAt: work?.startedAtUnixMilliseconds ?? startedAt)
                        .font(ConversationTypography.body).foregroundStyle(RegularStaffTheme.Item.system)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        } else if model.lens == .focus && !live {
            Text(head.words).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.Item.system)
                .frame(maxWidth: .infinity, alignment: .center)
        } else if live, !activityUnknown, waitingFor == nil {
            ConversationElapsedLine(startedAt: startedAt)
        } else {
            ConversationStatusLineView(line: head, accent: false)
        }
    }
}

struct ConversationElapsedLabel: View {
    let prefix: String
    let startedAt: Int64?
    var body: some View {
        if let startedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("\(prefix) \(WorkedLine.duration(max(0, Int(context.date.timeIntervalSince1970 - Double(startedAt) / 1000))))")
                    .monospacedDigit()
            }
        } else { Text("Working…") }
    }
}

private struct ConversationManagerRow: View {
    let id: String
    let createdTitle: String
    @Environment(AppStore.self) private var store
    @State private var lookup: ConversationModel.ChatTitle?

    var body: some View {
        let listed = store.presentation?.managersById[id]?.title
        let deleted = listed == nil && lookup == .deleted
        let title: String = if let listed { listed } else if case .title(let name) = lookup { name } else { createdTitle }
        let line = ConversationItemLine(mark: .icon(.agent), label: deleted ? "Manager deleted" : "Manager created", preview: title)
        ConversationItemLink(line: line, route: deleted ? nil : .orchestrator(id))
            .task(id: listed == nil) {
                lookup = nil
                guard listed == nil else { return }
                do {
                    let detail = try await store.resources.read(ManagerResources.detail(id))
                    lookup = .title(detail.title)
                } catch let error as ServerReadFailure where error.status == 404 {
                    lookup = .deleted
                } catch { }
            }
    }
}

private struct CurrentMemoryPage: View {
    private struct Page: Decodable, Sendable { let text: String }
    let slug: String
    let api: APIClient?
    @Environment(AppStore.self) private var store
    @State private var text = "Loading…"

    var body: some View {
        ScrollView {
            RegularStaffMarkdown(source: text, baseURL: store.baseURL, textSize: .conversation, inChat: true)
                .frame(maxWidth: .infinity, alignment: .leading).padding(14)
        }
        .frame(maxHeight: 300)
        .background(RegularStaffTheme.Item.well, in: RoundedRectangle(cornerRadius: 8))
        .padding(6)
        .task(id: slug) {
            let page: Page? = try? await api?.get("/api/memory/current-page", query: [.init(name: "slug", value: slug)])
            text = page.flatMap { $0.text.isEmpty ? nil : $0.text } ?? "This page is unavailable."
        }
    }
}
