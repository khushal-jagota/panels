import SwiftUI
import UIKit

/// Observe visibility separately so scrolling does not rebuild the thread.
private struct VisibleConversationRows: View {
    let scroll: ConversationThreadScroll
    let model: ConversationModel
    let openedRows: ConversationOpenedRows

    var body: some View {
        Color.clear.onChange(of: scroll.visibleRowIDs) { _, ids in
            model.setVisibleRows(ids)
            openedRows.trimOutputs(visible: ids)
        }
    }
}

/// Latest, apart from the thread: it reads the scroll state, so its changes redraw only this
/// button and not every row.
private struct ConversationLatestButton: View {
    let scroll: ConversationThreadScroll
    let model: ConversationModel
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// Latest and the User's own send: the newest page if the reader is in older history, and the end.
    static func returnToLatest(scroll: ConversationThreadScroll, model: ConversationModel, client: APIClient, animated: Bool) {
        Task {
            if model.hasNewerHistory || model.waitingForTrim { await model.returnToLatest(using: client) }
        }
        scroll.returnToLatest(animated: animated)
    }
    /// Loaded once, before the first drag crosses the Latest threshold.
    private static let arrow = UIImage(systemName: "arrow.down").map { Image(uiImage: $0).renderingMode(.template) }

    var body: some View {
        ZStack {
            if !scroll.editsField && (scroll.showLatest || model.hasNewerHistory || model.showDeferredLatest) {
                Button {
                    ConversationLatestButton.returnToLatest(scroll: scroll, model: model, client: store.client, animated: !reduceMotion)
                } label: {
                    HStack(spacing: 6) {
                        if scroll.hasNewOutput {
                            Circle().fill(RegularStaffTheme.accent).frame(width: 6, height: 6)
                        }
                        Text("Latest")
                        Self.arrow
                    }
                    .font(ConversationTypography.body)
                    .foregroundStyle(RegularStaffTheme.text)
                    .padding(.horizontal, 14).frame(height: 44)
                    .background(RegularStaffTheme.raised, in: Capsule())
                    .overlay(Capsule().stroke(RegularStaffTheme.border))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Latest")
                .accessibilityValue(scroll.hasNewOutput ? "New output" : "")
                .accessibilityHint("Scroll to the latest message")
                .padding(.trailing, 16).padding(.bottom, 16)
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: scroll.showLatest && !scroll.editsField)
    }
}

/// One entry of the thread list, with everything its cell draws that the model does not
/// update by itself. An entry that compares unequal redraws its cell.
private struct ThreadEntry: Identifiable, Equatable {
    enum Content: Equatable {
        case diagnosticsExpired
        case earlier(loading: Bool)
        case loading(failed: Bool)
        /// The short break between two replies in one turn, above the second one.
        case divider
        /// Team keeps a hidden turn's clock above its first task; Focus keeps it at the end.
        case workHead(ConversationStatus.BackgroundWork, activityUnknown: Bool)
        case row(ConversationRow, steps: [ConversationRow],
                 activityUnknown: Bool, note: String?, handoff: String?, readOnly: Bool, lens: ConversationLens)
        case stopped
    }
    let id: String
    /// The space above the row. The list lays it out between rows, so a row's top is where its
    /// content starts and a new neighbor above does not move the content.
    var gap: CGFloat = 0
    /// Under the last message that waits for the connection or sends a file.
    var wait: String? = nil
    let content: Content
    /// The layout that the row and its steps come from.
    var layout: ConversationThreadLayout? = nil

    /// Two entries of one layout have the same row, so their long text needs no comparison.
    static func == (old: Self, new: Self) -> Bool {
        guard old.id == new.id, old.gap == new.gap, old.wait == new.wait else { return false }
        if let layout = old.layout, layout === new.layout,
           case .row(_, _, let oldUnknown, let oldNote, let oldHandoff, let oldReadOnly, let oldLens) = old.content,
           case .row(_, _, let unknown, let note, let handoff, let readOnly, let lens) = new.content {
            return oldUnknown == unknown && oldNote == note && oldHandoff == handoff && oldReadOnly == readOnly && oldLens == lens
        }
        return old.content == new.content
    }
}

struct ConversationThread: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    var readOnly = false
    var active = false
    /// The width before the thread measures its own.
    var pageWidth: CGFloat = 0
    /// How far the thread is scrolled from its top, up to the top fade's depth.
    @Binding var scrolledFromTop: CGFloat
    @State private var threadWidth: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var replyScale: CGFloat = 1
    @State private var clockSize = FocusClockSize()
    @State private var appeared = false
    /// A transcript that arrives within a second opens with no loading line.
    @State private var loadingLineDue = false
    @State private var choosingModel = false
    @State private var olderRead: Task<Void, Never>?
    @State private var scroll = ConversationThreadScroll()
    @State var openedRows = ConversationOpenedRows()
    @State private var filedProposals = FiledProposalDecisions()
    /// A lost connection keeps the last status, as the dock does; the banner says what is wrong.
    private var activityUnknown: Bool {
        model.lastKnownStatus == nil || (model.error != nil && store.followsChanges) || TicketMachine.conversationActivityUnknown(model.machineLocale, owner: owner, health: store.executorHealth(model.presentedMachineId))
    }
    private var reading: Bool { active && appeared && !store.contentCovered }
    /// The User's newest messages, and which of them were refused.
    private var refusals: [String: Bool] {
        Dictionary(model.rows.suffix(20).filter(\.own).map { ($0.id, $0.undelivered?.unconfirmed == false) }) { _, last in last }
    }
    private var readBoundary: ConversationReadBoundary? { model.openReadBoundary(active: reading) }
    @Environment(AppStore.self) private var store
    @Environment(PageFrame.self) private var frame: PageFrame?
    @Environment(\.conversationModels) private var conversationModels
    @Environment(\.screenTextEntry) private var textEntry
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private func note(_ row: ConversationRow) -> String? {
        guard let item = row.item, let body = model.expandedBodies[item.key] ?? item.body?.value else { return row.drawnNote }
        guard let generic = body.answerSentence else { return row.drawnNote }
        let name = store.machines.first { $0.machineId == model.presentedMachineId }?.name
        guard let specific = body.answerSentence(machineName: name) else { return row.drawnNote }
        return row.drawnNote?.replacingOccurrences(of: generic, with: specific) ?? specific
    }
    private func workHead(_ turn: ConversationStatus.BackgroundWork, activityUnknown: Bool) -> some View {
        ConversationTurnClock(model: model, key: turn.key, startedAt: turn.startedAtUnixMilliseconds,
                              settled: true, duration: nil, activityUnknown: activityUnknown)
            .padding(.bottom, 16)
    }

    var body: some View {
        let current = model.threadLayout
        let request = FocusReplyLayouts.Request(sources: current.replySources(model.conversationID, baseURL: store.baseURL), baseURL: store.baseURL,
                                                conversationID: model.conversationID,
                                                width: threadWidth > 0 ? threadWidth : pageWidth, scale: replyScale)
        // The model keeps them, so a chat that opens again has them at once.
        let replies = model.focusReplies
        let layout = replies.display(current, for: request)
        // The rows and Earlier messages arrive together: until the replies are measured the
        // list is empty, and then it opens at the newest line.
        thread(layout.shown.isEmpty && !current.shown.isEmpty ? [] : entries(layout))
        .environment(\.focusDocuments, replies.documents)
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { threadWidth = $0 }
        .onChange(of: model.projectionBuildCount) { _, _ in
            if model.lens == .focus, model.focusReplies.ready(for: request) { model.focusReplies.previous = current }
        }
        .task(id: request) {
            guard model.lens == .focus else { model.focusReplies = FocusReplyLayouts(); return }
            if let result = await model.focusReplies.prepare(request, layout: current), !Task.isCancelled {
                model.focusReplies = result
            }
        }
        .modifier(ProseLinkNavigation(dock: .conversation(owner)))
        // Leaving the app, or a page over the chat, removes no view, so `reading` stops the reads.
        .task(id: "\(model.openingWindow)|\(reading)") { if reading { await model.loadOpening(using: store.client) } }
        .task(id: model.conversationID) {
            loadingLineDue = false
            do { try await Task.sleep(for: .seconds(1)); loadingLineDue = true } catch {}
        }
    }

    private func entries(_ layout: ConversationThreadLayout) -> [ThreadEntry] {
        let unknown = activityUnknown
        var entries: [ThreadEntry] = []
        if (model.lastKnownStatus ?? model.status)?.diagnosticsExpired == true { entries.append(.init(id: "~diagnostics", content: .diagnosticsExpired)) }
        if model.older != nil { entries.append(.init(id: "~earlier", content: .earlier(loading: model.loadingOlder))) }
        // Until the server's rows arrive, the chat says so. It never passes off the
        // phone's own unsent messages as the whole conversation.
        if model.items.isEmpty, model.transcriptReadFailed || (model.transcriptLoading && loadingLineDue) {
            entries.append(.init(id: "~loading", content: .loading(failed: model.transcriptReadFailed)))
        }
        let hidden = model.hiddenWorkTurn
        let firstWorkRow = hidden.flatMap { turn in layout.shown.first { $0.item?.turnKey == turn.key }?.id }
        let wait = waitLine(layout.shown)
        let requestShown = !unknown && model.showsWaitingRequest(in: layout.shown)
        for row in layout {
            if requestShown, row.presentation == .turn, row.item?.settled != true { continue }
            if model.lens != .focus, let turn = hidden, row.id == firstWorkRow {
                entries.append(.init(id: "~head|" + row.id, gap: layout.gapAbove[row.id] ?? 0, content: .workHead(turn, activityUnknown: unknown)))
            }
            // Status changes on a reconnect. Only rows that show activity
            // need to redraw when the connection changes.
            let showsActivity = row.presentation == .turn || row.presentation == .tool
                || row.presentation == .system || row.presentation == .workGroup
            // The divider is not part of the row, so the row's top is where its words start.
            if row.breakBefore { entries.append(.init(id: "~break|" + row.id, gap: layout.gapAbove[row.id] ?? 0, content: .divider)) }
            entries.append(.init(id: row.id, gap: row.breakBefore ? ConversationThreadLayout.contentSpacing : layout.gapAbove[row.id] ?? 0,
                                 wait: wait?.row == row.id ? wait?.words : nil, content: .row(
                row, steps: layout.steps[row.id] ?? [],
                activityUnknown: showsActivity && unknown,
                note: note(row), handoff: reduceMotion ? nil : layout.bubbleTurn[row.id], readOnly: readOnly, lens: model.lens), layout: layout))
        }
        if model.status?.stoppedWithoutEnding == true, !model.rows.contains(where: { $0.body?.kind == "turn_stopped" }) {
            entries.append(.init(id: "~stopped", gap: 16, content: .stopped))
        }
        if let turn = hidden, model.lens == .focus || firstWorkRow == nil {
            entries.append(.init(id: "~tail|" + turn.key, gap: 16, content: .workHead(turn, activityUnknown: unknown)))
        }
        return entries
    }

    private func waitLine(_ rows: [ConversationRow]) -> (row: String, words: String)? {
        if let wait = ConnectionWait(store.serverConnection.banner) {
            return rows.last { $0.saved?.state == PendingWork.State.waiting.rawValue && $0.undelivered == nil && $0.saved?.possiblyArrived == false }
                .map { ($0.id, wait.line) }
        }
        return rows.last(where: \.sendingFile).map { ($0.id, "Sending…") }
    }

    @ViewBuilder private func cell(_ entry: ThreadEntry) -> some View {
        Group {
            switch entry.content {
            case .diagnosticsExpired:
                ConversationItemRow(line: .init(mark: .icon(.info), label: "Some diagnostic history expired."), open: openedRows.isOpen(entry.id))
                    .padding(.bottom, 16).accessibilityIdentifier("conversation-diagnostics-expired")
            case .earlier(let loading):
                Button("Earlier messages") { olderRead = Task { await model.loadOlder(using: store.client) } }
                    .conversationMetadata().foregroundStyle(RegularStaffTheme.Item.action)
                    .disabled(loading).frame(maxWidth: .infinity, minHeight: 44).padding(.bottom, 16)
            case .loading(let failed):
                ConversationStatusLineView(line: .init(mark: .icon(.info), words: failed ? "Messages did not load. The app tries again." : "Loading messages"))
                    .padding(.bottom, 16)
                    .accessibilityIdentifier("conversation-transcript-loading")
            case .divider:
                Rectangle().fill(RegularStaffTheme.muted).frame(width: 28, height: 2)
                    .padding(.top, 4)
                    .frame(height: ConversationThreadLayout.dividerHeight, alignment: .top)
                    .accessibilityHidden(true)
            case .workHead(let turn, let unknown):
                workHead(turn, activityUnknown: unknown)
            case .row(let row, let steps, let unknown, let note, let handoff, _, _):
                threadRow(row, steps: steps, activityUnknown: unknown, note: note, wait: entry.wait)
                    .environment(\.focusHandoff, handoff.map { FocusHandoff(turn: $0, clock: clockSize) })
            case .stopped:
                ConversationItemRow(line: .init(mark: .icon(.stop), label: "Stopped before it finished"), open: openedRows.isOpen(entry.id))
                    .accessibilityIdentifier("conversation-stopped-without-ending")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, model.lens == .focus ? RegularStaffTheme.Focus.threadInset : 20)
        .font(ConversationTypography.body)
        .foregroundStyle(RegularStaffTheme.text)
        .tint(RegularStaffTheme.accent)
        // Every row that opens is a button in the thread. Each tells the thread before it acts.
        .buttonStyle(ConversationThreadButtonStyle())
        .environment(\.conversationRowTap, ConversationRowTap { scroll.tap() })
        .environment(\.conversationOpenedRows, openedRows)
        .environment(filedProposals)
        .environment(\.conversationListRow, entry.id)
    }

    private func thread(_ entries: [ThreadEntry]) -> some View {
        let focus = model.lens == .focus
        return ConversationThreadList(
            entries: entries, scroll: scroll, bottomAligned: focus,
            animatesInserts: focus && !reduceMotion && appeared,
            topInset: ConversationTopFade.tail, bottomInset: focus ? 12 : 32,
            rises: { entry in if case .row(let row, _, _, _, _, _, _) = entry.content { row.own } else { false } },
            appearsAtOnce: { entry in
                guard case .row(let row, _, _, _, let handoff, _, _) = entry.content, row.presentation == .message else { return false }
                return handoff != nil && handoff == clockSize.turn
            },
            gap: \.gap,
            holdsPlace: { entry in
                switch entry.content {
                case .diagnosticsExpired, .earlier, .loading, .divider: false
                default: true
                }
            },
            moving: { model.setThreadMoving($0) },
            dragStarted: { model.dragStarted() },
            scrolledFromTop: { scrolledFromTop = $0 },
            endEditing: { textEntry?.endEditing() },
            drawing: [AnyHashable(model.lens), AnyHashable(model.focusReplies.measuredFor)],
            place: conversationModels?.place(for: owner), takesOver: frame?.turning == true,
            cell: cell)
            // Messages scroll under the bar and fade into the page there.
            .ignoresSafeArea(.container, edges: .top)
            .sheet(isPresented: $choosingModel) { ConversationModelSheet(model: model, owner: owner) }
            .background { VisibleConversationRows(scroll: scroll, model: model, openedRows: openedRows) }
            .background { FiledProposalDecisionHosts(model: model, openedRows: openedRows, decisions: filedProposals) }
            .onAppear { appeared = true }
            .onDisappear {
                appeared = false
                olderRead?.cancel()
                scroll.visibleRowIDs = []
                model.setVisibleRows([])
                model.setThreadMoving(false)
                model.pages.close()
                model.credentialDrafts.clearSecrets()
                Task { await model.leaveOpenChat() }
            }
            .onChange(of: model.showDeferredLatest) { _, delayed in
                if delayed && appeared && !scroll.moving && scroll.policy.shouldFollowContent {
                    model.resumeWindowIfReady(followingLatest: true)
                }
            }
            .onChange(of: model.conversationID) { _, _ in
                model.setThreadMoving(false)
                olderRead?.cancel()
                openedRows.clear()
                scroll.reset()
                Task { await model.leaveOpenChat() }
            }
            .task(id: readBoundary) { await model.acknowledgeOpenChat(active: reading, using: store.client) }
            .onChange(of: reading) { _, reading in if !reading { olderRead?.cancel(); Task { await model.leaveOpenChat() } } }
            // The User's own send brings them to the end, wherever they were reading (F8).
            .onChange(of: model.ownSends) { _, _ in
                ConversationLatestButton.returnToLatest(scroll: scroll, model: model, client: store.client, animated: !reduceMotion)
            }
            .onChange(of: refusals) { old, new in
                if active, new.contains(where: { $0.value && old[$0.key] == false }) { Haptics.play(.error) }
            }
            // A refusal is new output. "May have arrived" and the line of a message that waits are not.
            .onChange(of: model.rows.last.map { [$0.id, $0.text, $0.drawnNote ?? "", $0.undelivered?.unconfirmed == false ? "refused" : ""] }) { old, new in
                // A deferred body read in place, such as Read message, is not new output.
                let readInPlace = old?.first == new?.first && model.rows.last?.item?.body?.reference != nil
                if old != nil && !readInPlace { scroll.receiveOutput() }
            }
            .overlay(alignment: .bottomTrailing) { ConversationLatestButton(scroll: scroll, model: model) }
    }

    @ViewBuilder private func threadRow(_ row: ConversationRow, steps: [ConversationRow],
                                        activityUnknown: Bool,
                                        note: String?, wait: String?) -> some View {
        VStack(alignment: row.own ? .trailing : .leading, spacing: 0) {
            HStack(spacing: 0) {
                if row.own && model.lens != .focus { Spacer(minLength: 28) }
                ConversationTranscriptRow(row: row, model: model, activityUnknown: activityUnknown,
                                              answerNote: note, readOnly: readOnly, steps: steps,
                                              chooseModel: !readOnly && (row.isTurnFailure || row.undelivered != nil) ? { choosingModel = true } : nil,
                                              open: openedRows.isOpen(row))
                        .layoutPriority(1)
                if !row.own && model.lens != .focus { Spacer(minLength: 0) }
            }
            .frame(maxWidth: model.lens == .focus ? .infinity : nil, alignment: row.own ? .trailing : .leading)
            if let note = row.drawnNote {
                if let body = row.body, body.workerStep != nil { stepFailure(row, body: body, note: note) }
                else { messageNote(note) }
            }
            if let wait {
                Text(wait).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize, relativeTo: .footnote)
                    .foregroundStyle(RegularStaffTheme.Item.system)
                    .padding(.top, 6)
                    .transition(.opacity)
                    .accessibilityIdentifier("conversation.waits")
            }
        }
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: wait)
        .frame(maxWidth: .infinity, alignment: row.own ? .trailing : .leading)
    }
}

