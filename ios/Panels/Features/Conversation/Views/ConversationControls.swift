import SwiftUI

/// A change to the request or queue updates the controls without rebuilding
/// the conversation surface and its connection tasks during a scroll.
struct ConversationControls: View {
    let model: ConversationModel
    let owner: ConversationOwner
    let isPage: Bool
    /// Also in the chat inside a page, on an opened iPhone Duo.
    var showsSavedAccount = false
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
    /// An ask of the running turn comes first.
    private var connectionAsk: ConversationBody? { request == nil ? model.connectionAsk : nil }
    private var shownDecision: ReviewAskDecision? { connectionAsk == nil ? decision : model.connectionDecision }
    private var request: ConversationStatus.RequestIdentity? { model.pendingRequests.first }
    /// While the request loads, or its answer is on its way, the box says nothing new.
    private var requestLoads: Bool { isPage && decision?.loaded != true && decision?.error == nil }
    private var messageLabel: String? {
        guard let request, !requestLoads, decision?.saved != true else { return nil }
        if isPage, request.kind == "user_input", decision?.loaded != true {
            return "Message only. Question unavailable"
        }
        return model.effectiveDeliveryMode == "send_now" ? "Send this message now" : "Hold this message until the turn ends"
    }

    private var question: ReviewAskState.Question? {
        guard isPage, let decision, let input = decision.userInput, input.requestId == request?.requestId,
              input.questions.indices.contains(decision.chatQuestionIndex) else { return nil }
        return input.questions[decision.chatQuestionIndex]
    }
    private var answer: ComposerDraft? { decision?.saved == true || decision?.unconfirmed == true ? nil : question.flatMap { decision?.editors[$0.questionId] } }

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
        } else if let ask = connectionAsk, let permission = ask.connectionPermission, let decision = model.connectionDecision, let id = model.conversationID {
            if isPage {
                AgentAskForm(decision: decision, textLimit: questionHeight, current: { model.conversationID == id && model.connectionDecision === decision },
                             reload: {}, resolved: { Haptics.play(.success) }, optionsMeasured: { permissionButtonsHeight = $0 })
                    .onChange(of: ask.cardId, initial: true) { _, _ in
                        decision.loadConnection(.init(isRunning: true, pendingPermissionAsk: permission, pendingUserInput: nil), id: id, owner: owner, api: store.client)
                    }
            } else {
                Button("Review permission", action: open).buttonStyle(ReviewButtonStyle()).padding(.horizontal, AgentPageLayout.gutter)
            }
        }
    }

    // The viewport excludes the navigation bar, machine lines and keyboard. Reserve the measured
    // tray and editor, the card insets and either the picker or the measured permission buttons.
    // At accessibility sizes the whole request scrolls, so its tall buttons leave the text its room.
    private var questionHeight: CGFloat {
        let actions: CGFloat = shownDecision?.permission == nil ? 0 : typeSize.isAccessibilitySize ? 50 : max(46, permissionButtonsHeight) + 4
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
        return request != nil || connectionAsk != nil || ConversationLayout.usesCard(answer ?? model.composer, speech, showsWaitSubtitle: showsWaitSubtitle)
    }

    private var editorLines: CGFloat {
        guard isPage, keyboardUp, request != nil || connectionAsk != nil else { return 5 }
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
        return ConversationComposer(model: editor ?? model.composer, owner: owner, reviewReply: editor != nil,
            placeholder: connectionAsk == nil && (request == nil || requestLoads) ? nil : "Or write a reply",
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
            .scrollClipDisabled(request == nil && connectionAsk == nil)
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
            if showsSavedAccount { SavedAccountLine(model: model, owner: owner) }
            VStack(spacing: -8) {
                if isPage, !model.waitingPrompts.isEmpty {
                    let catalog = store.modelCatalog(model.composer.persistenceOwner ?? .chief, machineID: model.presentedMachineId)
                    ConversationQueueTray(model: model, backend: catalog.value?.backends.first { $0.id == model.backendKey },
                                          keyboardUp: keyboardUp, card: card,
                                          changingID: changingQueue, change: changeQueue, edit: editQueued)
                        .resourceDemand(catalog)
                        .transition(.queueFold)
                }
                // The messages end at the box's top edge, so they move with the box.
                ComposerRoom(card: card, sends: model.ownSends, progress: card ? 1 : 0) { composer }
                    .animation(reduceMotion || !isPage ? nil : RegularStaffTiming.move.animation, value: card)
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
    private var requestScrolls: Bool { isPage && typeSize.isAccessibilitySize && (request != nil || connectionAsk != nil) }

    @ViewBuilder private var commands: some View {
        if answer == nil, let query = model.composer.commandQuery, let id = model.conversationID {
            ConversationCommands(model: model.composer, id: id, query: query)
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
