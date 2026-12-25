import SwiftUI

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
                        .onChange(of: model.asksForNewConversation) { _, asks in
                            guard asks else { return }
                            model.asksForNewConversation = false
                            if !resetting { resetID = model.conversationID }
                        }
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