extension ConversationThread {
    /// A failed step restarts the Worker. The queue can drop a message of the User.
    private func stepFailure(_ row: ConversationRow, body: ConversationBody, note: String) -> some View {
        let discarded = body.kind == "prompt_discarded"
        let reason = discarded ? note : ConversationItemPresentation.stepFailure(body)
        let line = ConversationItemLine(mark: .icon(.info), label: discarded ? "Discarded" : "Not delivered", preview: reason, failed: !discarded)
        return ConversationItemRow(line: line, open: openedRows.isOpen("\(row.id)|failure"), copyText: { body.refusalDetail ?? note }) {
            VStack(alignment: .leading, spacing: 0) {
                ConversationItemWords(reason)
                if let detail = body.refusalDetail { ConversationItemOutput(text: detail) }
                if body.savedSessionMissing == true { ConversationItemWords(ConversationDelivery.savedSessionMissing) }
                else if !readOnly, case .ticket(let id) = owner {
                    WorkerRestartButton(ticketID: id, label: "Try again")
                        .foregroundStyle(RegularStaffTheme.Item.action).padding(.leading, 24).frame(minHeight: 44)
                }
            }
        }
        .accessibilityIdentifier("conversation.refused")
    }

    private func messageNote(_ note: String) -> some View {
        let line = ConversationItemPresentation.undeliveredLine(note)
        return HStack(spacing: 8) {
            Spacer(minLength: 0)
            // The dot is part of the words, so it stays beside them when they wrap.
            Group {
                if line.failed {
                    Text("\(Text(Image(systemName: "circle.fill")).font(.system(size: 6)).foregroundStyle(RegularStaffTheme.Item.failure).baselineOffset(2))\u{2009}\u{2009}\(line.words)")
                } else { Text(InlineMarkdown.label(line.words)) }
            }
            .foregroundStyle(RegularStaffTheme.Item.system).multilineTextAlignment(.trailing)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(InlineMarkdown.label(line.words))
        }
        .regularStaffScaledFont(size: RegularStaffTheme.Item.metaSize, relativeTo: .footnote)
        .padding(.top, model.lens == .focus ? 6 : 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(line.failed ? "conversation.refused" : "conversation.message-note")
    }
}
