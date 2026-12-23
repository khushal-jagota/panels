import SwiftUI
import UIKit
import UniformTypeIdentifiers
import PhotosUI

enum ConversationLayout {
    static let restingInset: CGFloat = 34
    static let cardInset: CGFloat = 12
    static let restingHeight: CGFloat = 48
    static let cardHeight: CGFloat = 95
    /// The docked status row. Its tap area also covers the space above and below it,
    /// from the dock's top line to the composer.
    static let lineHeight: CGFloat = 36
    static let lineTopPadding: CGFloat = 6
    static let lineBottomPadding: CGFloat = 4
    /// Both composers' distance from the bottom of the screen, and from the keyboard.
    static let dockBottom: CGFloat = 16
    static let dockAboveKeyboard: CGFloat = 8
}

/// The keyboard across a conversation's own push and pop. While the dock on its owner's page,
/// or its full page, holds the keyboard, opening the full page, Back and the edge swipe hand the
/// keyboard to the composer that arrives, so the keyboard and both composers stay still.
/// A dock under an artifact takes no part: its Back closes the keyboard, as any other page's.
@MainActor final class ConversationKeyboard {
    static let shared = ConversationKeyboard()
    /// Whether the keyboard is up, so a composer that appears during a transition starts at its height.
    private(set) var up = false
    /// The conversation composer that holds the keyboard.
    private var holder: (owner: ConversationOwner, input: UUID)?
    /// A message box is taking the keyboard now, so the box that ends editing gives it away.
    private(set) var taking = false
    private var observers: [NSObjectProtocol] = []

    private init() {
        let center = NotificationCenter.default
        observers = [
            center.addObserver(forName: UIResponder.keyboardWillShowNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = true }
            },
            center.addObserver(forName: UIResponder.keyboardWillHideNotification, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated { self?.up = false; self?.holder = nil }
            },
        ]
    }

    func focusChanged(_ focused: Bool, owner: ConversationOwner, input: UUID, passes: Bool) {
        if focused { holder = passes ? (owner, input) : nil } else if holder?.input == input { holder = nil }
    }

    func take(_ becomeFirstResponder: () -> Bool) -> Bool {
        let outer = taking
        taking = true
        defer { taking = outer }
        return becomeFirstResponder()
    }

    /// The keyboard is up on one of this conversation's composers, so a transition between them keeps it.
    func keepsKeyboard(for owner: ConversationOwner) -> Bool { up && holder?.owner == owner }
}

extension EnvironmentValues {
    /// The home bar's inset, never the keyboard's.
    @Entry var homeBarInset: CGFloat = 0
}

/// Measures the home bar once for the whole app, so a new dock takes its place in its first frame.
/// A view must not ask the window for this inset: during a layout, that question never ends.
struct MeasuresHomeBar: ViewModifier {
    @State private var inset: CGFloat = 0

    func body(content: Content) -> some View {
        content.environment(\.homeBarInset, inset).background {
            Color.clear.onGeometryChange(for: CGFloat.self) { $0.safeAreaInsets.bottom } action: { inset = $0 }
                .ignoresSafeArea(.keyboard)
        }
    }
}

/// Each page's docked conversation model and voice recorder, by owner. The full conversation
/// opened from that page uses the same model, so the draft, the outbox state, the transcript
/// and the read point stay one, and the same recorder, so a recording keeps going into it.
/// Held weakly: the page owns both. While the full page is open, the page's own docked
/// surface rests, so one model follows one tail.
@MainActor @Observable final class ConversationModelShelf {
    private final class Entry {
        weak var model: ConversationModel?
        weak var speech: VoiceRecorder?
        init(_ model: ConversationModel, _ speech: VoiceRecorder) { self.model = model; self.speech = speech }
    }
    @ObservationIgnored private var entries: [ConversationOwner: Entry] = [:]
    private(set) var openPages: Set<ConversationOwner> = []
    func setPageOpen(_ open: Bool, for owner: ConversationOwner) {
        if open { openPages.insert(owner) } else { openPages.remove(owner) }
    }
    func register(_ model: ConversationModel, speech: VoiceRecorder, for owner: ConversationOwner) {
        entries = entries.filter { $0.value.model != nil }
        entries[owner] = Entry(model, speech)
    }
    func model(for owner: ConversationOwner) -> ConversationModel? { entries[owner]?.model }
    func speech(for owner: ConversationOwner) -> VoiceRecorder? { entries[owner]?.speech }
}

extension EnvironmentValues {
    @Entry var conversationModels: ConversationModelShelf? = nil
}

