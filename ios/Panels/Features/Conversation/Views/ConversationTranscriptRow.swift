import SwiftUI
import UIKit

/// What the reader opened in this thread. A row that leaves the screen loses its cell, so the
/// thread keeps this, and the row comes back as the reader left it.
@MainActor @Observable final class ConversationOpenedRows {
    /// Rows that the reader changed from how they arrive. A key request arrives open, all others closed.
    private var changed: Set<String> = []
    func isOpen(_ row: ConversationRow) -> Binding<Bool> {
        let id = row.id, arrivesOpen = row.presentation == .credential
        return Binding(get: { self.changed.contains(id) != arrivesOpen },
                       set: { if $0 != arrivesOpen { self.changed.insert(id) } else { self.changed.remove(id) } })
    }

    /// Full tool outputs the reader asked for, by the sequence that names each one.
    private(set) var fullOutputs: [Int: String] = [:]
    /// The list row that shows each output, oldest output first.
    @ObservationIgnored private var outputRows: [(sequence: Int, row: String?)] = []
    func keepOutput(_ text: String, sequence: Int, row: String?) {
        outputRows.removeAll { $0.sequence == sequence }
        outputRows.append((sequence, row))
        fullOutputs[sequence] = text
    }
    /// Over the limit, the oldest outputs off screen leave memory. Their rows stay open at the
    /// shortened output. A row on screen keeps its output, so nothing changes size under the reader.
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
    func clear() { changed = []; fullOutputs = [:]; outputRows = [] }
}

extension EnvironmentValues {
    @Entry var conversationOpenedRows: ConversationOpenedRows? = nil
    /// The list row that holds this view: a step's run, or the row itself.
    @Entry var conversationListRow: String? = nil
}

