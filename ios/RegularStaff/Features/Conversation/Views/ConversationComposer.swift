import SwiftUI
import UniformTypeIdentifiers
import ImageIO

extension ConversationLayout {
    @MainActor static func usesCard(_ model: ComposerDraft, _ speech: VoiceRecorder, showsWaitSubtitle: Bool = false) -> Bool {
        let showingRing = speech.phase == .saved && speech.showingRing && !showsWaitSubtitle
        let bar = speech.starting || speech.phase == .recording || showingRing
        guard !bar else { return false }
        let chip = speech.phase == .failed || speech.phase == .saved
        return !model.draft.isEmpty || !model.attachments.isEmpty || chip
    }
}

private struct PressReport: ButtonStyle {
    @Binding var pressed: Bool
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .onChange(of: configuration.isPressed) { _, down in pressed = down }
            .onDisappear { pressed = false }
    }
}

private struct Standing: ViewModifier {
    let shown: Bool
    func body(content: Content) -> some View {
        content.opacity(shown ? 1 : 0).allowsHitTesting(shown).accessibilityHidden(!shown)
    }
}

struct ConversationComposer: View {
    private static let controlsRoom: CGFloat = 45
    @Bindable var model: ComposerDraft
    let owner: ConversationOwner
    var reviewDecision: ReviewMessageDecision?
    private var answers: ReplyAnswers {
        if let reviewDecision { return reviewDecision.replyAnswers }
        if !reviewReply, let chatTurn { return chatTurn.replyAnswers }
        return .init()
    }
    @State private var answerPress = PressedWords()
    var reviewReply = false
    var placeholder: String? = nil
    var sendReply: (() -> Void)? = nil
    var replySendDisabled = false
    var replySendError: String?
    var statusNote: String?
    /// Words that are back in this box, or a decision that came back with them.
    var undelivered: Undelivered? = nil
    /// The box still holds exactly what was refused.
    var triesAgain = false
    var actUndelivered: (Undelivered.Action) -> Void = { _ in }
    var onCaptureChanged: ((Bool) -> Void)? = nil
    var answeringQuestion = false
    var chatTurn: ConversationModel?
    var editorLines: CGFloat = 5
    private var preparingPhoto: Bool { model.preparingPhoto || (!reviewReply && chatTurn?.preparingOutgoingID != nil) }
    private var sendLabel: String {
        if triesAgain { return "Try again" }
        if waiting, let statusNote { return statusNote }
        guard answeringQuestion else { return "Send message" }
        return chatTurn == nil ? "Send answer" : "Send this answer"
    }
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.barAtSide) private var barAtSide
    @State var speech = VoiceRecorder()
    var refreshError: String?
    var retry: (() async -> Void)?
    var passesKeyboard = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var iconSize = 18.0
    @State private var modelSheet: ConversationModel?
    @State private var picking = AttachmentPicking()
    @State private var dropTargeted = false
    @Environment(\.screenTextEntry) private var textEntry
    @State private var inputID = UUID()
    @State private var commandRequest = 0
    /// The dock stays alive under the chat page and shows the same model.
    @State private var onScreen = false
    @State private var primaryPressed = false
    @State private var undeliveredOpen = false
    private var waiting: Bool { chatTurn?.pendingRequests.isEmpty == false }
    private var voiceWaitSubtitle: String? {
        guard speech.phase == .saved else { return nil }
        return store.serverConnection.banner?.voiceWaitSubtitle
    }
    private var showingVoiceRing: Bool { speech.phase == .saved && speech.showingRing && voiceWaitSubtitle == nil }
    private var showsVoiceChip: Bool { speech.phase == .failed || (speech.phase == .saved && !showingVoiceRing) }
    private var hasPendingVoice: Bool { speech.phase != .idle || model.hasPendingVoice }
    private var canStop: Bool { (waiting || chatTurn?.lastKnownStatus?.turnRunning == true) && !capturingSpeech }
    private var written: Bool {
        !answers.tiles.isEmpty || model.hasDraft || preparingPhoto || (answeringQuestion && chatTurn?.askDecision?.started == true)
    }
    private var stopsTurn: Bool { canStop && !written }
    private var card: Bool { !answers.tiles.isEmpty || waiting || ConversationLayout.usesCard(model, speech, showsWaitSubtitle: speech.phase == .saved && voiceWaitSubtitle != nil) }
    private var capturingSpeech: Bool { speech.starting || speech.phase == .recording || showingVoiceRing }
    private var replySending: Bool { reviewReply && model.sending }

    var body: some View {
        composer
        .sheet(isPresented: Binding(get: { modelSheet != nil }, set: { if !$0 { modelSheet = nil } })) {
            if let modelSheet { ConversationModelSheet(model: modelSheet, owner: owner) }
        }
        .modifier(AttachmentPickers(picking: $picking, multiple: chatTurn != nil))
        .onChange(of: capturingSpeech) { _, capturing in
            if capturing { textEntry?.endEditing() }
            onCaptureChanged?(capturing)
        }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { speech.preserve() } else { restoreVoice() }
        }
        .onAppear {
            onScreen = true
            speech.shown(by: inputID)
            restoreVoice()
            if passesKeyboard, ConversationKeyboard.shared.keepsKeyboard(for: owner) { textEntry?.requestFocus(inputID) }
        }
        .onChange(of: model.voiceDraftID) { _, _ in restoreVoice() }
        .onChange(of: LocalStore.shared.outgoingRevision(LocalStore.server(store.baseURL))) { _, _ in model.refreshPendingVoice(); restoreVoice() }
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in speech.preserve(); restoreVoice() }
        .onChange(of: textEntry?.focus.wrappedValue == inputID) { _, focused in
            ConversationKeyboard.shared.focusChanged(focused, owner: owner, input: inputID, passes: passesKeyboard)
        }
        // One haptic for each reason that appears, whatever caused it. A sent message that the
        // server refuses later also comes back to this composer with its reason.
        .onChange(of: model.sendError ?? chatTurn?.composer.sendError) { _, reason in
            if onScreen, reason != nil { Haptics.play(.error) }
        }
        .onDisappear { onScreen = false; speech.hidden(by: inputID) }
    }

    @ViewBuilder private var feedback: some View {
        if let sendError = replySendError ?? model.sendError {
            ComposerReason(text: sendError).preference(key: CardErrors.self, value: replySendError.map { [$0] } ?? [])
        }
        if answeringQuestion, let chatTurn {
            if let error = chatTurn.composer.sendError {
                ComposerReason(text: error)
            }
            if let error = chatTurn.error {
                Text(error).foregroundStyle(RegularStaffTheme.Web.error)
            }
            if let refreshError, refreshError != chatTurn.error {
                Text(refreshError).foregroundStyle(RegularStaffTheme.Web.error)
            }
        }
        if let error = (speech.phase == .failed ? nil : speech.error) ?? (reviewReply ? nil : chatTurn?.error) ?? (answeringQuestion ? nil : refreshError) {
            HStack(alignment: .center) {
                Text(error).frame(maxWidth: .infinity, alignment: .leading)
                Button("Try again") {
                    Task {
                        if speech.phase != .failed, speech.error != nil { startVoice() }
                        else {
                            await retry?()
                            await chatTurn?.refresh(using: store.client, transcript: true)
                        }
                    }
                }.frame(minHeight: 44)
            }.font(reviewReply ? RegularStaffTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(RegularStaffTheme.muted)
                .accessibilityIdentifier("conversation-error")
        }
        let reply = answers
        if !reply.tiles.isEmpty || !model.attachments.isEmpty || preparingPhoto {
            ConversationAttachmentTray(reply: reply, pieces: model.attachments, inPreparation: model.filesInPreparation,
                preparing: model.preparingDraftPhotos, conversationText: !reviewReply,
                removeInPreparation: { model.removeInPreparation($0) }) { index in
                guard model.attachments.indices.contains(index) else { return }
                model.attachments.remove(at: index)
            }
        }
        if let statusNote {
            Text(statusNote).frame(maxWidth: .infinity, alignment: .leading).font(reviewReply ? RegularStaffTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(RegularStaffTheme.muted)
        }
    }

    private var composer: some View {
        VStack(spacing: 0) {
            VStack(spacing: 8) { feedback }
                .padding(.horizontal, 16)
                .padding(.top, chatTurn != nil && statusNote != nil ? 6 : 0)
            ZStack(alignment: .bottom) {
                if capturingSpeech {
                    Color.clear.frame(height: ConversationLayout.restingHeight)
                } else {
                    VStack(spacing: 0) {
                        if showsVoiceChip {
                            voiceChip.padding(.horizontal, 12).padding(.top, 10)
                        }
                        field.padding(.horizontal, card ? 16 : 46)
                            .padding(.top, showsVoiceChip ? 8 : waiting ? 5 : card ? 14 : 12).padding(.bottom, waiting ? 0 : card ? 7 : 12)
                        if card {
                            if typeSize.isAccessibilitySize && !reviewReply {
                                VStack(alignment: .leading, spacing: 4) { configurationControls }
                                    .padding(.horizontal, 12)
                            }
                            Color.clear.frame(height: Self.controlsRoom)
                        }
                    }
                }
                controls
            }
            .frame(minHeight: waiting ? 72 : card ? ConversationLayout.cardHeight : ConversationLayout.restingHeight)
        }
        .background(RegularStaffTheme.composer, in: RoundedRectangle(cornerRadius: card ? 22 : 24))
        .overlay(RoundedRectangle(cornerRadius: card ? 22 : 24).stroke(RegularStaffTheme.border))
        .overlay {
            if dropTargeted { RoundedRectangle(cornerRadius: card ? 22 : 24).stroke(RegularStaffTheme.accent, lineWidth: 2) }
        }
        .onDrop(of: [.image], isTargeted: $dropTargeted) { providers in
            guard !capturingSpeech else { return false }
            model.sendError = nil
            for provider in providers { receiveImage(provider, fallbackName: "Dropped image") }
            return true
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-input-box")
        .padding(.horizontal, reviewReply && chatTurn == nil ? 0 : card ? ConversationLayout.cardInset : ConversationLayout.restingInset(barAtSide: barAtSide))
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: card)
        .foregroundStyle(RegularStaffTheme.text)
    }
    private var voiceChip: some View {
        HStack(spacing: 10) {
            Image(systemName: "mic")
                .font(.system(size: min(iconSize, 22)))
                .foregroundStyle(RegularStaffTheme.muted)
            VStack(alignment: .leading, spacing: 2) {
                Text(speech.formattedDuration)
                    .font(reviewReply ? RegularStaffTheme.TypeScale.small.weight(.medium) : ConversationTypography.body.weight(.medium))
                    .monospacedDigit()
                    .foregroundStyle(RegularStaffTheme.strong)
                if speech.phase == .failed {
                    HStack(spacing: 6) {
                        Circle().fill(RegularStaffTheme.Web.error).frame(width: 6, height: 6)
                        Text(speech.error == Outbox.noSpeechNote ? Outbox.noSpeechNote : "Did not become words")
                            .font(RegularStaffTheme.TypeScale.small)
                            .foregroundStyle(RegularStaffTheme.muted)
                    }
                } else if let subtitle = voiceWaitSubtitle {
                    Text(subtitle)
                        .font(RegularStaffTheme.TypeScale.small)
                        .foregroundStyle(RegularStaffTheme.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if speech.phase == .failed {
                Button("Retry") {
                    Haptics.play(.tap)
                    Task { _ = await speech.transcribe(api: store.client) }
                }
                .font(RegularStaffTheme.TypeScale.small.weight(.medium))
                .foregroundStyle(RegularStaffTheme.strong)
                .frame(minHeight: 36)
            }
            Button {
                Haptics.play(.tap)
                speech.cancel()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(RegularStaffTheme.muted)
                    .frame(width: 36, height: 36)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Cancel recording")
        }
        .padding(.leading, 12).padding(.trailing, 4).padding(.vertical, 8)
        .background(RegularStaffTheme.chip, in: RoundedRectangle(cornerRadius: 12))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-voice-chip")
    }

    private var controls: some View {
            HStack(spacing: 0) {
                if capturingSpeech {
                    Button { Haptics.play(.tap); speech.cancel() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.accessibilityLabel("Cancel recording")
                    if speech.starting {
                        Text("Microphone…").font(reviewReply ? RegularStaffTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(RegularStaffTheme.faint)
                    } else {
                        HStack(spacing: 3) {
                            ForEach(0..<18) { index in
                                Capsule().fill(RegularStaffTheme.muted).frame(width: 2, height: 2 + CGFloat(speech.level) * CGFloat(8 + (index * 7 % 17)))
                            }
                        }.frame(maxWidth: .infinity, maxHeight: 24)
                            .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: speech.level)
                            .accessibilityLabel(speech.phase == .recording ? "Recording" : "Turning speech into text")
                        if speech.phase == .recording { Text(speech.startedAt, style: .timer).monospacedDigit().font(reviewReply ? RegularStaffTheme.TypeScale.small : ConversationTypography.body) }
                        else { RingSpinner(size: .compact) }
                    }
                    Spacer(minLength: 0)
                } else {
                    AttachmentMenu(model: model, picking: $picking, command: answeringQuestion ? nil : {
                        if !model.draft.hasPrefix("/") { model.draft = "/" + model.draft }
                        commandRequest += 1
                        textEntry?.requestFocus(inputID)
                    }) {
                        Image(systemName: "plus").font(.system(size: min(iconSize, 28)))
                            .frame(width: 36, height: 36).background(RegularStaffTheme.chip, in: Circle())
                            .frame(width: 44, height: 44)
                    }
                    .disabled(model.importsInFlight > 0)
                    .accessibilityLabel(answeringQuestion ? "Add attachment" : "Add attachment or command")
                    if !reviewReply && !typeSize.isAccessibilitySize { configurationControls.modifier(Standing(shown: card)) }
                    Spacer(minLength: 0)
                }
                if !capturingSpeech {
                    if let undelivered {
                        UndeliveredSign(undelivered: undelivered, open: $undeliveredOpen, run: act)
                            .frame(width: 44, height: 44)
                            .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.6)))
                    }
                    Button { startVoice() } label: { Image(systemName: "mic").font(.system(size: min(iconSize, 28))).frame(width: 44, height: 44) }
                        .disabled(hasPendingVoice)
                        .opacity(hasPendingVoice ? 0.38 : 1)
                        .accessibilityLabel("Record voice input")
                        .modifier(Standing(shown: card || stopsTurn))
                }
                primaryButton
            }.padding(.horizontal, card ? 1 : 2).padding(.bottom, card ? 1 : 0)
                .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: stopsTurn)
                .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: undelivered)
    }
    private func act(_ action: Undelivered.Action) {
        switch action {
        case .chooseModel: modelSheet = chatTurn
        case .copyError: UIPasteboard.general.string = undelivered?.error; Haptics.play(.success)
        default: actUndelivered(action)
        }
    }

    /// The circle stays one view, so Stop turns into Send in its place. Only the touch area over it is
    /// new for each action: a press cannot finish on a different editor or change from Send to Stop.
    private var primaryButton: some View {
        let action = primary
        let shown = answers.text
        return Group {
            if replySending { RingSpinner(size: .compact, color: RegularStaffTheme.ink) }
            else {
                // Each symbol stands in the circle. A new symbol would appear at the end of the circle's way.
                ZStack {
                    ForEach(["mic", "arrow.up", "arrow.clockwise", "stop.fill"], id: \.self) { symbol in
                        Image(systemName: symbol).font(.system(size: min(iconSize, 28), weight: .medium)).opacity(symbol == primarySymbol ? 1 : 0)
                    }
                }
            }
        }.foregroundStyle(answerIncomplete ? RegularStaffTheme.faint : RegularStaffTheme.ink)
            .frame(width: typeSize.isAccessibilitySize ? 40 : 30, height: typeSize.isAccessibilitySize ? 40 : 30)
            .background(answerIncomplete ? RegularStaffTheme.Item.control : RegularStaffTheme.strong, in: Circle())
            .opacity(primaryDisabled && hasPendingVoice && !answerIncomplete ? 0.38 : primaryPressed || primaryDisabled ? 0.5 : 1)
            .frame(width: 44, height: 44)
            .accessibilityHidden(true)
            .overlay {
                Button {
                    if case .send = action, !answerPress.take(shown: shown, now: answers.text) { return }
                    primaryAction(action)
                } label: { Color.clear.contentShape(Rectangle()) }
                    .buttonStyle(PressReport(pressed: $primaryPressed))
                    .onChange(of: primaryPressed) { _, pressed in answerPress.press(pressed, words: shown) }
                    // VoiceOver loses its place when the microphone gets a new identity.
                    .id(action == .stopRecording ? .record : action)
                    .disabled(primaryDisabled)
                    .accessibilityLabel(primaryLabel)
            }
    }

    @ViewBuilder private var configurationControls: some View {
        let catalog = store.modelCatalog(owner, machineID: chatTurn?.presentedMachineId)
        let backend = DriverCatalog.composerBackend(chatTurn?.backendKey, in: store.drivers)
        let card = catalog.value?.backends.first { $0.id == backend }
        // An older home does not name the account of a conversation, and a new one can still be without a choice.
        let account = chatTurn.flatMap { turn -> String? in
            guard let backend else { return nil }
            if let id = turn.accountID { return store.agentAccounts?.shownName(id, of: backend) }
            guard turn.conversationID == nil, turn.backendKey != nil else { return nil }
            let saved = store.savedChoice(owner)
            return catalog.value?.card(backend, account: saved?.employeeBackend == backend ? saved?.employeeAccountId : nil, in: store.agentAccounts)?.account?.name
        }
        Button { textEntry?.endEditing(); modelSheet = chatTurn } label: {
            HStack(spacing: 4) {
                ConversationBackendMark(backend: backend)
                Text(ModelName.display(chatTurn?.selectedModel, in: card) ?? "Model").lineLimit(1)
                if let account { Text(account).foregroundStyle(RegularStaffTheme.muted).lineLimit(1).truncationMode(.tail) }
            }.font(reviewReply ? RegularStaffTheme.TypeScale.small : ConversationTypography.body).padding(.horizontal, 8).padding(.vertical, 4)
                .frame(minHeight: 30).overlay(Capsule().stroke(RegularStaffTheme.border))
        }.accessibilityLabel("Choose model" + (account.map { ", account \($0)" } ?? ""))
        .resourceDemand(catalog, active: self.card)
    }

    private var field: some View {
        let prompt = placeholder ?? (reviewReply ? "Reply…" : "Message")
        return ComposerEditor(model: model, inputID: inputID, commandRequest: commandRequest, placeholder: prompt, lines: editorLines)
            .overlay(alignment: .leading) {
                Text(prompt).font(ConversationTypography.body)
                    .foregroundStyle(RegularStaffTheme.placeholder).lineLimit(1)
                    .animation(nil) { $0.opacity(model.draft.isEmpty ? 1 : 0) }
                    .allowsHitTesting(false).accessibilityHidden(true)
            }
            .modifier(ImagePaste(model: model))
            .screenTextInput(inputID)
    }
    enum Primary: Hashable {
        case stopRecording, stopTurn, record, send(ObjectIdentifier), answer(ObjectIdentifier)
    }

    var primary: Primary {
        if speech.phase == .recording { return .stopRecording }
        if stopsTurn { return .stopTurn }
        if answeringQuestion && chatTurn != nil { return .answer(ObjectIdentifier(model)) }
        return card || showingVoiceRing || written ? .send(ObjectIdentifier(model)) : .record
    }

    var primarySymbol: String {
        switch primary {
        case .stopRecording, .stopTurn: "stop.fill"
        case .send, .answer: triesAgain ? "arrow.clockwise" : "arrow.up"
        case .record: "mic"
        }
    }

    var primaryLabel: String {
        if replySending { return "Preparing reply" }
        return switch primary {
        case .stopRecording: "Stop recording"
        case .stopTurn: "Stop the turn"
        case .send, .answer: sendLabel
        case .record: "Record voice input"
        }
    }

    var answerIncomplete: Bool {
        answeringQuestion && chatTurn != nil && replySendDisabled && !replySending && speech.phase != .recording && !stopsTurn
    }

    var primaryDisabled: Bool {
        if speech.phase == .recording { return false }
        // The second tap of a double tap on Send must not stop the turn.
        if stopsTurn { return model.sending }
        return speech.starting || hasPendingVoice || model.sending || preparingPhoto ||
            model.failedAttachment != nil || (card && replySendDisabled)
    }

    func primaryAction(_ action: Primary) {
        guard action == primary, !primaryDisabled else { return }
        switch action {
        case .stopRecording:
            Haptics.play(.press)
            speech.finishRecordingForStop()
            let api = speech.boundAPI ?? store.client
            Task { _ = await speech.transcribe(api: api) }
        case .record: startVoice()
        case .stopTurn: stopTurn()
        case .answer:
            guard let decision = chatTurn?.askDecision, !decision.saved,
                  decision.editors.values.contains(where: { $0 === model }) else { return }
            reply()
        case .send:
            if sendReply != nil { reply(); return }
            Task { if await chatTurn?.send(to: owner) == true { Haptics.play(.success) } }
        }
    }

    private func reply() {
        model.sendError = nil
        chatTurn?.composer.sendError = nil
        sendReply?()
    }

    private func stopTurn() {
        guard let turn = chatTurn, let id = turn.conversationID else { return }
        Haptics.play(.press)
        Task {
            guard turn.conversationID == id else { return }
            turn.composer.sendError = nil
            do {
                try await store.client.interruptConversation(id)
                await turn.refresh(using: store.client, transcript: true)
            } catch {
                // The box can show another chat by now.
                if turn.conversationID == id { turn.composer.sendError = ServerActionFailure.message(error) }
            }
        }
    }
    private func receiveImage(_ provider: NSItemProvider, fallbackName: String) {
        let type = provider.registeredContentTypes.first { $0.conforms(to: .image) } ?? .png
        let (loads, load) = AsyncThrowingStream<Data, Error>.makeStream()
        // The system gives the bytes only to a load that begins with the drop.
        let progress = provider.loadDataRepresentation(for: type) { data, error in
            if let data { load.yield(data) }
            load.finish(throwing: data == nil ? error : nil)
        }
        load.onTermination = { _ in progress.cancel() }
        let name = provider.suggestedName ?? fallbackName
        Task {
            await model.attachPhoto(fileName: name, type: type, tileOnFailure: false) {
                for try await data in loads { return data }
                return nil
            }
        }
    }
    private func startVoice() {
        guard let draftID = model.voiceDraftID else { return }
        textEntry?.endEditing()
        Task { await speech.start(api: store.client, draftID: draftID) }
    }

    private func restoreVoice() {
        guard let draftID = model.voiceDraftID else { return }
        let server = LocalStore.server(store.baseURL)
        speech.restore(api: store.client, draftID: draftID, savedWork: Outbox.shared.entries(server, draftID: draftID))
    }
}

private final class ComposerTextView: UITextView {
    override func becomeFirstResponder() -> Bool {
        ConversationKeyboard.shared.take { super.becomeFirstResponder() }
    }
}

/// The focused text view owns selection and marked text, so a saved send must change its contents
/// in place. `screenTextInput` alone moves the keyboard. An update that takes the keyboard itself can
/// make SwiftUI wait for that same update without end.
private struct ComposerEditor: UIViewRepresentable {
    let model: ComposerDraft
    let inputID: UUID
    let commandRequest: Int
    let placeholder: String
    let lines: CGFloat
    @Environment(\.screenTextEntry) private var entry

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = ComposerTextView()
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(RegularStaffTheme.text)
        view.accessibilityIdentifier = "conversation-input"
        context.coordinator.view = view
        view.delegate = context.coordinator
        return view
    }

    func updateUIView(_ view: UITextView, context: Context) {
        let coordinator = context.coordinator
        if view.isFirstResponder, coordinator.editor.model !== model {
            coordinator.editor.model.focusedEditor = nil
            coordinator.editor.model.commandQuery = nil
            model.focusedEditor = coordinator
        }
        let startCommand = coordinator.editor.commandRequest != commandRequest
        coordinator.editor = self
        view.font = .preferredFont(forTextStyle: .subheadline)
        view.accessibilityLabel = placeholder
        coordinator.displayDraft(model.draft)
        if startCommand {
            view.selectedRange = NSRange(location: 1, length: 0)
            context.coordinator.updateCommand(view)
        }
    }

    func sizeThatFits(_ proposal: ProposedViewSize, uiView: UITextView, context: Context) -> CGSize? {
        guard let width = proposal.width, width > 0, let font = uiView.font else { return nil }
        let height = uiView.sizeThatFits(CGSize(width: width, height: .greatestFiniteMagnitude)).height
        return CGSize(width: width, height: min(ceil(lines * font.lineHeight), max(ceil(font.lineHeight), height)))
    }

    static func dismantleUIView(_ view: UITextView, coordinator: Coordinator) {
        view.resignFirstResponder()
        view.delegate = nil
    }

    @MainActor final class Coordinator: NSObject, UITextViewDelegate, ConversationDraftEditor {
        var editor: ComposerEditor
        weak var view: UITextView?
        private var applyingDraft = false
        private var editRevision: Int?

        init(_ editor: ComposerEditor) { self.editor = editor }

        func displayDraft(_ draft: String) {
            guard let view, view.text != draft else { return }
            let previous = view.text ?? ""
            // A chosen command also begins with the typed text. The cursor must then go after the command.
            let keepSelection = view.isFirstResponder && !previous.isEmpty && draft.hasPrefix(previous) && editor.model.commandQuery == nil
            let selection = view.selectedRange
            applyingDraft = true
            defer { applyingDraft = false }
            if view.markedTextRange != nil { view.unmarkText() }
            view.text = draft
            if keepSelection {
                let length = (draft as NSString).length
                let location = min(selection.location, length)
                let rangeLength = min(selection.length, length - location)
                view.selectedRange = NSRange(location: location, length: rangeLength)
            }
            if draft.isEmpty { view.setContentOffset(.zero, animated: false) }
        }

        func textViewDidBeginEditing(_ view: UITextView) {
            editor.model.focusedEditor = self
            updateCommand(view)
            editor.entry?.requestFocus(editor.inputID)
        }

        func textViewDidEndEditing(_ view: UITextView) {
            if editor.model.focusedEditor === self { editor.model.focusedEditor = nil; editor.model.commandQuery = nil }
            // On Back this box ends while the page's box takes the keyboard. Clearing the focus here would
            // close the keyboard of the box that takes it.
            if !ConversationKeyboard.shared.taking, editor.entry?.focus.wrappedValue == editor.inputID { editor.entry?.focus.wrappedValue = nil }
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            editRevision = editor.model.editCount
            return true
        }

        func textViewDidChangeSelection(_ view: UITextView) {
            if !applyingDraft && editor.model.focusedEditor === self { updateCommand(view) }
        }

        func updateCommand(_ view: UITextView) {
            let prefix = (view.text as NSString).substring(to: view.selectedRange.location)
            let query = prefix.hasPrefix("/") && !prefix.contains(where: { $0.isWhitespace }) ? String(prefix.dropFirst()) : nil
            if editor.model.commandQuery != query { editor.model.commandQuery = query }
        }

        func textViewDidChange(_ view: UITextView) {
            let model = editor.model
            defer { editRevision = nil }
            guard !applyingDraft, model.focusedEditor === self else { return }
            // UIKit reports the live text buffer, so a replacement begun before a clear must not
            // write old contents back.
            if let editRevision, editRevision != model.editCount {
                displayDraft(model.draft)
            } else if view.text != model.draft {
                model.draft = view.text
                updateCommand(view)
            }
            // The text already is in the view, so nothing else asks for its new height.
            view.invalidateIntrinsicContentSize()
        }
    }
}