struct ConversationNavigation: ViewModifier {
    let owner: ConversationOwner
    let conversationID: String?
    var refreshError: String?
    var retry: (() async -> Void)?
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.conversationModels) private var conversationModels
    var textEntry: ScreenTextEntryContext? = nil
    /// False for the dock under an artifact, which keeps no keyboard across navigation.
    var passesKeyboard = true
    /// The docked composer exists only while its page is the top page, so a pushed
    /// page, the full conversation included, never has a second composer under it.
    @State private var pageVisible = false
    /// The docked surface's last height. While a pushed page covers this one, the same
    /// room stays at the bottom, so the page's scroll position is not clamped to a shorter
    /// inset and Back returns to where the owner left it.
    @State private var surfaceHeight: CGFloat = 0
    @State private var model = ConversationModel()
    @State private var speech = VoiceRecorder()

    @ViewBuilder func body(content: Content) -> some View {
        if let textEntry { navigation(content: content, textEntry: textEntry) }
        else { ScreenTextEntryScope { textEntry in navigation(content: content, textEntry: textEntry) } }
    }

    private func navigation(content: Content, textEntry: ScreenTextEntryContext) -> some View {
        content
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if pageVisible {
                    AfterSidebarClose {
                        ConversationSurface(owner: owner, conversationID: conversationID, isPage: false,
                                            active: !(conversationModels?.openPages.contains(owner) ?? false),
                                            open: {
                                                if passesKeyboard, ConversationKeyboard.shared.keepsKeyboard(for: owner) { open() }
                                                else { textEntry.endEditingBeforeNavigation { open() } }
                                            },
                                            model: model, speech: speech, refreshError: refreshError, retry: retry,
                                            passesKeyboard: passesKeyboard)
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { surfaceHeight = $0 }
                    }
                } else {
                    Color.clear.frame(height: surfaceHeight).accessibilityHidden(true)
                }
            }
            .onAppear { pageVisible = true; conversationModels?.register(model, speech: speech, for: owner) }
            .onDisappear { pageVisible = false }
            .onChange(of: LocalStore.server(store.baseURL)) { _, _ in
                speech.preserve(); model = ConversationModel(); speech = VoiceRecorder(); conversationModels?.register(model, speech: speech, for: owner)
            }
    }

    private func open() {
        openRoute(.conversation(owner: owner, id: conversationID, linked: false))
    }
}

/// The full conversation, a page of its own on the destination's path.
struct ConversationScreen: View {
    let owner: ConversationOwner
    let conversationID: String?
    /// A link to one exact conversation reads as history once another is current.
    let linked: Bool
    /// A linked conversation reads on its own; otherwise the page shares its owner's docked model.
    @State private var resetID: String?
    @State private var resetting = false
    @State private var startedNew = false
    @State private var resetNote: String?
    @State private var resetAction = ConfirmedAction()
    @State private var ownModel = ConversationModel()
    /// The docked model this page first shared, kept for the page's life. An artifact opened
    /// from the page docks its own composer, which registers a second model for the owner and
    /// is gone once the artifact closes; the page stays on the model it opened with.
    @State private var sharedModel: ConversationModel?
    @State private var ownSpeech = VoiceRecorder()
    /// The docked recorder this page first shared, kept like the model, so a recording
    /// started on the page keeps going here.
    @State private var sharedSpeech: VoiceRecorder?
    @Environment(AppStore.self) private var store
    @Environment(\.conversationModels) private var conversationModels
    private var model: ConversationModel { linked ? ownModel : sharedModel ?? conversationModels?.model(for: owner) ?? ownModel }
    private var archived: Bool { if case .manager(let id) = owner { store.archivedAt(id) != nil } else { false } }
    private var speech: VoiceRecorder { linked ? ownSpeech : sharedSpeech ?? conversationModels?.speech(for: owner) ?? ownSpeech }

    var body: some View {
        ScreenTextEntryScope { textEntry in
            ConversationSurface(owner: owner, conversationID: startedNew ? nil : conversationID, isPage: true, active: true, open: {},
                                model: model, speech: speech, checksCurrentConversation: linked && !startedNew && conversationID != nil,
                                passesKeyboard: !linked)
                .navigationTitle("").navigationBarTitleDisplayMode(.inline)
                .modifier(ConversationBarWithoutEdge())
                .toolbar {
                    // Focus, Team and Full are in ⋯. Team shows only when this home serves it.
                    ToolbarItem(placement: .topBarTrailing) {
                        Menu {
                            Picker("Conversation lens", selection: Binding(get: { model.lens }, set: { model.selectLens($0) })) {
                                ForEach(model.lenses, id: \.self) { lens in
                                    Text(lens.rawValue.capitalized).tag(lens)
                                }
                            }
                            .onChange(of: model.lens) { _, _ in Haptics.play(.selection) }
                            if let id = model.conversationID, !archived, !linked || store.currentConversationID(owner) == .some(id) {
                                Button("New conversation") { resetID = id }.disabled(resetting)
                            }
                        } label: {
                            Image(systemName: "ellipsis")
                        }
                        .accessibilityLabel("Conversation actions")
                        .accessibilityIdentifier("conversation-actions")
                        .accessibilityValue(model.lens.rawValue.capitalized)
                        .confirmationDialog("New conversation?", isPresented: Binding(
                            get: { resetID != nil }, set: { if !$0 { resetID = nil; model.newConversationFor = nil } }
                        ), titleVisibility: .visible, presenting: resetID) { [message = model.newConversationFor] id in
                            Button("New conversation", role: .destructive) { reset(id, taking: message) }
                            Button("Cancel", role: .cancel) {}
                        } message: { _ in Text(model.resetWarning(takesMessage: model.newConversationFor != nil)) }
                        .onChange(of: model.newConversationFor) { _, message in
                            guard message != nil else { return }
                            if resetting || model.conversationID == nil { model.newConversationFor = nil } else { resetID = model.conversationID }
                        }
                    }
                }
        }
        .alert("New conversation", isPresented: Binding(get: { resetNote != nil }, set: { if !$0 { resetNote = nil } })) {
            Button("OK") {}
        } message: { Text(resetNote ?? "") }
        .onAppear {
            guard !linked else { return }
            conversationModels?.setPageOpen(true, for: owner)
            if sharedModel == nil { sharedModel = model }
            if sharedSpeech == nil { sharedSpeech = speech }
        }
        .onDisappear { if !linked { conversationModels?.setPageOpen(false, for: owner) } }
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in speech.preserve(); ownModel = ConversationModel(); ownSpeech = VoiceRecorder(); sharedModel = nil; sharedSpeech = nil }
    }

    /// `message` cannot go in the present conversation, so its words go to the box of the new one.
    private func reset(_ id: String, taking message: String? = nil) {
        guard !resetting, model.conversationID == id else { return }
        resetting = true
        Task {
            defer { resetting = false }
            do {
                // A repeat ends whichever conversation is current, also the new one.
                let retained = try await resetAction.run(
                    recorded: { try await store.client.currentConversation(owner) != id },
                    send: { try await store.client.resetConversation(owner) })
                if case .some(.some) = retained {
                    resetNote = "The Manager recovered its existing conversation. Its history remains available."
                } else {
                    startedNew = true
                    if let message { model.editFailed(message) }
                    model.didResetConversation(id)
                    if linked { conversationModels?.model(for: owner)?.didResetConversation(id) }
                }
            } catch { resetNote = ServerActionFailure.message(error) }
        }
    }
}