/// The server chooses each row's kind, mode and position. This view gives each one its
/// native form in the conversation items' design: a message, a turn's line, or one item
/// (icon · label · preview) that opens into a card.
struct ConversationTranscriptRow: View {
    let row: ConversationRow
    @Bindable var model: ConversationModel
    let activityUnknown: Bool
    var answerNote: String? = nil
    var readOnly = false
    /// A run’s steps or a subagent’s tasks, drawn inside the open card.
    var steps: [ConversationRow] = []
    /// A step inside a run's card.
    var nested = false
    /// Opens the composer's model choice ("Choose another model").
    var chooseModel: (() -> Void)? = nil
    @Environment(AppStore.self) private var store
    @Environment(\.conversationOpenedRows) private var openedRows
    @Environment(\.conversationListRow) private var listRow
    @Binding var open: Bool
    @State private var progress: String?
    @State private var fullDetailError: String?
    @State private var loadingFullDetail = false
    @State private var toolLine = ConversationToolLineMemo()
    @State private var runLine = ConversationRunLineMemo()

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
                if let body = row.body { ConversationCredentialCard(request: body, drafts: model.credentialDrafts, readOnly: readOnly, threadOpen: $open) }
            case .ticket:
                if let id = row.body?.ticketId { ConversationTicketRow(ticketID: id, createdTitle: row.text, model: model) }
            case .message, .narration:
                if !row.text.isEmpty, row.item?.body?.reference == nil || row.body != nil {
                    message
                        .environment(\.wholeMessageCopy, copyMessage)
                        .contentShape(Rectangle())
                        .gesture(CardHold(excludingLinks: true, present: copyMessage))
                } else { message }
            }
        }
        .font(ConversationTypography.control)
    }

    private func isOpen(_ step: ConversationRow) -> Binding<Bool> { openedRows?.isOpen(step) ?? .constant(false) }
    private func copyMessage() {
        UIPasteboard.general.string = row.text
        Haptics.play(.success)
    }

    // MARK: The turn's line

    @ViewBuilder private var turn: some View {
        if let item = row.item {
            let clock = ConversationTurnClock(model: model, key: item.key, startedAt: item.startedAtUnixMilliseconds,
                                              settled: item.settled == true, duration: item.durationSeconds, activityUnknown: activityUnknown)
            let head = clock.head
            let folded = model.lens == .team && item.settled == true && (item.foldedMessageCount ?? 0) > 0
            Group {
                if folded {
                    // The one place to open what this turn said before its answer.
                    Button { Task { await model.toggleScope(item, using: store.client) } } label: {
                        ConversationStatusLineView(line: .init(mark: head.mark, words: head.words + " · " + ConversationItemPresentation.earlierMessages(item.foldedMessageCount ?? 0)))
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
                ended: run.failed > 0 ? "\(run.failed) failed" : nil)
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
            scopeFooter(item)
        }
    }

    /// While the connection is down the banner gives the reason, and the part reads again on return.
    private func offersRetry(_ failure: ConversationModel.PartFailure) -> Bool { !failure.lost || store.followsChanges }

    @ViewBuilder private func scopeFooter(_ item: ConversationItem) -> some View {
        if row.scopeExpanded, model.scopeHasOlder(item) {
            Button("Earlier work") { Task { await model.loadEarlierScope(item, using: store.client) } }
                .conversationMetadata().foregroundStyle(PanelsTheme.Item.action)
                .frame(minHeight: 44).disabled(row.scopeLoading)
        }
        if let failure = model.bodyErrors[item.key] {
            HStack {
                Text(failure.text).conversationMetadata().foregroundStyle(PanelsTheme.Item.system)
                if offersRetry(failure) {
                    Button("Try again") {
                        Task {
                            if model.scopeHasOlder(item), row.scopeExpanded { await model.loadEarlierScope(item, using: store.client) }
                            else { await model.loadScope(item, using: store.client) }
                        }
                    }.foregroundStyle(PanelsTheme.Item.action).frame(minHeight: 44)
                }
            }.conversationMetadata()
        }
    }

    // MARK: One step

    @ViewBuilder private var tool: some View {
        if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil, row.body == nil || row.body?.kind != "tool_call" {
            // A deferred step: its words load when it is read. Nobody asked for them, so a lost
            // connection says nothing here.
            let failure = model.bodyErrors[item.key]
            ConversationItemRow(line: .init(mark: .icon(.info), label: "Step", preview: failure?.lost == false ? failure?.text ?? "Loading" : "Loading"))
                .task { await model.loadBody(item, using: store.client) }
        } else {
            let call = row.body.map(ConversationToolCall.init) ?? ConversationToolCall(ConversationBody(kind: "tool_call", content: nil, title: row.text, detail: nil, state: nil, ending: nil, errorSummary: nil, refusalDetail: nil, reason: nil, questions: nil))
            let presented = toolLine.line(call)
            let line = ConversationItemLine(mark: presented.mark, status: presented.running ? .running : .done, label: presented.label,
                preview: presented.preview, previewLiteral: presented.previewIsLiteral, ended: presented.ended)
            let shown = toolOutput(presented)
            // A running subagent with nothing to show yet stays closed.
            let opens = !(presented.subagent && presented.running && (shown ?? "").isEmpty) && (shown?.isEmpty == false || presented.previewInFull != nil || row.body?.cappedDetailSequence != nil || row.item?.body?.reference != nil)
            ConversationItemRow(line: line, focusBubble: model.lens == .focus && presented.subagent, turning: !activityUnknown, nested: nested, opens: opens, open: $open,
                                copyText: shown.map { text in { wholeDetail ?? text } }) {
                VStack(alignment: .leading, spacing: 0) {
                    if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil {
                        if let failure = model.bodyErrors[item.key] {
                            ConversationItemWords(failure.text)
                            if offersRetry(failure) {
                                Button("Try again") { Task { await model.loadBody(item, using: store.client) } }
                                    .conversationMetadata().foregroundStyle(PanelsTheme.Item.action).padding(.leading, 24).frame(minHeight: 44)
                            }
                        } else { ConversationItemRing().padding(.leading, 24).padding(.vertical, 8) }
                    } else {
                        if let whole = presented.previewInFull {
                            if presented.previewIsLiteral { ConversationItemOutput(text: whole) }
                            else { InlineProse(whole).textSelection(.enabled) }
                        }
                        if let text = wholeDetail ?? shown, !text.isEmpty { ConversationItemOutput(text: text) }
                        if row.body?.cappedDetailSequence != nil, wholeDetail == nil {
                            Button(loadingFullDetail ? "Reading full output…" : "See full output") { Task { await loadFullDetail() } }
                                .conversationMetadata().foregroundStyle(PanelsTheme.Item.action)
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

    /// What a step opens onto: its own list (to-dos), live progress, or its output. A search
    /// that found nothing opens onto nothing.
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
        if let body = row.body {
            switch body.kind {
            case "background_task_started", "background_task_ended":
                let status = model.lastKnownStatus ?? model.status
                let gone = body.kind == "background_task_started" && body.taskStatus == nil && status != nil
                    && !(status?.backgroundTasks ?? []).contains { $0.taskId == body.taskId }
                ConversationItemRow(line: ConversationItemPresentation.backgroundTask(body, gone: gone),
                                    focusBubble: model.lens == .focus && !nested, turning: !activityUnknown,
                                    nested: nested, opens: !steps.isEmpty, open: $open) {
                    VStack(alignment: .leading, spacing: 0) {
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
            case "system_notice":
                let text = body.noticeText ?? ""
                itemWithWords(ConversationItemPresentation.modelNotice(), words: text, copies: true)
            case "command_reply":
                let reply = body.replyText ?? ""
                ConversationItemRow(line: ConversationItemPresentation.command(row.item.flatMap(model.commandName(answeredBy:))),
                                    open: $open, copyText: { reply }) {
                    ConversationItemOutput(text: reply)
                }
            case "permission_ask", "user_input":
                let line = ConversationItemPresentation.ask(body, current: row.item.map { model.isCurrentRequest(body, rowKey: $0.key) } == true,
                                                            activityUnknown: activityUnknown, machine: machineName)
                let command = body.kind == "permission_ask" ? body.detail?.trimmingCharacters(in: .whitespacesAndNewlines) : nil
                VStack(alignment: .leading, spacing: 0) {
                    if let command, !command.isEmpty {
                        ConversationItemRow(line: line, turning: !activityUnknown, open: $open) {
                            ConversationItemWords(command)
                        }
                    } else {
                        ConversationItemRow(line: line, turning: !activityUnknown)
                    }
                    if let words = ConversationItemPresentation.askRecord(body, machine: machineName) {
                        InlineProse(words).font(ConversationTypography.body).conversationNote()
                    }
                }
                .accessibilityIdentifier("conversation-ask")
            case "turn_ended" where body.ending == "failed":
                turnFailed(body)
            case "proposal_filed", "proposal_decided":
                ConversationItemRow(line: ConversationItemPresentation.proposal(body), link: body.ticketId.map { AppRoute.ticket($0) })
                    .accessibilityIdentifier("conversation-proposal")
            case "model_changed":
                let catalog = store.modelCatalog(model.persistenceOwner ?? .chief, machineID: model.presentedMachineId)
                if let line = ConversationItemPresentation.statusLine(body, turnDuration: nil, backend: catalog.value?.backends.first { $0.id == model.backendKey }) {
                    ConversationStatusLineView(line: line, turning: !activityUnknown).resourceDemand(catalog)
                }
            default:
                let duration = row.item?.turnKey.flatMap(model.turnDuration)
                if let line = ConversationItemPresentation.statusLine(body, turnDuration: duration) {
                    ConversationStatusLineView(line: line, turning: !activityUnknown)
                } else if !row.text.isEmpty {
                    ConversationStatusLineView(line: .init(mark: nil, words: row.text))
                }
            }
        }
    }

    @ViewBuilder private func itemWithWords(_ line: ConversationItemLine, words: String?, copies: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let words, !words.isEmpty {
                ConversationItemRow(line: line, turning: !activityUnknown, copyText: copies ? { words } : nil)
                InlineProse(words).conversationNote()
            } else {
                ConversationItemRow(line: line, turning: !activityUnknown)
            }
        }
    }

    /// "This turn failed · <reason>" in the failure's red. The line opens onto the backend's
    /// own words, and Choose another model stands under it when that is the next step.
    @ViewBuilder private func turnFailed(_ body: ConversationBody) -> some View {
        let focus = model.lens == .focus
        let failure = ConversationItemPresentation.turnFailure(body.errorSummary, focus: focus, savedSessionMissing: body.savedSessionMissing == true)
        VStack(alignment: focus ? .center : .leading, spacing: 4) {
            let words = HStack(alignment: .firstTextBaseline, spacing: focus ? 6 : 8) {
                Circle().fill(PanelsTheme.Item.failure).frame(width: 6, height: 6).frame(width: focus ? 6 : PanelsTheme.Item.slot)
                    .alignmentGuide(.firstTextBaseline) { $0[VerticalAlignment.center] + 4 }
                Text("This turn failed · " + failure.reason)
                    .multilineTextAlignment(focus ? .center : .leading)
                    .frame(maxWidth: focus ? nil : .infinity, alignment: .leading)
                if focus && failure.detail != nil {
                    Image(systemName: "chevron.down").rotationEffect(.degrees(open ? 180 : 0))
                }
            }
            .foregroundStyle(focus ? PanelsTheme.Item.failure : PanelsTheme.Item.danger)
            .panelsScaledFont(size: focus ? PanelsTheme.Item.captionSize : PanelsTheme.Item.metaSize, relativeTo: .footnote)
            if let detail = failure.detail {
                ConversationFailedCard(open: $open, detail: detail, focus: focus) { words }
            } else {
                words.accessibilityElement(children: .combine)
            }
            if failure.offersAnotherModel, let chooseModel, !readOnly {
                Button("Choose another model", action: chooseModel)
                    .panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
                    .foregroundStyle(PanelsTheme.Item.action).frame(minHeight: 32).padding(.leading, 24)
                    .accessibilityIdentifier("conversation-choose-model")
            }
        }
        .frame(maxWidth: focus ? .infinity : nil)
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
        } else if let body = row.body, body.isPrompt, !row.own, body.isFromPanels {
            VStack(alignment: .leading, spacing: 0) {
                ConversationItemRow(line: ConversationItemPresentation.panelsMessage())
                pieces.conversationNote()
            }
            .accessibilityIdentifier("conversation-panels-message")
        } else if let body = row.body, body.isPrompt, !row.own {
            let line = ConversationItemPresentation.messageReceived(body, name: agentName(body.sender, label: body.senderLabel))
            agentMessage(line, body: body, failure: line.ended == nil ? nil : row.drawnNote, principal: body.sender)
        } else if model.lens == .focus {
            focusMessage
        } else {
            plainMessage
        }
    }

    /// A Worker step opener: each decision as its own line with its note under it, then the
    /// Worker brief folded behind one line. A failed step keeps all decisions in Focus.
    @ViewBuilder private func workerStep(_ opener: ConversationBody.WorkerStep) -> some View {
        let shown = ConversationItemPresentation.workerStep(opener, lens: model.lens, failed: row.drawnNote != nil)
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.decisions.enumerated()), id: \.offset) { _, decision in
                ConversationItemRow(line: ConversationItemPresentation.stepDecision(decision))
                    .accessibilityIdentifier("conversation-step-decision")
                let note = decision.note.flatMap { $0.isEmpty ? nil : ConversationBody.Piece(piece: "text", text: $0, fileName: nil) }
                let said = (note.map { [$0] } ?? []) + decision.attachments
                if !said.isEmpty {
                    VStack(alignment: .leading, spacing: 8) {
                        ForEach(Array(said.enumerated()), id: \.offset) { _, piece in
                            if piece.piece == "text" { markdown(piece.text ?? "") }
                            else { ConversationMediaTile(.attached(piece, conversationID: model.conversationID)) }
                        }
                    }
                    .conversationNote()
                    .accessibilityIdentifier("conversation-step-decision-note")
                }
            }
            if let brief = shown.brief {
                ConversationItemRow(line: ConversationItemPresentation.workerBrief(brief), open: $open, copyText: { brief }) {
                    ConversationItemWords {
                        VStack(alignment: .leading, spacing: 8) {
                            if !brief.isEmpty { PanelsMarkdown(source: brief, baseURL: store.baseURL, textSize: .compact, chatMedia: true) }
                            ForEach(Array(opener.briefAttachments.enumerated()), id: \.offset) { _, piece in
                                ConversationMediaTile(.attached(piece, conversationID: model.conversationID))
                            }
                        }
                    }
                }
                .accessibilityIdentifier("conversation-worker-brief")
            }
        }
    }

    /// A Ticket's title: the navigation's copy, else the one this conversation read.
    private func ticketTitle(_ id: String) -> String? {
        if let ticket = store.presentation?.ticketsById[id] { return ticket.title }
        if case .title(let title) = model.ticketTitles[id] { return title }
        return nil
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
            pieces
            if let failure { Text(failure).foregroundStyle(PanelsTheme.Item.system) }
        }
        return VStack(alignment: .leading, spacing: 0) {
            if model.lens == .full {
                ConversationItemRow(line: line, open: $open) {
                    ConversationItemWords { content }
                }
            } else {
                ConversationItemRow(line: line)
                content.conversationNote()
            }
        }
        .accessibilityIdentifier("conversation-agent-message")
        .task(id: principal?.kind == "ticket" ? principal?.id : nil) {
            // Only when neither the navigation nor the sender label names the Ticket.
            guard principal?.kind == "ticket", let id = principal?.id, ticketTitle(id) == nil,
                  ConversationItemPresentation.nameFromSenderLabel(body.senderLabel ?? "").isEmpty else { return }
            await model.readTicketTitle(id, using: store.resources)
        }
    }

    /// The message's own words and pictures.
    @ViewBuilder private var pieces: some View {
        if let item = row.item, item.body?.reference != nil, model.expandedBodies[item.key] == nil {
            Button("Read message") { Task { await model.loadBody(item, using: store.client) } }
                .foregroundStyle(PanelsTheme.Item.action)
        } else {
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(row.pieces.enumerated()), id: \.offset) { index, piece in
                    if piece.piece == "text" {
                        markdown(piece.text ?? "")
                    } else {
                        media(piece, index: row.pieces[..<index].filter { $0.piece != "text" }.count)
                    }
                }
                if row.pieces.isEmpty, !row.text.isEmpty { markdown(row.text) }
            }
        }
    }

    @ViewBuilder private var focusMessage: some View {
        let failed = row.drawnNote.map { ConversationItemPresentation.undeliveredLine($0).failed } ?? false
        let deferred = row.item.map { $0.body?.reference != nil && model.expandedBodies[$0.key] == nil } ?? false
        VStack(alignment: row.own ? .trailing : .leading, spacing: 3) {
            if row.own {
                ForEach(Array(row.pieces.filter { $0.piece != "text" }.enumerated()), id: \.offset) { index, piece in
                    FocusWidth {
                        media(piece, index: index)
                            .frame(maxWidth: piece.isImage ? PanelsTheme.Focus.pictureWidth : .infinity)
                            .clipShape(RoundedRectangle(cornerRadius: PanelsTheme.Focus.radius, style: .circular))
                    }
                }
                if row.pieces.isEmpty {
                    ForEach(Array(row.attachments.enumerated()), id: \.offset) { _, piece in
                        ConversationAttachmentTile(piece: piece, preparing: row.retryID != nil && row.retryID == model.preparingOutgoingID,
                                                   focusPicture: true)
                    }
                }
            }
            if !row.own || !row.text.isEmpty || deferred {
                FocusBubble(own: row.own, failed: failed) {
                    if row.own && !deferred { markdown(row.text) }
                    else { pieces }
                }
            }
            if let key = row.item?.key, let failure = model.bodyErrors[key] {
                Text(failure.text).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Item.failure)
            }
            if !row.own, let note = answerNote ?? row.drawnNote {
                Text(note).conversationMetadata().foregroundStyle(PanelsTheme.Item.system)
            }
        }
        .frame(maxWidth: .infinity, alignment: row.own ? .trailing : .leading)
    }

    @ViewBuilder private var plainMessage: some View {
        VStack(alignment: .leading, spacing: 8) {
            if row.item?.body?.reference != nil, let item = row.item, model.expandedBodies[item.key] == nil {
                Button("Read message") { Task { await model.loadBody(item, using: store.client) } }
                if let failure = model.bodyErrors[item.key] { Text(failure.text).foregroundStyle(PanelsTheme.error).conversationMetadata() }
            } else if !row.pieces.isEmpty {
                if row.own {
                    ForEach(Array(row.pieces.enumerated()).filter { $0.element.piece != "text" }, id: \.offset) { index, piece in
                        media(piece, index: row.pieces[..<index].filter { $0.piece != "text" }.count)
                    }
                    ForEach(Array(row.pieces.enumerated()).filter { $0.element.piece == "text" }, id: \.offset) { _, piece in
                        markdown(piece.text ?? "")
                    }
                } else {
                    ForEach(Array(row.pieces.enumerated()), id: \.offset) { index, piece in
                        if piece.piece == "text" { markdown(piece.text ?? "") }
                        else { media(piece, index: row.pieces[..<index].filter { $0.piece != "text" }.count) }
                    }
                }
            } else {
                if !row.attachments.isEmpty {
                    ConversationAttachmentTray(pieces: row.attachments, preparing: row.retryID == model.preparingOutgoingID && model.preparingOutgoingID != nil)
                }
                if !row.text.isEmpty { markdown(row.text) }
            }
            if !row.own, let note = answerNote ?? row.drawnNote {
                PanelsSelectableText(note, font: ConversationTypography.metadataFont, color: UIColor(PanelsTheme.faint)).frame(minHeight: 28)
            }
        }
        .opacity(row.presentation == .narration ? 0.75 : 1)
        .padding(row.own ? 12 : 0)
        .background(row.own ? PanelsTheme.bubble : .clear, in: RoundedRectangle(cornerRadius: 12))
    }

    private func markdown(_ source: String) -> some View {
        PanelsMarkdown(source: source, baseURL: store.baseURL, textSize: .conversation, focus: model.lens == .focus ? (row.own ? .own : .agent) : nil, chatMedia: true, linkedMedia: row.item?.linkedMedia)
    }
    private func media(_ piece: ConversationBody.Piece, index: Int) -> some View {
        ConversationMediaTile(.attached(piece, conversationID: model.conversationID,
                                        sent: row.attachments.indices.contains(index) ? row.attachments[index] : nil),
                              nearbyOnly: model.lens == .focus && !row.own)
    }
}