struct ConversationAttachmentTray: View {
    var reply = ReplyAnswers()
    var answers: (() -> KeptAnswers.Summary?)? = nil
    let pieces: [ConversationSend.Piece]
    var inPreparation: [LocalStore.FilePreparation] = []
    var preparing = false
    var conversationText = true
    var removeInPreparation: ((UUID) -> Void)? = nil
    var remove: ((Int) -> Void)? = nil
    @Environment(\.dynamicTypeSize) private var typeSize
    private func removal(_ file: LocalStore.FilePreparation) -> AttachmentRemoval {
        AttachmentRemoval(name: file.fileName, remove: removeInPreparation.map { action in { action(file.id) } })
    }
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(reply.tiles, id: \.page) { tile in
                    AnswersTile(current: { KeptAnswers.shared.summary(tile.scope, page: tile.page) })
                        .modifier(AttachmentRemoval(name: "answers", remove: { tile.remove() }))
                        .padding([.top, .trailing], AttachmentRemoval.clearance)
                }
                if let answers {
                    AnswersTile(current: answers)
                        .padding(.leading, 6)
                        .padding([.top, .trailing], remove == nil || pieces.isEmpty ? 0 : AttachmentRemoval.clearance)
                }
                ForEach(Array(pieces.enumerated()), id: \.offset) { index, piece in
                    ConversationAttachmentTile(piece: piece, preparing: preparing && piece.piece == "image", conversationText: conversationText, remove: remove.map { action in { action(index) } })
                }
                ForEach(inPreparation.filter { $0.kind == .video }) { video in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(video.fileName).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                        ProgressView(value: video.progress).frame(width: 150)
                        RegularStaffSelectableText(video.progress > 0 ? "Compressing video… \(Int(video.progress * 100))%" : "Preparing video…", font: typeSize.uiFont(.footnote), color: UIColor(RegularStaffTheme.muted))
                    }.font(conversationText ? ConversationTypography.body : RegularStaffTheme.TypeScale.small).padding(10)
                        .padding(.trailing, removeInPreparation == nil ? 0 : 20)
                        .background(RegularStaffTheme.chip, in: RoundedRectangle(cornerRadius: 10))
                        .modifier(removal(video))
                        .accessibilityElement(children: .contain)
                        .accessibilityIdentifier("conversation-video-preparing")
                }
                ForEach(inPreparation.filter { $0.kind != .video }) { file in
                    HStack(spacing: 8) {
                        RingSpinner(size: .compact)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(file.fileName).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                            Text(file.kind == .photo ? "Preparing photo…" : "Preparing file…").textSelection(.enabled).foregroundStyle(RegularStaffTheme.muted)
                        }.font(RegularStaffTheme.TypeScale.small)
                    }
                    .padding(10).padding(.trailing, removeInPreparation == nil ? 0 : 20)
                    .background(RegularStaffTheme.chip, in: RoundedRectangle(cornerRadius: 10))
                    .modifier(removal(file))
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("conversation-photo-preparing")
                }
            }.padding(.vertical, 2)
        }
        .modifier(ReviewStrip())
        .scrollClipDisabled()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-attachments")
    }
}

