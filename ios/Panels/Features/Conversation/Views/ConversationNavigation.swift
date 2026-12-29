import SwiftUI

enum ConversationLayout {
    /// With the bar at the side, the message box is as wide as the page text.
    static func restingInset(barAtSide: Bool) -> CGFloat { barAtSide ? AgentPageLayout.gutter : 34 }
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
    /// The reader's place in each owner's chat. The page and the full conversation can have different
    /// models when the iPhone Duo opens or closes.
    @ObservationIgnored private var places: [ConversationOwner: ConversationThreadPlace] = [:]
    func place(for owner: ConversationOwner) -> ConversationThreadPlace {
        if let place = places[owner] { return place }
        let place = ConversationThreadPlace()
        places[owner] = place
        return place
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
    @Environment(PageFrame.self) private var frame: PageFrame?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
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
    /// The chat is open inside this page, on an opened iPhone Duo.
    private var chatOpen: Bool { pageVisible && frame?.openChat == owner }
    /// The place of this page's chat in the path. The chat stays under a file that covers it, so Back
    /// returns to the same messages.
    @State private var chatAt: Int?
    /// A chat that was open before the phone opened is there at once.
    private var still: Bool { reduceMotion || frame?.turning == true }
    private var chatShown: Bool { chatOpen || chatAt.map { frame?.chats[$0] == owner } == true }

    @ViewBuilder func body(content: Content) -> some View {
        if let textEntry { navigation(content: content, textEntry: textEntry) }
        else { ScreenTextEntryScope { textEntry in navigation(content: content, textEntry: textEntry) } }
    }

    private func navigation(content: Content, textEntry: ScreenTextEntryContext) -> some View {
        content
            .accessibilityHidden(chatShown)
            .overlay {
                if chatShown {
                    ConversationInPage(owner: owner, model: model, visible: pageVisible)
                        .transition(still ? .identity : .modifier(active: OpensUp(shown: 0), identity: OpensUp(shown: 1)))
                }
            }
            .animation(still ? nil : RegularStaffTiming.move.animation, value: chatShown)
            .onChange(of: chatOpen, initial: true) { _, open in if open { chatAt = frame?.openChatAt } }
            .safeAreaInset(edge: .bottom, spacing: 0) {
                if pageVisible {
                    AfterSidebarClose(room: surfaceHeight) {
                        ConversationSurface(owner: owner, conversationID: conversationID, isPage: false,
                                            active: !(conversationModels?.openPages.contains(owner) ?? false),
                                            open: {
                                                if chatOpen { frame?.closeChat() }
                                                else if frame?.beside == true { open() }
                                                else if passesKeyboard, ConversationKeyboard.shared.keepsKeyboard(for: owner) { open() }
                                                else { textEntry.endEditingBeforeNavigation { open() } }
                                            },
                                            model: model, speech: speech, refreshError: refreshError, retry: retry,
                                            passesKeyboard: passesKeyboard, beside: frame?.beside == true, chatOpen: chatOpen)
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

/// The chat opens up from the message field, as on the desktop.
private struct OpensUp: ViewModifier, @preconcurrency Animatable {
    var shown: CGFloat
    var animatableData: CGFloat { get { shown } set { shown = newValue } }
    func body(content: Content) -> some View {
        content.mask { GeometryReader { Rectangle().offset(y: $0.size.height * (1 - shown)).ignoresSafeArea() } }
    }
}

/// The messages over their page. The page's own message field stays below them, so its words and
/// the keyboard stay too.
private struct ConversationInPage: View {
    let owner: ConversationOwner
    let model: ConversationModel
    /// False while another page covers this one.
    let visible: Bool
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var scrolledFromTop: CGFloat = 0

    var body: some View {
        VStack(spacing: 0) {
            ConversationPlaceLine(owner: owner).frame(minHeight: 44)
                .padding(.horizontal, AgentPageLayout.gutter).besideWidth(true)
            if TicketMachine.isExternal(model.machineLocale) {
                TicketMachineLabel(locale: model.machineLocale, machineId: model.presentedMachineId, selectable: true)
                    .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(.horizontal, AgentPageLayout.gutter).besideWidth(true)
            }
            ConversationThread(model: model, owner: owner, readOnly: archived, active: visible && scenePhase == .active && !store.contentCovered,
                               scrolledFromTop: $scrolledFromTop)
                .besideWidth(true)
                .overlay(alignment: .top) { ConversationTopFade(underBar: false, scrolledFromTop: scrolledFromTop, ground: RegularStaffTheme.Web.surface) }
        }
        .background(RegularStaffTheme.Web.surface.ignoresSafeArea())
        .toolbar { ToolbarItem(placement: .topBarTrailing) { ConversationActions(owner: owner, model: model, archived: archived).tint(RegularStaffTheme.Web.text) } }
        .accessibilityElement(children: .contain).accessibilityIdentifier("conversation-in-page")
    }

    private var archived: Bool { store.archivedManager(of: owner) != nil }
}

/// The page's top line, which the page's name joins while its chat is open.
private struct ConversationPlaceLine: View {
    let owner: ConversationOwner
    @Environment(AppStore.self) private var store
    @Environment(PageFrame.self) private var frame: PageFrame?

    var body: some View {
        HStack(spacing: 6) {
            switch owner {
            case .chief: face(.chief); name(store.chief?.label ?? RoleName.boss)
            case .manager(let id): face(.manager(id)); name(store.presentation?.managersById[id]?.title ?? RoleName.manager)
            case .ticket(let id):
                let ticket = store.presentation?.ticketsById[id]
                let detail = store.resources.handle(TicketResources.detail(id)).value?.detail
                let manager = ticket?.managerId ?? detail?.managerId
                let title = manager.flatMap { store.presentation?.managersById[$0]?.title } ?? detail?.managerTitle ?? store.chief?.label ?? RoleName.boss
                Button { frame?.select(manager.map { .manager($0) } ?? .chief) } label: {
                    HStack(spacing: 6) { face(manager.map { .manager($0) } ?? .chief); Text(InlineMarkdown.label(title)).lineLimit(1) }
                        .frame(minHeight: 28).contentShape(Rectangle())
                }.buttonStyle(.plain).layoutPriority(1)
                Image(systemName: "chevron.right").font(.system(size: 9, weight: .semibold)).accessibilityHidden(true)
                name(ticket?.title ?? detail?.title ?? "")
            }
            Spacer(minLength: 0)
        }
        .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
        .frame(minHeight: 34)
    }

    private func face(_ owner: AvatarOwner) -> some View { FeltAvatarView(owner: owner, size: 20, role: .still) }
    private func name(_ text: String) -> some View {
        Text(InlineMarkdown.label(text)).fontWeight(.semibold).foregroundStyle(RegularStaffTheme.Web.strong).lineLimit(1).truncationMode(.tail)
    }
}

/// The ⋯ of a conversation, on its own page and inside its owner's page.
private struct ConversationActions: View {
    let owner: ConversationOwner
    let model: ConversationModel
    var linked = false
    let archived: Bool
    var startedNew: () -> Void = {}
    @State private var resetID: String?
    @State private var resetting = false
    @State private var resetNote: String?
    @State private var resetAction = ConfirmedAction()
    @Environment(AppStore.self) private var store
    @Environment(\.conversationModels) private var conversationModels

    var body: some View {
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
            BarIcon("Conversation actions", systemImage: "ellipsis")
        }
        .tint(RegularStaffTheme.text)
        .accessibilityLabel("Conversation actions")
        .accessibilityIdentifier("conversation-actions")
        .accessibilityValue(model.lens.rawValue.capitalized)
        .confirmationDialog("New conversation?", isPresented: Binding(
            get: { resetID != nil }, set: { if !$0 { resetID = nil; model.newConversationFor = nil } }
        ), titleVisibility: .visible, presenting: resetID) { [message = model.newConversationFor] id in
            Button("New conversation", role: .destructive) { reset(id, taking: message) }
            Button("Cancel", role: .cancel) {}
        } message: { _ in Text(model.resetWarning(takesMessage: model.newConversationFor != nil)) }
        .onChange(of: model.asksForNewConversation) { _, asks in
            guard asks else { return }
            model.asksForNewConversation = false
            if !resetting { resetID = model.conversationID }
        }
        .onChange(of: model.newConversationFor) { _, message in
            guard message != nil else { return }
            if resetting || model.conversationID == nil { model.newConversationFor = nil } else { resetID = model.conversationID }
        }
        .alert("New conversation", isPresented: Binding(get: { resetNote != nil }, set: { if !$0 { resetNote = nil } })) {
            Button("OK") {}
        } message: { Text(resetNote ?? "") }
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
                    startedNew()
                    if let message { model.editFailed(message) }
                    model.didResetConversation(id)
                    if linked { conversationModels?.model(for: owner)?.didResetConversation(id) }
                }
            } catch { resetNote = ServerActionFailure.message(error) }
        }
    }
}

/// The full conversation, a page of its own on the destination's path.
struct ConversationScreen: View {
    let owner: ConversationOwner
    let conversationID: String?
    /// A link to one exact conversation reads as history once another is current.
    let linked: Bool
    /// A linked conversation reads on its own; otherwise the page shares its owner's docked model.
    @State private var startedNew = false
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
    private var archived: Bool { store.archivedManager(of: owner) != nil }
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
                        ConversationActions(owner: owner, model: model, linked: linked, archived: archived) { startedNew = true }
                    }
                }
        }
        .onAppear {
            guard !linked else { return }
            conversationModels?.setPageOpen(true, for: owner)
            if sharedModel == nil { sharedModel = model }
            if sharedSpeech == nil { sharedSpeech = speech }
        }
        .onDisappear { if !linked { conversationModels?.setPageOpen(false, for: owner) } }
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in speech.preserve(); ownModel = ConversationModel(); ownSpeech = VoiceRecorder(); sharedModel = nil; sharedSpeech = nil }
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

extension View {
    func conversationNavigation(owner: ConversationOwner, conversationID: String?, refreshError: String? = nil, retry: (() async -> Void)? = nil, textEntry: ScreenTextEntryContext? = nil, passesKeyboard: Bool = true) -> some View {
        modifier(ConversationNavigation(owner: owner, conversationID: conversationID, refreshError: refreshError, retry: retry, textEntry: textEntry, passesKeyboard: passesKeyboard))
    }
}