/// A failed turn expands in place to include the backend’s words.
private struct ConversationFailedCard<Words: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Binding var open: Bool
    @ScaledMetric(relativeTo: .footnote) private var outputSize = PanelsTheme.Item.outputSize
    let detail: String
    var focus: Bool
    @ViewBuilder var words: () -> Words
    var body: some View {
        VStack(alignment: focus ? .center : .leading, spacing: focus ? 8 : 0) {
            Button {
                if focus { withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { open.toggle() } }
                else { open.toggle() }
            } label: { words().frame(minHeight: focus ? 24 : 32).contentShape(Rectangle()) }
                .buttonStyle(ConversationItemPressStyle())
                .accessibilityElement(children: .combine)
                .accessibilityValue(open ? "Expanded" : "Collapsed")
            if open && focus {
                PanelsSelectableText(detail, font: .monospacedSystemFont(ofSize: outputSize, weight: .regular), color: UIColor(PanelsTheme.Item.system), lineSpacing: 4)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12).padding(.vertical, 10)
                    .transition(.opacity)
            } else if open {
                ConversationItemOutput(text: detail)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .transition(.opacity)
            }
        }
        .padding(.horizontal, 8)
        .background(open ? PanelsTheme.Item.well : .clear, in: RoundedRectangle(cornerRadius: PanelsTheme.Item.radius))
        .overlay(alignment: .topTrailing) {
            if open && !focus { ConversationCopyButton(text: detail) }
        }
        .padding(.horizontal, -8)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: open)
    }
}

