import SwiftUI
import UIKit

/// The full conversation's top edge, as in iMessage: messages fade into the page colour,
/// solid behind the status bar, and clear where the thread's first row rests. The system bar
/// draws no background, line or edge effect of its own here, so nothing else marks the edge.
struct ConversationTopFade: View {
    /// How far into the thread the fade clears: the thread's own top margin, so the first row
    /// rests clear of it.
    static let tail: CGFloat = 12
    /// How far below a machine label messages fade. The label's strip has no messages
    /// behind it, so this fade lies wholly over the thread, as deep as the one behind the bar.
    static let belowLabel: CGFloat = 48
    /// The thread starts under the bar. Otherwise a machine label sits between them, and the
    /// fade starts below it.
    let underBar: Bool
    /// How far the thread is scrolled from its top. Under a machine label the fade lies over the
    /// first row at rest, so it shows only as messages scroll under it, fully once scrolled by
    /// its depth, as in iMessage. Under the bar the first row rests below the fade.
    let scrolledFromTop: CGFloat
    /// The colour of the page behind the thread.
    var ground = RegularStaffTheme.surface
    /// From the screen's top to the thread's top, while the thread starts under the bar.
    @State private var measuredAbove: CGFloat = 0

    var body: some View {
        let total = max(underBar ? measuredAbove + Self.tail : Self.belowLabel, 1)
        // Under the bar: solid behind the status bar, translucent behind the buttons, clear at the
        // first row. Under a label: solid at the label, then fading away over the thread.
        let stops: [Gradient.Stop] = underBar ? [
            .init(color: ground, location: 0),
            .init(color: ground, location: measuredAbove * 0.6 / total),
            .init(color: ground.opacity(0.85), location: measuredAbove / total),
            .init(color: ground.opacity(0), location: 1),
        ] : [
            .init(color: ground, location: 0),
            .init(color: ground.opacity(0.85), location: 0.35),
            .init(color: ground.opacity(0), location: 1),
        ]
        Color.clear
            .frame(height: underBar ? Self.tail : Self.belowLabel)
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { measuredAbove = max($0, 0) }
            .background(alignment: .bottom) {
                LinearGradient(stops: stops, startPoint: .top, endPoint: .bottom).frame(height: total)
                    .opacity(underBar ? 1 : scrolledFromTop / Self.belowLabel)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }
}

/// Both navigation destinations share the page-owned draft and conversation model.
struct ConversationSurface: View {
    let owner: ConversationOwner
    let conversationID: String?
    let isPage: Bool
    let active: Bool
    let open: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.barAtSide) private var barAtSide
    @Bindable var model: ConversationModel
    let speech: VoiceRecorder
    var refreshError: String?
    var retry: (() async -> Void)?
    var checksCurrentConversation = false
    var passesKeyboard = true
    /// Docked on a page beside the Sidebar, where the chat opens inside that page.
    var beside = false
    var chatOpen = false
    /// The messages are on screen, so the tail also carries them.
    private var readsMessages: Bool { isPage || chatOpen }
    /// The conversation that the home named as the owner's current one. It stays through a new
    /// check of the same conversation, so the composer does not leave and come back.
    @State private var confirmedConversation: String?
    private var conversationKey: String { "\(LocalStore.server(store.baseURL))|\(conversationID ?? "")" }
    private var currentReference: String?? {
        if let current = store.currentConversationID(owner) { return .some(current) }
        return conversationID.map { .some($0) }
    }
    private var currentReferenceKey: String {
        guard let current = currentReference else { return "unknown" }
        return current.map { "conversation:" + $0 } ?? "none"
    }
    /// The archived Manager that this owner is, or works for. It takes no message until a restore.
    private var archived: (managerID: String, at: Double)? { store.archivedManager(of: owner) }
    private var readOnly: Bool {
        guard checksCurrentConversation else { return false }
        if let current = store.currentConversationID(owner) { return current != conversationID }
        return confirmedConversation != conversationKey
    }
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var keyboardUp = ConversationKeyboard.shared.up
    @Environment(\.homeBarInset) private var homeBarInset
    /// How far the thread is scrolled from its top, up to the fade's depth under a machine label.
    @State private var threadScrolledFromTop: CGFloat = 0
    @State private var machineLinesHeight: CGFloat = 0
    /// A status that has not arrived after this wait is unknown, not still on its way.
    @State private var activityWaitEnded = false
    @Environment(\.screenTextEntry) private var textEntry