/// The full conversation's top edge, as in iMessage: messages fade into the page colour,
/// solid behind the status bar, and clear where the thread's first row rests. The system bar
/// draws no background, line or edge effect of its own here, so nothing else marks the edge.
private struct ConversationTopFade: View {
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
    /// From the screen's top to the thread's top, while the thread starts under the bar.
    @State private var measuredAbove: CGFloat = 0

    var body: some View {
        let total = max(underBar ? measuredAbove + Self.tail : Self.belowLabel, 1)
        // Under the bar: solid behind the status bar, translucent behind the buttons, clear at the
        // first row. Under a label: solid at the label, then fading away over the thread.
        let stops: [Gradient.Stop] = underBar ? [
            .init(color: PanelsTheme.surface, location: 0),
            .init(color: PanelsTheme.surface, location: measuredAbove * 0.6 / total),
            .init(color: PanelsTheme.surface.opacity(0.85), location: measuredAbove / total),
            .init(color: PanelsTheme.surface.opacity(0), location: 1),
        ] : [
            .init(color: PanelsTheme.surface, location: 0),
            .init(color: PanelsTheme.surface.opacity(0.85), location: 0.35),
            .init(color: PanelsTheme.surface.opacity(0), location: 1),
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

/// The bar keeps only its buttons over the full conversation; the page draws its own top fade.
private struct ConversationBarWithoutEdge: ViewModifier {
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content.toolbarBackground(.hidden, for: .navigationBar).scrollEdgeEffectHidden(true, for: .top)
        } else {
            content.toolbarBackground(.hidden, for: .navigationBar)
        }
    }
}

/// Both navigation destinations share the page-owned draft and conversation model.
private struct ConversationSurface: View {
    let owner: ConversationOwner
    let conversationID: String?
    let isPage: Bool
    let active: Bool
    let open: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Bindable var model: ConversationModel
    let speech: VoiceRecorder
    var refreshError: String?
    var retry: (() async -> Void)?
    var checksCurrentConversation = false
    var passesKeyboard = true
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
    /// When this Manager was archived. It takes no message until a restore.
    private var archivedAt: Double? {
        guard case .manager(let id) = owner else { return nil }
        return store.archivedAt(id)
    }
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
            model.restore(owner: owner, api: store.client, recoverConversationID: false)
            model.reloadDraft()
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
        .task(id: "tail|\(store.baseURL)|\(model.conversationID ?? "")|\(model.lens)|\(scenePhase == .active)|\(active)|\(model.scopeRevision)") {
            guard active, scenePhase == .active, let id = model.conversationID else { return }
            var waits = ConversationTailWaits()
            // The next try can be some seconds away, so a chat that opens now with nothing saved
            // says at once that it did not load.
            if let failure = store.serverConnection.lastFailure, case .unreachable = ServerConnectionFailure(failure) {
                model.reportReadFailure(failure)
            }
            while !Task.isCancelled {
                let after = model.tailAfterSequence(transcript: isPage)
                let generation = model.beginTail(resuming: after != nil)
                defer { model.endTail(generation: generation) }
                var applied = false, failed = false
                // The first snapshot can be slow or lost on a poor link. Then one plain read
                // fills the screen, so the chat never waits on the tail alone.
                let fallback = Task { @MainActor in
                    try await Task.sleep(for: .seconds(4))
                    guard !Task.isCancelled, model.tailAfterSequence == nil else { return }
                    await model.refresh(using: store.client, transcript: isPage)
                }
                defer { fallback.cancel() }
                do {
                    for try await frame in await store.client.conversationTail(id, lens: model.lens, transcript: isPage, ranges: model.retainedRanges, after: after) {
                        guard await model.applyTail(frame, transcript: isPage, generation: generation, using: store.client) else {
                            break
                        }
                        // The waiting messages, the read boundary and the running model change with
                        // the server's own count, a new owner message or a turn edge, and are read
                        // once per connection.
                        let api = store.client
                        model.followConfiguration(owner, using: api, firstFrame: !applied) { api.baseURL == store.baseURL }
                        if !applied, isPage { Task { await model.readLostParts(using: store.client) } }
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
            if !isPage { PanelsTheme.border.frame(height: 1) }
            header
            if showsMachineLines {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    TicketMachineLabel(locale: model.machineLocale, machineId: model.presentedMachineId, selectable: true)
                    if TicketMachine.activityUnknown(model.machineLocale, health: store.executorHealth(model.presentedMachineId)) {
                        PanelsSelectableText(TicketMachine.unknownActivityText(model.machineLocale, machineId: model.presentedMachineId, machines: store.machines), font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
                        PanelsSelectableText(store.executorHealth(model.presentedMachineId)?.contactSentence ?? "Last contact: unknown.", font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
                    }
                }.font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, AgentPageLayout.gutter)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { machineLinesHeight = $0 }
            }
            if isPage {
                // Messages fade into the page at the thread's top: under the bar, or under the
                // machine label when a Ticket runs on another machine.
                ConversationThread(model: model, owner: owner, readOnly: readOnly || archivedAt != nil, active: active && scenePhase == .active && !store.contentCovered,
                                   pageWidth: page.width, scrolledFromTop: $threadScrolledFromTop)
                    .overlay(alignment: .top) {
                        ConversationTopFade(underBar: !TicketMachine.isExternal(model.machineLocale), scrolledFromTop: threadScrolledFromTop)
                    }
            }
            if readOnly {
                Text("Historical conversation · read only").textSelection(.enabled).font(ConversationTypography.body)
                    .foregroundStyle(PanelsTheme.faint).padding()
            } else if case .manager(let id) = owner, let archivedAt {
                ArchivedManagerLine(managerID: id, archivedAt: archivedAt).transition(.opacity)
            } else {
                ConversationControls(model: model, owner: owner, isPage: isPage, open: open,
                                     speech: speech, refreshError: refreshError, retry: retry, passesKeyboard: passesKeyboard,
                                     keyboardUp: keyboardUp, viewportHeight: page.height - (showsMachineLines ? machineLinesHeight : 0))
                    .fixedSize(horizontal: false, vertical: true)
                    .transition(.opacity)
            }
        }
        .animation((reduceMotion ? PanelsTiming.state : .move).animation, value: archivedAt != nil)
        .onChange(of: archivedAt != nil) { _, archived in
            guard archived else { return }
            // The words so far go into the draft, which comes back after Restore.
            speech.preserve()
            UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
        }
        // Both composers sit a fixed distance from the bottom of the screen, inside the home
        // bar's inset, or a fixed distance above the keyboard, so neither steps on open or Back.
        .padding(.bottom, keyboardUp ? ConversationLayout.dockAboveKeyboard : ConversationLayout.dockBottom - homeBarInset)
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillShowNotification)) { _ in keyboardUp = true }
        .onReceive(NotificationCenter.default.publisher(for: UIResponder.keyboardWillHideNotification)) { _ in keyboardUp = false }
        .background((isPage ? PanelsTheme.surface : PanelsTheme.dock).ignoresSafeArea(edges: isPage ? .all : .bottom))
        .foregroundStyle(PanelsTheme.text)
        .tint(PanelsTheme.accent)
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
                                .foregroundStyle(undelivered.unconfirmed ? PanelsTheme.Item.quiet : .red)
                        }
                        HStack(alignment: .firstTextBaseline, spacing: 0) {
                            if model.hasUnread { Text("New ").transition(.opacity) }
                            Text(Image(systemName: "chevron.right")).fontWeight(.semibold)
                        }
                        .foregroundStyle(model.hasUnread ? PanelsTheme.accent : PanelsTheme.faint)
                        .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: model.hasUnread)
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
            .foregroundStyle(PanelsTheme.faint)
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
                return "Working for " + ConversationItemPresentation.duration(max(0, Int(now.timeIntervalSince1970 - Double(started) / 1000)))
            }
            if let status, activity == .waitingForYou { return status.waitingWords }
            if let activity, activity.holdsWork { return activity.busyWords }
            return "Idle"
        }
    }
}