/// The copy button of an open card: 32 points on touch, a check after a copy.
struct ConversationCopyButton: View {
    let text: String
    @State private var copied = false
    var body: some View {
        Button {
            UIPasteboard.general.string = text
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.6)); copied = false }
        } label: {
            ConversationItemIcon(mark: .icon(copied ? .check : .copy)).foregroundStyle(PanelsTheme.Item.quiet)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : "Copy")
    }
}

/// "Working for 2m 14s" with the ring, counting from the moment the prompt landed.
struct ConversationElapsedLine: View {
    let startedAt: Int64?
    var body: some View {
        if let startedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                ConversationStatusLineView(line: .init(mark: .ring, words: "Working for " + ConversationItemPresentation.duration(max(0, Int(context.date.timeIntervalSince1970 - Double(startedAt) / 1000)))))
            }
        } else {
            ConversationStatusLineView(line: .init(mark: .ring, words: "Working"))
        }
    }
}

/// A turn's clock: "Working for 2m 14s" with the ring while the turn runs, or while its
/// background work runs after the turn ended (the server's backgroundWork); then "Worked
/// for 7m", from the work's own duration when the server gives one.
struct ConversationTurnClock: View {
    let model: ConversationModel
    let key: String
    let startedAt: Int64?
    let settled: Bool
    let duration: Double?
    let activityUnknown: Bool