    private var dockActivity: TicketMachine.DockActivity {
        TicketMachine.dockActivity(owner: owner, statusKnown: model.lastKnownStatus != nil,
            readFailed: model.error != nil, connectionLost: !store.followsChanges, locale: model.machineLocale,
            health: store.executorHealth(model.presentedMachineId), waitEnded: activityWaitEnded)
    }

    var body: some View {
        Group {
            if isPage {
                GeometryReader { viewport in conversation(in: viewport.size) }
            } else {
                conversation(in: .zero)
                    // The chat page then has its messages from the first frame of its slide.
                    .background { if active { PreparesFocusReplies(model: model) } }
            }
        }
        .task(id: "\(store.baseURL)|\(conversationID ?? "new")") {
            activityWaitEnded = false
            do { try await Task.sleep(for: .seconds(2)); activityWaitEnded = true } catch {}
        }
        .task(id: "\(store.baseURL)|\(conversationID ?? "new")|\(scenePhase == .active)|\(active)|\(store.connectionSession)|\(currentReferenceKey)") {
            guard active, scenePhase == .active else { return }
            if checksCurrentConversation { model.selectConversation(conversationID) }
            else if let current = currentReference { model.selectConversation(current) }
            model.restore(owner: owner, api: store.client)
            model.composer.reloadDraft()
            if case .ticket(let id) = owner {
                let api = store.client
                let ticket = store.resources.handle(TicketResources.detail(id))
                ticket.acquire()
                defer { ticket.release() }
                // The page's Ticket, or the row that opened it, already names the machine.
                if let detail = ticket.value?.detail {
                    model.machineLocale = detail.locale; model.machineId = detail.machineId
                } else if let row = store.presentation?.ticketsById[id] {
                    model.machineLocale = row.locale; model.machineId = row.machineId
                }
                await ticket.refresh()
                guard !Task.isCancelled, api.baseURL == store.baseURL else { return }
                model.machineLocale = ticket.value?.detail.locale
                model.machineId = ticket.value?.detail.machineId
            }
            if checksCurrentConversation, store.currentConversationID(owner) == nil {
                let generation = model.readerGeneration
                let key = conversationKey
                do {
                    let current = try await store.client.currentConversation(owner)
                    guard !Task.isCancelled, generation == model.readerGeneration else { return }
                    confirmedConversation = current == conversationID ? key : nil
                } catch {
                    guard !Task.isCancelled, generation == model.readerGeneration else { return }
                    confirmedConversation = nil
                    model.reportReadFailure(error, transcript: false)
                }
            }
            // The open tail below delivers the transcript and status. A conversation that
            // has not started yet has only its owner's start values to read.
            if model.conversationID == nil { await readConfiguration() }
        }
        .task(id: "tail|\(store.baseURL)|\(model.conversationID ?? "")|\(model.lens)|\(scenePhase == .active)|\(active)|\(readsMessages)|\(model.scopeRevision)") {
            guard active, scenePhase == .active, let id = model.conversationID else { return }
            var waits = ConversationTailWaits()
            // The next try can be some seconds away, so a chat that opens now with nothing saved
            // says at once that it did not load.
            if let failure = store.serverConnection.lastFailure, case .unreachable = ServerConnectionFailure(failure) {
                model.reportReadFailure(failure)
            }
            while !Task.isCancelled {
                let after = model.tailAfterSequence(transcript: readsMessages)
                let generation = model.beginTail(resuming: after != nil)
                defer { model.endTail(generation: generation) }
                var applied = false, failed = false
                // The first snapshot can be slow or lost on a poor link. Then one plain read
                // fills the screen, so the chat never waits on the tail alone.
                let fallback = Task { @MainActor in
                    try await Task.sleep(for: .seconds(4))
                    guard !Task.isCancelled, model.tailAfterSequence == nil else { return }
                    await model.refresh(using: store.client, transcript: readsMessages)
                }
                defer { fallback.cancel() }
                do {
                    for try await frame in await store.client.conversationTail(id, lens: model.lens, transcript: readsMessages, ranges: model.retainedRanges, after: after) {
                        guard await model.applyTail(frame, transcript: readsMessages, generation: generation, using: store.client) else {
                            break
                        }
                        // The waiting messages, the read boundary and the running model change with
                        // the server's own count, a new owner message or a turn edge, and are read
                        // once per connection.
                        let api = store.client
                        model.followConfiguration(owner, using: api, firstFrame: !applied) { api.baseURL == store.baseURL }
                        if !applied, readsMessages { Task { await model.readLostParts(using: store.client) } }
                        applied = true
                    }
                } catch {
                    if Task.isCancelled || model.conversationID != id { return }
                    model.reportReadFailure(error)
                    applied = false
                    failed = true
                }
                if Task.isCancelled { return }
                let wait = waits.next(applied: applied, failed: failed)
                if waits.statusUnknown { model.forgetLastKnownStatus() }
                // The connection is gone: ask again at once. Its owner says when that goes out.
                guard store.serverConnection.isConnected else { continue }
                do { try await Task.sleep(for: wait) } catch { return }
            }
        }
        .onChange(of: store.machines.first { $0.machineId == model.presentedMachineId }?.available) { _, _ in
            if active, scenePhase == .active, !model.heldPrompts.isEmpty { Task { await readConfiguration() } }
        }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in model.syncOutbox() }
        .onChange(of: scenePhase) { _, phase in if phase != .active { model.saveDisplay(force: true) } }
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in speech.preserve() }
    }

    private func readConfiguration() async {
        let api = store.client
        await model.readConfiguration(owner, using: api) { api.baseURL == store.baseURL }
    }

    private var showsMachineLines: Bool { isPage && TicketMachine.isExternal(model.machineLocale) }

    private func conversation(in page: CGSize) -> some View {
        VStack(spacing: 0) {
            if !isPage, !beside { RegularStaffTheme.border.frame(height: 1).ignoresSafeArea(.container, edges: barAtSide ? .trailing : []) }
            header
            if showsMachineLines {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                    TicketMachineLabel(locale: model.machineLocale, machineId: model.presentedMachineId, selectable: true)
                    if TicketMachine.activityUnknown(model.machineLocale, health: store.executorHealth(model.presentedMachineId)) {
                        RegularStaffSelectableText(TicketMachine.unknownActivityText(model.machineLocale, machineId: model.presentedMachineId, machines: store.machines), font: typeSize.uiFont(.footnote), color: UIColor(RegularStaffTheme.muted))
                        RegularStaffSelectableText(store.executorHealth(model.presentedMachineId)?.contactSentence ?? "Last contact: unknown.", font: typeSize.uiFont(.footnote), color: UIColor(RegularStaffTheme.muted))
                    }
                }.font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, AgentPageLayout.gutter)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { machineLinesHeight = $0 }
            }
            if isPage {
                // Messages fade into the page at the thread's top: under the bar, or under the
                // machine label when a Ticket runs on another machine.
                ConversationThread(model: model, owner: owner, readOnly: readOnly || archived != nil, active: active && scenePhase == .active && !store.contentCovered,
                                   pageWidth: page.width, scrolledFromTop: $threadScrolledFromTop)
                    .overlay(alignment: .top) {
                        ConversationTopFade(underBar: !TicketMachine.isExternal(model.machineLocale), scrolledFromTop: threadScrolledFromTop)
                    }
            }
            if readOnly {
                Text("Historical conversation, read only").textSelection(.enabled).font(ConversationTypography.body)
                    .foregroundStyle(RegularStaffTheme.faint).padding()
            } else if let archived {
                ArchivedManagerLine(managerID: archived.managerID, archivedAt: archived.at, withManager: owner != .manager(archived.managerID)).transition(.opacity)
            } else {
                ConversationControls(model: model, owner: owner, isPage: isPage, showsSavedAccount: readsMessages, open: open,
                                     speech: speech, refreshError: refreshError, retry: retry, passesKeyboard: passesKeyboard,
                                     keyboardUp: keyboardUp, viewportHeight: page.height - (showsMachineLines ? machineLinesHeight : 0))
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity)
            }
        }
        .animation((reduceMotion ? RegularStaffTiming.state : .move).animation, value: archived != nil)
        .onChange(of: archived != nil) { _, isArchived in
            guard isArchived else { return }
            // The words so far go into the draft, which comes back after Restore.
            speech.preserve()
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        // Both composers sit a fixed distance from the bottom of the screen, inside the home
        // bar's inset, or a fixed distance above the keyboard, so neither steps on open or Back.
        .padding(.bottom, keyboardUp ? ConversationLayout.dockAboveKeyboard : ConversationLayout.dockBottom - homeBarInset)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
        .besideWidth(beside)
        .background((beside ? RegularStaffTheme.Web.surface : isPage ? RegularStaffTheme.surface : RegularStaffTheme.dock).ignoresSafeArea(edges: isPage ? .all : barAtSide ? [.bottom, .trailing] : .bottom))
        .foregroundStyle(RegularStaffTheme.text)
        .tint(RegularStaffTheme.accent)
    }

    /// The docked line that opens the full conversation. The full page has no header row.
    /// One status line, then "New ›" while a message waits, or only the chevron.
    @ViewBuilder private var header: some View {
        if !isPage {
            let working = dockActivity == .known && (model.lastKnownStatus?.activity == .working || model.lastKnownStatus?.activity == .background)
            // The elapsed time ticks only while the agent works.
            TimelineView(.periodic(from: .now, by: working ? 1 : 3600)) { context in
                let words = dockStatusWords(now: context.date)
                let latest = model.latestMessage
                let undelivered = latest?.undelivered
                Button(action: open) {
                    HStack(spacing: 8) {
                        if runsCommand || (dockActivity == .known && model.lastKnownStatus?.activity?.holdsWork == true) { RingSpinner(size: .compact) }
                        Text(words).monospacedDigit().lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                        if let undelivered {
                            Image(systemName: undelivered.unconfirmed ? "questionmark.circle.fill" : "exclamationmark.circle.fill")
                                .foregroundStyle(undelivered.unconfirmed ? RegularStaffTheme.Item.quiet : .red)
                        }
                        HStack(alignment: .firstTextBaseline, spacing: 0) {
                            if model.hasUnread { Text("New ").transition(.opacity) }
                            if beside {
                                (Text(chatOpen ? "Close " : "Open ") + Text(Image(systemName: chatOpen ? "chevron.down" : "chevron.up")))
                                    .regularStaffScaledFont(size: 13, weight: .medium)
                            } else {
                                Text(Image(systemName: "chevron.right")).fontWeight(.semibold)
                            }
                        }
                        .foregroundStyle(model.hasUnread ? RegularStaffTheme.accent : beside ? RegularStaffTheme.muted : RegularStaffTheme.faint)
                        .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: model.hasUnread)
                    }
                    .font(ConversationTypography.body)
                    .frame(minHeight: ConversationLayout.lineHeight)
                    .padding(.horizontal, AgentPageLayout.gutter)
                    .padding(.top, ConversationLayout.lineTopPadding).padding(.bottom, ConversationLayout.lineBottomPadding)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel(["Conversation", words.trimmingCharacters(in: .whitespaces),
                                     model.hasUnread ? "New message" : "", undelivered?.title ?? ""]
                    .filter { !$0.isEmpty }.joined(separator: ". "))
                .accessibilityIdentifier("conversation-line")
            }
            .foregroundStyle(RegularStaffTheme.faint)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("conversation-header")
        }
    }

    /// The Ticket's command runs, which needs no conversation. The agent's own work and questions come first.
    private var runsCommand: Bool {
        guard case .ticket(let id) = owner, let live = store.presentation?.ticketsById[id],
              live.agentState == TicketRowMark.runningCommandState,
              !TicketMachine.activityUnknown(live.locale, health: store.executorHealth(live.machineId)) else { return false }
        switch model.lastKnownStatus?.activity {
        case .working, .background, .waitingForYou: return false
        default: return true
        }
    }

    /// The dock's status words. A status not read yet leaves the line blank at its height.
    private func dockStatusWords(now: Date) -> String {
        if runsCommand { return "Running command" }
        let status = model.lastKnownStatus
        let activity = status?.activity
        switch dockActivity {
        case .notReadYet: return " "
        case .unknown: return "Current activity is unknown"
        case .known:
            if activity == .working || activity == .background {
                guard let started = status?.rest.backgroundWork?.startedAtUnixMilliseconds ?? status?.rest.latestTurn?.startedAtUnixMilliseconds else { return "Working…" }
                return "Working for " + WorkedLine.duration(max(0, Int(now.timeIntervalSince1970 - Double(started) / 1000)))
            }
            if let status, activity == .waitingForYou { return status.waitingWords }
            if let activity, activity.holdsWork { return activity.busyWords }
            return "Idle"
        }
    }
}

/// Measures the saved replies on the page before the chat, at the width that the chat will have.
private struct PreparesFocusReplies: View {
    let model: ConversationModel
    @Environment(AppStore.self) private var store
    @State private var width: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let current = model.threadLayout
        let request = FocusReplyLayouts.Request(sources: current.replySources(model.conversationID, baseURL: store.baseURL), baseURL: store.baseURL,
                                                conversationID: model.conversationID, width: width, scale: scale)
        Color.clear
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
            .task(id: request) {
                guard model.lens == .focus, !model.focusReplies.ready(for: request) else { return }
                if let result = await model.focusReplies.prepare(request, layout: current), !Task.isCancelled {
                    model.focusReplies = result
                }
            }
    }
}