/// A change to the request or queue updates the controls without rebuilding
/// the conversation surface and its connection tasks during a scroll.
private struct ConversationControls: View {
    let model: ConversationModel
    let owner: ConversationOwner
    let isPage: Bool
    let open: () -> Void
    let speech: VoiceRecorder
    let refreshError: String?
    let retry: (() async -> Void)?
    let passesKeyboard: Bool
    @Environment(AppStore.self) private var store
    let keyboardUp: Bool
    let viewportHeight: CGFloat
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var composerHeight: CGFloat = 0
    @State private var composerTop: CGFloat = 0
    @State private var controlsHeight: CGFloat = 0
    @State private var permissionButtonsHeight: CGFloat = 46
    @State private var changingQueue: String?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var decision: ReviewAskDecision? { model.askDecision }
    private var request: ConversationStatus.RequestIdentity? { model.pendingRequests.first }
    /// While the request loads, or its answer is on its way, the box says nothing new.
    private var requestLoads: Bool { isPage && decision?.loaded != true && decision?.error == nil }
    private var messageLabel: String? {
        guard let request, !requestLoads, decision?.saved != true else { return nil }
        if isPage, request.kind == "user_input", decision?.loaded != true {
            return "Message only · Question unavailable"
        }
        return model.effectiveDeliveryMode == "send_now" ? "Send this message now" : "Hold this message until the turn ends"
    }

    private var question: ReviewAskState.Question? {
        guard isPage, let decision, let input = decision.userInput, input.requestId == request?.requestId,
              input.questions.indices.contains(decision.chatQuestionIndex) else { return nil }
        return input.questions[decision.chatQuestionIndex]
    }
    private var answer: ConversationModel? { decision?.saved == true || decision?.unconfirmed == true ? nil : question.flatMap { decision?.editors[$0.questionId] } }

    @ViewBuilder private var requestForm: some View {
        if let request, let decision, let id = model.conversationID {
            if isPage {
                AgentAskForm(decision: decision, textLimit: questionHeight,
                             recording: speech.phase == .recording || speech.transcribing || speech.starting,
                             current: { model.conversationID == id && model.askDecision === decision },
                             reload: { await decision.loadChat(request, id: id, owner: owner, api: store.client) },
                             resolved: { Haptics.play(.success) },
                             optionsMeasured: { permissionButtonsHeight = $0 })
                    .task(id: "\(store.baseURL)|\(id)|\(request.kind)|\(request.requestId)|\(model.askReadRevision)") {
                        guard !decision.loaded else { decision.refreshOperation(); return }
                        await decision.loadChat(request, id: id, owner: owner, api: store.client)
                    }
            } else {
                Button(request.kind == "permission" ? "Review permission" : "Answer question", action: open)
                    .buttonStyle(ReviewButtonStyle()).padding(.horizontal, AgentPageLayout.gutter)
            }
        }
    }