    private var work: ConversationStatus.BackgroundWork? { model.status?.rest.backgroundWork.flatMap { $0.key == key ? $0 : nil } }
    private var live: Bool { !settled || (model.lastKnownStatus?.activity == .background && work != nil) }
    private var waitingFor: String? {
        guard live, model.lastKnownStatus?.activity == .waitingForYou else { return nil }
        return model.lastKnownStatus?.waitingWords
    }
    var head: ConversationStatusLine {
        ConversationItemPresentation.turnHead(settled: !live, durationSeconds: work?.durationSeconds ?? duration,
                                              activityUnknown: activityUnknown, waitingFor: waitingFor)
    }
    var body: some View {
        if model.lens == .focus && live && !activityUnknown && waitingFor == nil {
            FocusBubble(clock: true) {
                HStack(spacing: 8) {
                    RingSpinner(size: .focus, color: PanelsTheme.Item.action).accessibilityHidden(true)
                    ConversationElapsedLabel(prefix: "Working for", startedAt: work?.startedAtUnixMilliseconds ?? startedAt)
                        .font(ConversationTypography.control).foregroundStyle(PanelsTheme.Item.system)
                }
            }.frame(maxWidth: .infinity, alignment: .leading)
        } else if model.lens == .focus && !live {
            Text(head.words).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Item.system)
                .frame(maxWidth: .infinity, alignment: .center)
        } else if live, !activityUnknown, waitingFor == nil {
            // Counts from the moment the prompt landed.
            ConversationElapsedLine(startedAt: startedAt)
        } else {
            ConversationStatusLineView(line: head, accent: false)
        }
    }
}