struct ComposerReason: View {
    let text: String
    var body: some View {
        Text(text).textSelection(.enabled)
            .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.Web.error)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

private struct AttachmentRemoval: ViewModifier {
    static let clearance: CGFloat = 8
    let name: String
    let remove: (() -> Void)?
    func body(content: Content) -> some View {
        content
            .overlay(alignment: .topTrailing) {
                if let remove {
                    Button { Haptics.play(.tap); remove() } label: {
                        Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(RegularStaffTheme.text)
                            .frame(width: 22, height: 22).background(RegularStaffTheme.surface, in: Circle())
                            .overlay(Circle().stroke(RegularStaffTheme.border))
                            .frame(width: 44, height: 44).contentShape(Rectangle())
                    }
                    .offset(x: 14, y: -14)
                    .accessibilityLabel("Remove \(name)")
                }
            }
            .padding([.top, .trailing], remove == nil ? 0 : Self.clearance)
    }
}

struct ConversationAttachmentTile: View {
    let piece: ConversationSend.Piece
    var preparing = false
    var conversationText = true
    var remove: (() -> Void)? = nil
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var thumbnail: UIImage?
    static let thumbnailSide = 64.0
    @ScaledMetric(relativeTo: .body) private var side = ConversationAttachmentTile.thumbnailSide
    private var name: String { piece.fileName ?? (piece.piece == "image" ? "Image" : "File") }
    private var kind: String { let ext = (name as NSString).pathExtension.uppercased(); return ext.isEmpty ? "FILE" : String(ext.prefix(4)) }
    var body: some View {
        Group {
            if piece.piece == "image" {
                ZStack {
                    RegularStaffTheme.chip
                    if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() } else { RingSpinner(size: .compact) }
                }
                .frame(width: side, height: side)
                .clipShape(RoundedRectangle(cornerRadius: 10))
            } else {
                HStack(spacing: 8) {
                    Text(kind).textSelection(.enabled)
                        .font(RegularStaffTheme.TypeScale.caption.weight(.semibold)).foregroundStyle(RegularStaffTheme.muted)
                        .frame(width: 40, height: 40).background(RegularStaffTheme.track, in: RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name).textSelection(.enabled).font(conversationText ? ConversationTypography.body : RegularStaffTheme.TypeScale.small).lineLimit(1).truncationMode(.middle)
                        Text(ByteCountFormatter.string(fromByteCount: piece.byteCount, countStyle: .file)).textSelection(.enabled)
                            .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint)
                        if let error = piece.preparationError ?? piece.savedFile?.preparationError {
                            RegularStaffSelectableText(error, font: typeSize.uiFont(.footnote), color: UIColor(RegularStaffTheme.muted))
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("conversation-video-error")
                        }
                    }.frame(maxWidth: 160, alignment: .leading)
                }
                .padding(.leading, 8).padding(.trailing, remove == nil ? 10 : 30)
                .frame(minHeight: side).background(RegularStaffTheme.chip, in: RoundedRectangle(cornerRadius: 10))
            }
        }
        .overlay { RoundedRectangle(cornerRadius: 10).stroke(RegularStaffTheme.border) }
        .overlay(alignment: .bottom) {
            if preparing {
                Text("Preparing photo…").textSelection(.enabled).font(RegularStaffTheme.TypeScale.small)
                    .padding(.vertical, 3).padding(.horizontal, 1).background(RegularStaffTheme.surface)
            }
        }
        .modifier(AttachmentRemoval(name: name, remove: remove))
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name)
        .accessibilityIdentifier("conversation-attachment")
        .task(id: piece) {
            guard piece.piece == "image" else { return }
            let target = CGSize(width: side * 3, height: side * 3)
            thumbnail = await Task.detached(priority: .userInitiated) {
                guard let data = piece.photoData, let image = UIImage(data: data) else { return nil }
                return await image.byPreparingThumbnail(ofSize: target) ?? image
            }.value
        }
    }
}