    // The viewport excludes the navigation bar, machine lines and keyboard. Reserve the measured
    // tray and editor, the card insets and either the picker or the measured permission buttons.
    // At accessibility sizes the whole request scrolls, so its tall buttons leave the text its room.
    private var questionHeight: CGFloat {
        let actions: CGFloat = decision?.permission == nil ? 0 : typeSize.isAccessibilitySize ? 50 : max(46, permissionButtonsHeight) + 4
        let picker: CGFloat = (decision?.userInput?.questions.count ?? 0) > 1 ? 36 : 0
        let buttons: CGFloat = question?.takesWords == false || declines ? 50 : 0
        let filesNote: CGFloat = question.map { decision?.filesRefused(for: $0) == true } == true ? 40 : 0
        guard composerHeight > 0 else { return 48 }
        let space = viewportHeight - composerHeight - 46 - actions - picker - buttons - filesNote
        return max(48, min(keyboardUp ? 220 : 280, space))
    }

    private var declines: Bool { question != nil && decision?.canDecline == true }
    private var card: Bool {
        let showsWaitSubtitle = speech.phase == .saved && store.serverConnection.banner?.voiceWaitSubtitle != nil
        return request != nil || ConversationLayout.usesCard(answer ?? model, speech, showsWaitSubtitle: showsWaitSubtitle)
    }

    private var editorLines: CGFloat {
        guard isPage, keyboardUp, request != nil else { return 5 }
        let rows = CGFloat(min(2, model.waitingPrompts.count))
        let space = viewportHeight - rows * 44 - (model.machineWaitingReason == nil ? 0 : 28) - (declines ? 50 : 0)
        return max(1, min(5, 1 + floor((space - 230) / 38)))
    }

    private var composer: some View {
        let editor = answer
        let send: (() -> Void)? = editor == nil ? nil : { [decision] in
            guard let decision else { return }
            decision.submitAnswer(api: store.client, current: { model.askDecision === decision },
                                  resolved: { Haptics.play(.success) })
        }
        let back = editor == nil ? nil : question.flatMap { decision?.boxSign($0) }
        return ConversationComposer(model: editor ?? model, owner: owner, reviewReply: editor != nil,
            placeholder: request == nil || requestLoads ? nil : "Or write a reply",
            sendReply: send,
            replySendDisabled: editor != nil && (decision?.complete != true || decision?.available != true),
            statusNote: editor == nil ? messageLabel : "Send this answer",
            undelivered: back, triesAgain: back?.cause == .refused,
            answeringQuestion: editor != nil, chatTurn: model, editorLines: editorLines, speech: speech,
            refreshError: refreshError, retry: retry, passesKeyboard: passesKeyboard)
            .onChange(of: editor?.draft) { _, _ in if let question { decision?.wordsChanged(in: question) } }
            .onChange(of: editor?.attachments) { _, _ in if let question { decision?.wordsChanged(in: question) } }
    }

    var body: some View {
        if isPage && typeSize.isAccessibilitySize {
            // At accessibility sizes the actions alone can exceed the keyboard's remaining space.
            ScrollView {
                controls.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { controlsHeight = $0 }
            }
            .scrollBounceBehavior(.basedOnSize)
            .scrollDismissesKeyboard(.never)
            .scrollClipDisabled(request == nil)
            .frame(height: min(controlsHeight > 0 ? controlsHeight : viewportHeight, max(1, viewportHeight - 20)))
            .coordinateSpace(.named("conversation-controls"))
            // Outside the scroll view, so nothing clips it: just above the box, over the request.
            .overlay(alignment: .top) { if requestScrolls { commands.offset(y: composerTop) } }
        } else {
            controls
        }
    }

    private var controls: some View {
        VStack(spacing: 0) {
            requestForm
            VStack(spacing: -8) {
                if isPage, !model.waitingPrompts.isEmpty {
                    ConversationQueueTray(model: model, keyboardUp: keyboardUp, card: card,
                                          changingID: changingQueue, change: changeQueue, edit: editQueued)
                        .transition(.queueFold)
                }
                // The messages end at the box's top edge, so they move with the box.
                ComposerRoom(card: card, sends: model.ownSends, progress: card ? 1 : 0) { composer }
                    .animation(reduceMotion || !isPage ? nil : PanelsTiming.move.animation, value: card)
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { composerHeight = $0 }
            .onGeometryChange(for: CGFloat.self) { [requestScrolls] in
                requestScrolls ? $0.frame(in: .named("conversation-controls")).minY : 0
            } action: { composerTop = $0 }
        }
        .overlay(alignment: .top) { if !requestScrolls { commands } }
        .animation(reduceMotion ? nil : .easeInOut(duration: 0.22), value: model.waitingPrompts.map(\.heldPromptId))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-composer-region")
    }

    /// At accessibility sizes the request scrolls with the box, and the scroll view clips both.
    private var requestScrolls: Bool { isPage && typeSize.isAccessibilitySize && request != nil }

    @ViewBuilder private var commands: some View {
        if answer == nil, let query = model.commandQuery, let id = model.conversationID {
            ConversationCommands(model: model, id: id, query: query)
                .id(id)
        }
    }

    private func changeQueue(_ held: ConversationConfiguration.HeldPrompt, _ change: ConversationQueueChange) {
        guard model.conversationID != nil, model.offersQueueChange(change, changing: changingQueue != nil) else { return }
        changingQueue = held.heldPromptId
        Task {
            defer { changingQueue = nil }
            await model.changeQueue(held, change, owner: owner, using: store.client) { Haptics.play(.success) }
        }
    }
    private func editQueued(_ held: ConversationConfiguration.HeldPrompt) {
        guard changingQueue == nil else { return }
        changingQueue = held.heldPromptId
        Task {
            defer { changingQueue = nil }
            await model.editQueued(held, owner: owner, using: store.client) { Haptics.play(.success) }
        }
    }
}

/// The room of the message box, which grows and shrinks as the box draws itself. SwiftUI moves only
/// what it draws: without this, the box takes its new room in one step and the messages above it jump.
private struct ComposerRoom: Layout {
    let card: Bool
    /// The User's own sends. A box that closes with a send gives its room back at once: the thread
    /// then makes one move of it with the arrival of the new row.
    let sends: Int
    /// 0 at rest, 1 in the card.
    var progress: CGFloat
    var animatableData: CGFloat {
        get { progress }
        set { progress = newValue }
    }