/// A timed native label stays truthful when the server supplies no start time.
struct ConversationElapsedLabel: View {
    let prefix: String
    let startedAt: Int64?
    var body: some View {
        if let startedAt {
            TimelineView(.periodic(from: .now, by: 1)) { context in
                Text("\(prefix) \(ConversationItemPresentation.duration(max(0, Int(context.date.timeIntervalSince1970 - Double(startedAt) / 1000))))")
                    .monospacedDigit()
            }
        } else { Text("Working…") }
    }
}

/// A Ticket the agent created in this chat: "Ticket created" and its title, one item that
/// opens the Ticket. The row records the title from the creation, and the read of the Ticket
/// gives its title now. A deleted Ticket keeps the recorded title and does not open.
private struct ConversationTicketRow: View {
    let ticketID: String
    let createdTitle: String
    let model: ConversationModel
    @Environment(AppStore.self) private var store

    var body: some View {
        // The navigation's Ticket answers at once; else the conversation reads it once.
        let listed = store.presentation?.ticketsById[ticketID]?.title
        let read = model.ticketTitles[ticketID]
        let deleted = listed == nil && read == .deleted
        let current: String? = if let listed { listed } else if case .title(let title) = read { title } else { nil }
        ConversationItemRow(line: ConversationItemPresentation.ticketCreated(deleted ? createdTitle : current ?? createdTitle, deleted: deleted),
                            focusBubble: model.lens == .focus, link: deleted ? nil : AppRoute.ticket(ticketID))
            .accessibilityIdentifier("conversation-ticket-created")
            .task(id: ticketID) {
                // The recorded title names the Ticket until the read answers.
                guard listed == nil else { return }
                await model.readTicketTitle(ticketID, using: store.resources)
            }
    }
}