/// The SwiftUI paste hook exists only from iOS 27 and the Xcode 27 SDK.
struct ImagePaste: ViewModifier {
    let model: ComposerDraft
    /// Checked at the paste, so a change keeps the field and its keyboard.
    var enabled = true
    func body(content: Content) -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *) {
            content.pasteDestination(for: Data.self) { items in
                guard enabled else { return }
                model.sendError = nil
                for data in items { Task { await model.attach(data, type: .image, fileName: "Pasted image") } }
            } validator: { $0 }
        } else { content }
        #else
        content
        #endif
    }
}

/// Anchored outside the controls so filtering does not resize the thread or cover the tray.
struct ConversationCommands: View {
    let model: ComposerDraft
    let id: String
    let query: String
    @State private var room: CGFloat = 0
    @Environment(AppStore.self) private var store
    @State private var commands: [ConversationCommand]?
    @State private var failure: String?

    var body: some View {
        let all = commands ?? []
        let matches = all.filter { query.isEmpty || $0.displayText.localizedCaseInsensitiveContains(query) }
        let prefix = "/" + query.lowercased()
        let ordered = matches.filter { $0.displayText.lowercased().hasPrefix(prefix) }
            + matches.filter { !$0.displayText.lowercased().hasPrefix(prefix) }
        let height = min(max(0, room), CGFloat(max(1, min(ordered.count, 5))) * 44)
        ScrollView {
            VStack(spacing: 0) {
                if ordered.isEmpty {
                    Text(failure ?? (commands == nil ? "Loading…" : all.isEmpty ? "No entries here." : "No catalog entry matches that."))
                        .conversationMetadata().frame(minHeight: 44)
                }
                ForEach(ordered, id: \.displayText) { command in
                    Button {
                        let rest = model.draft.drop(while: { !$0.isWhitespace })
                        let trim = command.insertionText.hasSuffix(" ") && rest.first == " "
                        model.draft = command.insertionText + String(rest.dropFirst(trim ? 1 : 0))
                        model.commandQuery = nil
                    } label: {
                        HStack {
                            Text(command.displayText).layoutPriority(1)
                            Text(command.description).foregroundStyle(RegularStaffTheme.muted)
                        }.font(ConversationTypography.body).lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .padding(.horizontal, 14).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
        .id(query)
        .frame(height: height)
        .background(RegularStaffTheme.composer, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(RegularStaffTheme.border))
        .padding(.horizontal, 16)
        .offset(y: -height - 4)
        .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).minY } action: { top in
            let safeTop = UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.safeAreaInsets.top ?? 0
            room = top - safeTop - 52
        }
        .task(id: "\(id)|\(store.connectionSession)") {
            do { commands = try await store.client.commands(id); failure = nil }
            catch { if !Task.isCancelled { failure = ServerReadFailure.note(error) ?? "This list did not load." } }
        }
    }
}