    /// The box's last height in each of its two states, and the sends when the card was last open.
    struct Heights { var rest: CGFloat?; var card: CGFloat?; var sends = 0 }
    func makeCache(subviews: Subviews) -> Heights { Heights() }
    /// The heights stay when the box draws again.
    func updateCache(_ cache: inout Heights, subviews: Subviews) {}

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout Heights) -> CGSize {
        guard let box = subviews.first else { return .zero }
        var size = box.sizeThatFits(ProposedViewSize(width: proposal.width, height: nil))
        if card { (cache.card, cache.sends) = (size.height, sends) } else { cache.rest = size.height }
        if !card && sends != cache.sends { return size }
        if let rest = cache.rest, let open = cache.card { size.height = rest + (open - rest) * progress }
        return size
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout Heights) {
        subviews.first?.place(at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading,
                              proposal: ProposedViewSize(width: bounds.width, height: nil))
    }
}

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
                            Circle().fill(PanelsTheme.accent).frame(width: 6, height: 6)
                        }
                        Text("Latest")
                        Self.arrow
                    }
                    .font(ConversationTypography.body)
                    .foregroundStyle(PanelsTheme.text)
                    .padding(.horizontal, 14).frame(height: 44)
                    .background(PanelsTheme.raised, in: Capsule())
                    .overlay(Capsule().stroke(PanelsTheme.border))
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Latest")
                .accessibilityValue(scroll.hasNewOutput ? "New output" : "")
                .accessibilityHint("Scroll to the latest message")
                .padding(.trailing, 16).padding(.bottom, 16)
                .transition(.opacity)
            }
        }
        .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: scroll.showLatest && !scroll.editsField)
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
}

/// Measures the saved replies on the page before the chat, at the width that the chat will have.
private struct PreparesFocusReplies: View {
    let model: ConversationModel
    @Environment(AppStore.self) private var store
    @State private var width: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let current = model.threadLayout
        let request = FocusReplyLayouts.Request(sources: current.replySources, baseURL: store.baseURL,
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
    @State private var scroll = ConversationThreadScroll()
    @State var openedRows = ConversationOpenedRows()
    private var requests: [ConversationStatus.RequestIdentity] {
        readOnly ? [] : model.pendingRequests
    }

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
        let request = FocusReplyLayouts.Request(sources: current.replySources, baseURL: store.baseURL,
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
        .task(id: model.conversationID) {
            loadingLineDue = false
            do { try await Task.sleep(for: .seconds(1)); loadingLineDue = true } catch {}
        }
    }

    private func entries(_ layout: ConversationThreadLayout) -> [ThreadEntry] {
        let requests = self.requests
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
        for row in layout {
            if requests.contains(where: { $0.rowKey == row.item?.key }) { continue }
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
                note: note(row), handoff: reduceMotion ? nil : layout.bubbleTurn[row.id], readOnly: readOnly, lens: model.lens)))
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
                ConversationStatusLineView(line: .init(mark: .icon(.info), words: "Some diagnostic history expired."))
                    .padding(.bottom, 16).accessibilityIdentifier("conversation-diagnostics-expired")
            case .earlier(let loading):
                Button("Earlier messages") { Task { await model.loadOlder(using: store.client) } }
                    .conversationMetadata().foregroundStyle(PanelsTheme.Item.action)
                    .disabled(loading).frame(maxWidth: .infinity, minHeight: 44).padding(.bottom, 16)
            case .loading(let failed):
                ConversationStatusLineView(line: .init(mark: .icon(.info), words: failed ? "Messages did not load. The app tries again." : "Loading messages"))
                    .padding(.bottom, 16)
                    .accessibilityIdentifier("conversation-transcript-loading")
            case .divider:
                Rectangle().fill(PanelsTheme.muted).frame(width: 28, height: 2)
                    .padding(.top, 4)
                    .frame(height: ConversationThreadLayout.dividerHeight, alignment: .top)
                    .accessibilityHidden(true)
            case .workHead(let turn, let unknown):
                workHead(turn, activityUnknown: unknown)
            case .row(let row, let steps, let unknown, let note, let handoff, _, _):
                threadRow(row, steps: steps, activityUnknown: unknown, note: note, wait: entry.wait)
                    .environment(\.focusHandoff, handoff.map { FocusHandoff(turn: $0, clock: clockSize) })
            case .stopped:
                ConversationStatusLineView(line: .init(mark: .icon(.stop), words: "Stopped before it finished"))
                    .accessibilityIdentifier("conversation-stopped-without-ending")
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, model.lens == .focus ? PanelsTheme.Focus.threadInset : 20)
        .font(ConversationTypography.body)
        .foregroundStyle(PanelsTheme.text)
        .tint(PanelsTheme.accent)
        // Every row that opens is a button in the thread. Each tells the thread before it acts.
        .buttonStyle(ConversationThreadButtonStyle())
        .environment(\.conversationRowTap, ConversationRowTap { scroll.tap() })
        .environment(\.conversationOpenedRows, openedRows)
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
            cell: cell)
            // Messages scroll under the bar and fade into the page there.
            .ignoresSafeArea(.container, edges: .top)
            .sheet(isPresented: $choosingModel) { ConversationModelSheet(model: model, owner: owner) }
            .background { VisibleConversationRows(scroll: scroll, model: model, openedRows: openedRows) }
            .onAppear { appeared = true }
            .onDisappear {
                appeared = false
                scroll.visibleRowIDs = []
                model.setVisibleRows([])
                model.setThreadMoving(false)
                model.credentialDrafts.clearSecrets()
            }
            .onChange(of: model.showDeferredLatest) { _, delayed in
                if delayed && appeared && !scroll.moving && scroll.policy.shouldFollowContent {
                    model.resumeWindowIfReady(followingLatest: true)
                }
            }
            .onChange(of: model.conversationID) { _, _ in
                model.setThreadMoving(false)
                openedRows.clear()
                scroll.reset()
            }
            .task(id: readBoundary) { await model.acknowledgeOpenChat(active: reading, using: store.client) }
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
            if let note = row.drawnNote { messageNote(row, note: note) }
            if let wait {
                Text(wait).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize, relativeTo: .footnote)
                    .foregroundStyle(PanelsTheme.Item.system)
                    .padding(.top, 6)
                    .transition(.opacity)
                    .accessibilityIdentifier("conversation.waits")
            }
        }
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: wait)
        .frame(maxWidth: .infinity, alignment: row.own ? .trailing : .leading)
    }
}


/// A backend's mark in a 16-point frame: the bundled mark, the driver's PNG icon, or its
/// initials. With no backend at all the frame stays clear, so nothing moves.
struct ConversationBackendMark: View {
    let backend: String?
    @Environment(AppStore.self) private var store
    @State private var picture: UIImage?
    @State private var pictureURL: URL?
    @State private var failedURL: URL?
    private var mark: DriverMark? {
        backend.map { key in DriverMark.resolve(key: key, catalog: store.drivers, bundled: { UIImage(named: $0) != nil }, server: store.baseURL) }
    }
    var body: some View {
        let mark = self.mark
        Group {
            switch mark {
            case .bundled(let name)?:
                // The asset's own rendering intent decides tinting.
                Image(name).resizable().scaledToFit()
            case .remote(let url, let template)?:
                if pictureURL == url, let picture {
                    // The rendering mode rides on the UIImage itself: a segmented Picker turns
                    // each segment into a UIImage and drops SwiftUI's .renderingMode, which
                    // would tint a full-colour picture as a template.
                    Image(uiImage: picture.withRenderingMode(template ? .alwaysTemplate : .alwaysOriginal))
                        .renderingMode(template ? .template : .original).resizable().scaledToFit()
                } else if failedURL == url {
                    initials(DriverMark.initials(backend ?? ""))
                } else { Color.clear }
            case .initials(let text)?: initials(text)
            case nil: Color.clear
            }
        }
        .frame(width: 16, height: 16)
        .accessibilityLabel(backend.map { store.backendLabel($0) } ?? "")
        .accessibilityHidden(backend == nil)
        .task(id: mark) {
            guard case .remote(let url, _)? = mark, pictureURL != url else { return }
            if let cached = DriverIconCache.pictures[url] { picture = cached; pictureURL = url; return }
            do {
                let data = try await store.client.driverIcon(url)
                guard let image = UIImage(data: data) else { throw URLError(.cannotDecodeContentData) }
                DriverIconCache.pictures[url] = image
                picture = image; pictureURL = url
            } catch {
                if !Task.isCancelled { failedURL = url }
            }
        }
    }
    private func initials(_ text: String) -> some View {
        RoundedRectangle(cornerRadius: PanelsTheme.Radius.sm).fill(PanelsTheme.recessed)
            .overlay(Text(text).font(.caption2).lineLimit(1).minimumScaleFactor(0.5))
    }
}

/// Driver icons fetched this session, keyed by their versioned URL.
@MainActor enum DriverIconCache {
    static var pictures: [URL: UIImage] = [:]
}

struct ConversationModelSheet: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(owner, machineID: model.presentedMachineId) }
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    private var locked: Bool { model.conversationID != nil }

    private func start(_ backends: [TicketBackend]) -> ModelChoice {
        let current = DriverCatalog.composerBackend(model.backendKey, in: store.drivers)
        // A chosen agent stays. Without one, the sheet starts on an agent that can be picked.
        let card = locked ? nil : backends.first { $0.id == current && (model.backendKey != nil || $0.selectable) }
            ?? backends.first(where: \.selectable)
        let backend = locked ? model.backendKey ?? "" : card?.id ?? ""
        let sameBackend = backend == model.backendKey
        return ModelChoice(backend: backend, model: (sameBackend ? model.selectedModel : nil) ?? "",
                           effort: (sameBackend ? model.reasoningEffort : nil) ?? card?.defaultReasoningEffort ?? "")
    }
    var body: some View {
        NavigationStack {
            Form {
                ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saved: model.backendKey, locked: locked,
                                    canUse: !locked || picks.backend == model.backendKey) { card in
                    model.choose(picks, on: card)
                    Haptics.play(.success); dismiss()
                }
            }.panelsScreen().modifier(ServerConnectionBannerInset()).navigationTitle("Model").navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
                .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, saved: model.backendKey, start: start))
        }.presentationDragIndicator(.visible)
    }
}

extension View {
    func conversationNavigation(owner: ConversationOwner, conversationID: String?, refreshError: String? = nil, retry: (() async -> Void)? = nil, textEntry: ScreenTextEntryContext? = nil, passesKeyboard: Bool = true) -> some View {
        modifier(ConversationNavigation(owner: owner, conversationID: conversationID, refreshError: refreshError, retry: retry, textEntry: textEntry, passesKeyboard: passesKeyboard))
    }
}

#if DEBUG
struct ConversationSmokeView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var refreshError: String?
    @State private var path: [AppRoute] = []
    @State private var savedReviewWork = ReviewSavedWork()
    @State private var reviewSession = ReviewSession()
    var body: some View {
        RouteStack(path: $path) {
            ScrollView {
                VStack(alignment: .leading, spacing: 24) {
                    Text(RoleName.boss).font(PanelsTheme.TypeScale.detailTitle)
                    Text("Keep the whole operation in view.").foregroundStyle(PanelsTheme.faint)
                    ForEach(0..<12) { Text("Worker \($0 + 1)").frame(maxWidth: .infinity, minHeight: 50, alignment: .leading); Divider() }
                    NavigationLink("Worker details") {
                        Text("Worker details").frame(maxWidth: .infinity, maxHeight: .infinity)
                            .panelsScreen().modifier(ServerConnectionBannerInset()).navigationTitle("Worker details")
                    }
                }.padding(.horizontal, 20)
            }.accessibilityIdentifier("conversation-page").panelsScreen().conversationNavigation(owner: .chief, conversationID: "stub", refreshError: refreshError, retry: refresh)
                .screenLoadState(RoleName.boss, hasContent: true, error: refreshError, retry: refresh)
                .task {
                    while !Task.isCancelled {
                        await refresh()
                        do { try await Task.sleep(for: .milliseconds(700)) } catch { return }
                    }
                }
        }
        .environment(savedReviewWork)
        .environment(reviewSession)
        .task(id: "outbox:\(store.baseURL):\(scenePhase == .active)") {
            if scenePhase == .active { await Outbox.shared.run(api: store.client) }
        }
    }
    private func refresh() async {
        do { _ = try await store.client.chiefConversation(); refreshError = nil }
        catch { if !Task.isCancelled { refreshError = ServerReadFailure.note(error) } }
    }
}
#endif

struct ConversationCamera: UIViewControllerRepresentable {
    enum Capture { case photo(UIImage), video(URL), failure(String) }
    let completed: (Capture?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(completed: completed) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera; picker.delegate = context.coordinator
        picker.mediaTypes = [UTType.image.identifier, UTType.movie.identifier]
        picker.videoQuality = .typeHigh
        return picker
    }
    func updateUIViewController(_ controller: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let completed: (Capture?) -> Void
        init(completed: @escaping (Capture?) -> Void) { self.completed = completed }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { completed(nil) }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            if let video = info[.mediaURL] as? URL {
                // Keep the picker open until its movie has a private copy.
                let destination = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
                    .appendingPathExtension(video.pathExtension)
                Task {
                    do {
                        try await Task.detached(priority: .userInitiated) {
                            try FileManager.default.copyItem(at: video, to: destination)
                        }.value
                        completed(.video(destination))
                    } catch { completed(.failure(error.localizedDescription)) }
                }
            } else if let image = info[.originalImage] as? UIImage { completed(.photo(image)) }
            else { completed(nil) }
        }
    }
}

extension ConversationThread {
    /// A failed step restarts the Worker. The queue can drop a message of the User.
    @ViewBuilder func messageNote(_ row: ConversationRow, note: String) -> some View {
        let step = row.body?.workerStep != nil
        let sessionMissing = row.body?.savedSessionMissing == true
        let line: (failed: Bool, words: String) = if step, let body = row.body {
            (true, ConversationItemPresentation.stepFailure(body) + (sessionMissing ? "\n" + ConversationDelivery.savedSessionMissing : ""))
        } else {
            ConversationItemPresentation.undeliveredLine(note)
        }
        HStack(spacing: 8) {
            if !step { Spacer(minLength: 0) }
            // The dot is part of the words, so it stays beside them when they wrap.
            Group {
                if line.failed {
                    Text("\(Text(Image(systemName: "circle.fill")).font(.system(size: 6)).foregroundStyle(PanelsTheme.Item.failure).baselineOffset(2))\u{2009}\u{2009}\(line.words)")
                } else { Text(InlineMarkdown.label(line.words)) }
            }
            .foregroundStyle(PanelsTheme.Item.system).multilineTextAlignment(step ? .leading : .trailing)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityLabel(InlineMarkdown.label(line.words))
            if step, !readOnly {
                if !sessionMissing, case .ticket(let id) = owner {
                    WorkerRestartButton(ticketID: id, label: "Try again")
                        .foregroundStyle(PanelsTheme.Item.action)
                }
                Menu {
                    Button("Copy error") { UIPasteboard.general.string = row.body?.refusalDetail ?? note }
                } label: {
                    ConversationItemIcon(mark: .icon(.dots)).foregroundStyle(PanelsTheme.Item.quiet)
                        .frame(width: 32, height: model.lens == .focus ? 20 : 44).contentShape(Rectangle())
                }
                .accessibilityLabel("More actions for this message")
                .accessibilityIdentifier("conversation.message-menu")
            }
        }
        .panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
        .padding(.top, model.lens == .focus ? 6 : 8)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier(line.failed ? "conversation.refused" : "conversation.message-note")
    }
}
