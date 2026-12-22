import SwiftUI
import UniformTypeIdentifiers
import ImageIO

extension ConversationLayout {
    @MainActor static func usesCard(_ model: ConversationModel, _ speech: ConversationSpeech) -> Bool {
        (!model.draft.isEmpty || !model.attachments.isEmpty) && !speech.recording && !speech.transcribing
    }
}

struct ConversationComposer: View {
    @Bindable var model: ConversationModel
    let owner: ConversationOwner
    var reviewReply = false
    var placeholder: String? = nil
    var sendReply: (() -> Void)? = nil
    var replySendDisabled = false
    var replySendError: String?
    var statusNote: String?
    var retryReply = false
    var onCaptureChanged: ((Bool) -> Void)? = nil
    var answeringQuestion = false
    var chatTurn: ConversationModel?
    var editorLines: CGFloat = 5
    private var turn: ConversationModel? { chatTurn ?? (reviewReply ? nil : model) }
    private var sendLabel: String {
        if waiting, let statusNote { return statusNote }
        guard answeringQuestion else { return "Send message" }
        return chatTurn == nil ? "Send answer" : "Send this answer"
    }
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State var speech = ConversationSpeech()
    var refreshError: String?
    var retry: (() async -> Void)?
    /// A conversation's dock or full page, which hand the keyboard to each other across their push and pop.
    var passesKeyboard = false
    @Environment(\.dynamicTypeSize) private var typeSize
    @ScaledMetric(relativeTo: .body) private var iconSize = 18.0
    @State private var modelSheet: ConversationModel?
    @State private var picking = AttachmentPicking()
    @State private var dropTargeted = false
    @Environment(\.screenTextEntry) private var textEntry
    @State private var inputID = UUID()
    @State private var commandRequest = 0
    // Unknown Mac activity changes the indicator; Stop still targets the saved turn, as on the web.
    private var waiting: Bool { turn?.pendingRequests.isEmpty == false }
    private var canStop: Bool { (waiting || turn?.lastKnownStatus?.turnRunning == true) && !capturingSpeech }
    private var stopsTurn: Bool { canStop && !card }
    private var card: Bool { waiting || ConversationLayout.usesCard(model, speech) }
    private var capturingSpeech: Bool { speech.recording || speech.transcribing || speech.starting }
    private var replySending: Bool { reviewReply && model.sending }

    var body: some View {
        composer
        .sheet(isPresented: Binding(get: { modelSheet != nil }, set: { if !$0 { modelSheet = nil } })) {
            if let modelSheet { ConversationModelSheet(model: modelSheet, owner: owner) }
        }
        .modifier(AttachmentPickers(picking: $picking, multiple: turn != nil))
        .onChange(of: capturingSpeech) { _, capturing in
            if capturing { textEntry?.endEditing() }
            onCaptureChanged?(capturing)
        }
        .onChange(of: scenePhase) { _, phase in if phase != .active { speech.finish() } }
        .onAppear {
            speech.shown(by: inputID)
            Diag.log("appear \(inputID.uuidString.prefix(4)) passes=\(passesKeyboard) keeps=\(ConversationKeyboard.shared.keepsKeyboard(for: owner)) up=\(ConversationKeyboard.shared.up)")
            // The keyboard passes to a conversation composer that arrives by its own push or pop.
            if passesKeyboard, ConversationKeyboard.shared.keepsKeyboard(for: owner) { textEntry?.requestFocus(inputID) }
        }
        .onChange(of: textEntry?.focus.wrappedValue == inputID) { _, focused in
            ConversationKeyboard.shared.focusChanged(focused, owner: owner, input: inputID, passes: passesKeyboard)
        }
        // A sent message the server refuses later comes back to this composer with its reason.
        .onChange(of: model.sendFailure) { _, failure in if failure != nil { Haptics.play(.error) } }
        .onDisappear { speech.hidden(by: inputID); Diag.log("disappear \(inputID.uuidString.prefix(4))") }
    }

    @ViewBuilder private var feedback: some View {
        if let sendError = replySendError ?? model.sendFailure {
            Text(sendError)
                .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.Web.error)
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        if answeringQuestion, let chatTurn {
            if let error = chatTurn.error {
                Text(error).foregroundStyle(PanelsTheme.Web.error)
            }
            if let refreshError, refreshError != chatTurn.error {
                Text(refreshError).foregroundStyle(PanelsTheme.Web.error)
            }
        }
        if let error = speech.error ?? model.error ?? (answeringQuestion ? nil : refreshError) {
            HStack(alignment: .center) {
                Text(error).frame(maxWidth: .infinity, alignment: .leading)
                Button("Try again") {
                    Task {
                        if speech.error != nil { startVoice() }
                        else {
                            await retry?()
                            await (turn ?? model).refresh(using: store.client, transcript: true)
                        }
                    }
                }.frame(minHeight: 44)
            }.font(reviewReply ? PanelsTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(PanelsTheme.muted)
                .accessibilityIdentifier("conversation-error")
        }
        if !model.attachments.isEmpty || model.preparingPhoto {
            ConversationAttachmentTray(pieces: model.attachments, preparingPhotoNames: model.preparingPhotos.values.sorted(),
                preparing: model.preparingDraftPhotos, conversationText: !reviewReply, preparingVideos: Array(model.preparingVideos.values)) { index in
                guard model.attachments.indices.contains(index) else { return }
                model.attachments.remove(at: index)
            }
        }
        if let statusNote {
            HStack {
                Text(statusNote).frame(maxWidth: .infinity, alignment: .leading)
                if retryReply {
                    Button("Retry reply") { Haptics.play(.tap); sendReply?() }
                        .frame(minHeight: 44).disabled(capturingSpeech || model.preparingPhoto)
                }
            }.font(reviewReply ? PanelsTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(PanelsTheme.muted)
        }
    }

    private var composer: some View {
        VStack(spacing: 0) {
            VStack(spacing: 8) { feedback }
                .padding(.horizontal, 16)
                .padding(.top, turn != nil && statusNote != nil ? 6 : 0)
            ZStack(alignment: .bottom) {
                if capturingSpeech {
                    Color.clear.frame(height: ConversationLayout.restingHeight)
                } else {
                    VStack(spacing: 0) {
                        field.padding(.horizontal, card ? 16 : 46)
                            .padding(.top, waiting ? 5 : card ? 14 : 12).padding(.bottom, waiting ? 0 : card ? 7 : 12)
                        if card {
                            if typeSize.isAccessibilitySize && !reviewReply {
                                VStack(alignment: .leading, spacing: 4) { configurationControls }
                                    .padding(.horizontal, 12)
                            }
                            controls
                        }
                    }
                }
                if !card || capturingSpeech { controls }

            }
            .frame(minHeight: waiting ? 72 : card ? ConversationLayout.cardHeight : ConversationLayout.restingHeight)
        }
        .background(PanelsTheme.composer, in: RoundedRectangle(cornerRadius: card ? 22 : 24))
        .overlay(RoundedRectangle(cornerRadius: card ? 22 : 24).stroke(PanelsTheme.border))
        .overlay {
            if dropTargeted { RoundedRectangle(cornerRadius: card ? 22 : 24).stroke(PanelsTheme.accent, lineWidth: 2) }
        }
        .onDrop(of: [.image], isTargeted: $dropTargeted) { providers in
            guard !capturingSpeech else { return false }
            for provider in providers { receiveImage(provider, fallbackName: "Dropped image") }
            return true
        }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("conversation-input-box")
        // In Review's dock the composer spans the row of buttons below it.
        .padding(.horizontal, reviewReply && chatTurn == nil ? 0 : card ? ConversationLayout.cardInset : ConversationLayout.restingInset)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: card)
        .foregroundStyle(PanelsTheme.text)
    }
    private var controls: some View {
            HStack(spacing: 0) {
                if speech.recording || speech.transcribing || speech.starting {
                    Button { Haptics.play(.tap); speech.cancel() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }.accessibilityLabel("Cancel recording")
                    if speech.starting {
                        Text("Microphone…").font(reviewReply ? PanelsTheme.TypeScale.small : ConversationTypography.body).foregroundStyle(PanelsTheme.faint)
                    } else {
                        HStack(spacing: 3) {
                            ForEach(0..<18) { index in
                                Capsule().fill(PanelsTheme.muted).frame(width: 2, height: 2 + CGFloat(speech.level) * CGFloat(8 + (index * 7 % 17)))
                            }
                        }.frame(maxWidth: .infinity, maxHeight: 24)
                            .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: speech.level)
                            .accessibilityLabel(speech.recording ? "Recording" : "Turning speech into text")
                        if speech.recording, let start = speech.startedAt { Text(start, style: .timer).monospacedDigit().font(reviewReply ? PanelsTheme.TypeScale.small : ConversationTypography.body) }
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
                            .frame(width: 36, height: 36).background(PanelsTheme.raised, in: Circle())
                            .frame(width: 44, height: 44)
                    }
                    .disabled(model.importsInFlight > 0)
                    .accessibilityLabel(answeringQuestion ? "Add attachment" : "Add attachment or command")
                    if card && !reviewReply && !typeSize.isAccessibilitySize { configurationControls }
                    Spacer(minLength: 0)
                }
                if !speech.recording && !speech.starting && !speech.transcribing && (card || stopsTurn) {
                    Button { startVoice() } label: { Image(systemName: "mic").font(.system(size: min(iconSize, 28))).frame(width: 44, height: 44) }.accessibilityLabel("Record voice input")
                }
                if canStop && card {
                    Button(action: stopTurn) {
                        Image(systemName: "stop.fill").foregroundStyle(PanelsTheme.ink)
                            .frame(width: 30, height: 30).background(PanelsTheme.strong, in: Circle())
                            .frame(width: 44, height: 44)
                    }.accessibilityLabel("Stop the turn")
                }
                let action = primary
                Button { primaryAction(action) } label: {
                    Group {
                        if replySending { RingSpinner(size: .compact, color: PanelsTheme.ink) }
                        else {
                            Image(systemName: speech.recording || stopsTurn ? "stop.fill" : card || !model.attachments.isEmpty ? "arrow.up" : "mic")
                                .font(.system(size: min(iconSize, 28), weight: .medium))
                        }
                    }.foregroundStyle(PanelsTheme.ink)
                        .frame(width: typeSize.isAccessibilitySize ? 40 : 30, height: typeSize.isAccessibilitySize ? 40 : 30).background(PanelsTheme.strong, in: Circle())
                        .frame(width: 44, height: 44)
                }
                    // A press cannot finish on a different editor or change from Send to Stop.
                    .id(action)
                    .disabled(primaryDisabled)
                    .accessibilityLabel(replySending ? "Preparing reply" : speech.recording ? "Stop recording" : stopsTurn ? "Stop the turn" : card || !model.attachments.isEmpty ? sendLabel : "Record voice input")
            }.padding(.horizontal, card ? 1 : 2).padding(.bottom, card ? 1 : 0)
    }

    @ViewBuilder private var configurationControls: some View {
        let catalog = store.modelCatalog(owner, machineID: model.presentedMachineId)
        let backend = DriverCatalog.composerBackend(model.backendKey, in: store.drivers)
        let card = catalog.value?.backends.first { $0.id == backend }
        Button { textEntry?.endEditing(); modelSheet = model } label: {
            HStack(spacing: 4) {
                ConversationBackendMark(backend: backend)
                Text(ModelName.display(model.selectedModel, in: card) ?? "Model").lineLimit(1)
            }.font(reviewReply ? PanelsTheme.TypeScale.small : ConversationTypography.body).padding(.horizontal, 8).padding(.vertical, 4)
                .frame(minHeight: 30).overlay(Capsule().stroke(PanelsTheme.border))
        }.accessibilityLabel("Choose model")
        .resourceDemand(catalog)
    }

    private var field: some View {
        let prompt = placeholder ?? (reviewReply ? "Reply…" : "Message")
        return ComposerEditor(model: model, inputID: inputID, commandRequest: commandRequest, placeholder: prompt, style: reviewReply ? .body : .subheadline, lines: editorLines)
            .overlay(alignment: .leading) {
                if model.draft.isEmpty {
                    Text(prompt).font(reviewReply ? PanelsTheme.TypeScale.body : ConversationTypography.body)
                        .foregroundStyle(Color(uiColor: .placeholderText)).lineLimit(1)
                        .allowsHitTesting(false).accessibilityHidden(true)
                }
            }
            .modifier(ImagePaste(model: model))
            .screenTextInput(inputID)
    }
    enum Primary: Hashable {
        case stopRecording, stopTurn, record, send(ObjectIdentifier), answer(ObjectIdentifier)
    }

    var primary: Primary {
        if speech.recording { return .stopRecording }
        if answeringQuestion && chatTurn != nil { return .answer(ObjectIdentifier(model)) }
        if card || !model.attachments.isEmpty { return .send(ObjectIdentifier(model)) }
        return stopsTurn ? .stopTurn : .record
    }

    var primaryDisabled: Bool {
        if speech.recording { return false }
        return speech.starting || speech.transcribing || model.sending || model.preparingPhoto ||
            model.failedAttachment != nil || (card && replySendDisabled) ||
            (waiting && !answeringQuestion && !model.hasDraft)
    }

    func primaryAction(_ action: Primary) {
        guard action == primary, !primaryDisabled else { return }
        switch action {
        case .stopRecording: Haptics.play(.press); speech.stop()
        case .record: startVoice()
        case .stopTurn: stopTurn()
        case .answer:
            guard let decision = chatTurn?.askDecision, !decision.saved,
                  decision.editors.values.contains(where: { $0 === model }) else { return }
            sendReply?()
        case .send:
            // Review's reply plays its own outcome; a send the model refuses without a
            // reason (already sending, a photo still preparing) stays silent.
            if let sendReply { sendReply(); return }
            let shownError = model.error
            Task {
                let accepted = await model.send(to: owner, using: store.client)
                if accepted { Haptics.play(.success) } else { Haptics.playError(shown: shownError, now: model.error) }
            }
        }
    }

    private func stopTurn() {
        guard let turn, let id = turn.conversationID else { return }
        Haptics.play(.press)
        Task {
            guard turn.conversationID == id else { return }
            do {
                try await store.client.interruptConversation(id)
                await turn.refresh(using: store.client, transcript: true)
            } catch { turn.error = ServerActionFailure.message(error); Haptics.play(.error) }
        }
    }
    /// Loads one dropped image in its own format, then attaches it.
    private func receiveImage(_ provider: NSItemProvider, fallbackName: String) {
        let type = provider.registeredContentTypes.first { $0.conforms(to: .image) } ?? .png
        let name = provider.suggestedName ?? fallbackName
        _ = provider.loadDataRepresentation(for: type) { data, error in
            Task { @MainActor in
                if let data {
                    let fileName = (name as NSString).pathExtension.isEmpty ? name + "." + (type.preferredFilenameExtension ?? "png") : name
                    let shown = model.error
                    if await model.attach(data, type: type, fileName: fileName) == false { Haptics.playError(shown: shown, now: model.error) }
                } else if let error { model.error = error.localizedDescription; Haptics.play(.error) }
            }
        }
    }
    private func startVoice() {
        textEntry?.endEditing()
        let insert = speechInsertion()
        Task { await speech.start(update: insert) }
    }

    // A request can change the visible editor before dictation finishes.
    func speechInsertion() -> @MainActor @Sendable (String) -> Void {
        let destination = model
        let prefix = destination.draft
        return { destination.updateSpeechTranscript($0, prefix: prefix) }
    }
}

/// The focused view owns selection and marked text. A saved send changes its
/// contents in place, before another keyboard event can read the sent draft.
private struct ComposerEditor: UIViewRepresentable {
    let model: ConversationModel
    let inputID: UUID
    let commandRequest: Int
    let placeholder: String
    let style: UIFont.TextStyle
    let lines: CGFloat
    @Environment(\.screenTextEntry) private var entry

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> UITextView {
        let view = ComposerTextView()
        let id = inputID
        view.name = String(id.uuidString.prefix(4))
        view.backgroundColor = .clear
        view.textContainerInset = .zero
        view.textContainer.lineFragmentPadding = 0
        view.adjustsFontForContentSizeCategory = true
        view.textColor = UIColor(PanelsTheme.text)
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
        view.font = .preferredFont(forTextStyle: style)
        view.accessibilityLabel = placeholder
        coordinator.displayDraft(model.draft)
        if entry?.focus.wrappedValue == inputID, !view.isFirstResponder, Diag.v != "x2" || !ConversationKeyboard.shared.isHeldByAnother(inputID) {
            let had = view.window != nil
            let ok = view.becomeFirstResponder()
            Diag.log("update \(inputID.uuidString.prefix(4)) wants, window=\(had) became=\(ok)")
        }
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
        Diag.log("dismantle \((view as? ComposerTextView)?.name ?? "") fr=\(view.isFirstResponder)")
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
            applyingDraft = true
            defer { applyingDraft = false }
            if view.markedTextRange != nil { view.unmarkText() }
            view.text = draft
            if draft.isEmpty { view.setContentOffset(.zero, animated: false) }
        }

        func textViewDidBeginEditing(_ view: UITextView) {
            Diag.log("begin \((view as? ComposerTextView)?.name ?? "")")
            editor.model.focusedEditor = self
            updateCommand(view)
            editor.entry?.requestFocus(editor.inputID)
        }

        func textViewDidEndEditing(_ view: UITextView) {
            Diag.log("end \((view as? ComposerTextView)?.name ?? "") stack=" + Thread.callStackSymbols.dropFirst(2).prefix(26).map { $0.split(separator: " ", omittingEmptySubsequences: true).dropFirst(3).prefix(3).joined(separator: " ") }.joined(separator: " < "))
            if editor.model.focusedEditor === self { editor.model.focusedEditor = nil; editor.model.commandQuery = nil }
            let keyboard = ConversationKeyboard.shared, id = editor.inputID, entry = editor.entry
            Diag.log("ended \(id.uuidString.prefix(4)) taking=\(keyboard.taking) focus=\(entry?.focus.wrappedValue == id)")
            // v0 is the code of the batch. x1 and x2 leave the focus alone while another box takes the keyboard.
            if entry?.focus.wrappedValue == id, Diag.v == "v0" || !keyboard.taking { entry?.focus.wrappedValue = nil }
        }

        func textView(_ view: UITextView, shouldChangeTextIn range: NSRange, replacementText text: String) -> Bool {
            editRevision = editor.model.composerRevision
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
            // UIKit reports the live buffer. A replacement begun before a clear
            // cannot write its old contents into the next draft.
            if let editRevision, editRevision != model.composerRevision {
                displayDraft(model.draft)
            } else if view.text != model.draft {
                model.draft = view.text
                updateCommand(view)
            }
        }
    }
}

/// One tile for each attachment: the picture itself for images, and the type, name and
/// size for other files. Remove is omitted where the message has already left the composer.
struct ConversationAttachmentTray: View {
    let pieces: [ConversationSend.Piece]
    var preparingPhotoNames: [String] = []
    var preparing = false
    var conversationText = true
    var preparingVideos: [ConversationModel.VideoPreparation] = []
    var remove: ((Int) -> Void)? = nil
    var body: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(Array(pieces.enumerated()), id: \.offset) { index, piece in
                    ConversationAttachmentTile(piece: piece, preparing: preparing && piece.piece == "image", conversationText: conversationText, remove: remove.map { action in { action(index) } })
                }
                ForEach(preparingVideos) { video in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(video.fileName).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                        ProgressView(value: video.progress).frame(width: 150)
                        PanelsSelectableText(video.progress > 0 ? "Compressing video… \(Int(video.progress * 100))%" : "Preparing video…", font: .preferredFont(forTextStyle: .footnote), color: UIColor(PanelsTheme.muted))
                    }.font(conversationText ? ConversationTypography.body : PanelsTheme.TypeScale.small).padding(10)
                        .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 10))
                        .accessibilityIdentifier("conversation-video-preparing")
                }
                ForEach(Array(preparingPhotoNames.enumerated()), id: \.offset) { _, name in
                    HStack(spacing: 8) {
                        RingSpinner(size: .compact)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(name).textSelection(.enabled).lineLimit(1).truncationMode(.middle)
                            Text("Preparing photo…").textSelection(.enabled).foregroundStyle(PanelsTheme.muted)
                        }.font(PanelsTheme.TypeScale.small)
                    }
                    .padding(10).background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 10))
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

struct ConversationAttachmentTile: View {
    let piece: ConversationSend.Piece
    var preparing = false
    var conversationText = true
    var focusPicture = false
    var remove: (() -> Void)? = nil
    @State private var thumbnail: UIImage?
    @ScaledMetric(relativeTo: .body) private var side = 64.0
    private var name: String { piece.fileName ?? (piece.piece == "image" ? "Image" : "File") }
    private var kind: String { let ext = (name as NSString).pathExtension.uppercased(); return ext.isEmpty ? "FILE" : String(ext.prefix(4)) }
    private var pictureHeight: CGFloat {
        guard focusPicture else { return side }
        let image = ConversationBody.Piece(piece: "image", text: nil, fileName: piece.fileName,
                                           width: piece.width, height: piece.height)
        return image.mediaBoxHeight(width: PanelsTheme.Focus.pictureWidth)
    }
    private var byteCount: Int64 { piece.localVideo?.byteCount ?? Int64((piece.data?.utf8.count ?? 0) / 4 * 3) }
    var body: some View {
        Group {
            if piece.piece == "image" {
                ZStack {
                    PanelsTheme.raised
                    if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFill() } else { RingSpinner(size: .compact) }
                }
                .frame(width: focusPicture ? PanelsTheme.Focus.pictureWidth : side, height: pictureHeight)
                .clipShape(RoundedRectangle(cornerRadius: focusPicture ? PanelsTheme.Focus.radius : 10))
            } else {
                HStack(spacing: 8) {
                    Text(kind).textSelection(.enabled)
                        .font(PanelsTheme.TypeScale.caption.weight(.semibold)).foregroundStyle(PanelsTheme.muted)
                        .frame(width: 40, height: 40).background(PanelsTheme.recessed, in: RoundedRectangle(cornerRadius: 8))
                    VStack(alignment: .leading, spacing: 2) {
                        Text(name).textSelection(.enabled).font(conversationText ? ConversationTypography.body : PanelsTheme.TypeScale.small).lineLimit(1).truncationMode(.middle)
                        Text(ByteCountFormatter.string(fromByteCount: byteCount, countStyle: .file)).textSelection(.enabled)
                            .font(PanelsTheme.TypeScale.caption).foregroundStyle(PanelsTheme.faint)
                        if let error = piece.preparationError ?? piece.localVideo?.preparationError {
                            PanelsSelectableText(error, font: .preferredFont(forTextStyle: .caption2), color: UIColor(PanelsTheme.muted))
                                .fixedSize(horizontal: false, vertical: true)
                                .accessibilityIdentifier("conversation-video-error")
                        }
                    }.frame(maxWidth: 160, alignment: .leading)
                }
                .padding(.leading, 8).padding(.trailing, remove == nil ? 10 : 30)
                .frame(minHeight: side).background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 10))
            }
        }
        .overlay { if !focusPicture { RoundedRectangle(cornerRadius: 10).stroke(PanelsTheme.border) } }
        .overlay(alignment: .bottom) {
            if preparing {
                Text("Preparing photo…").textSelection(.enabled).font(PanelsTheme.TypeScale.caption)
                    .padding(3).background(PanelsTheme.surface)
            }
        }
        .overlay(alignment: .topTrailing) {
            if let remove {
                Button { Haptics.play(.tap); remove() } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(PanelsTheme.text)
                        .frame(width: 22, height: 22).background(PanelsTheme.surface, in: Circle())
                        .overlay(Circle().stroke(PanelsTheme.border))
                        .frame(width: 44, height: 44).contentShape(Rectangle())
                }
                .offset(x: 14, y: -14)
                .accessibilityLabel("Remove \(name)")
            }
        }
        .padding(.top, remove == nil ? 0 : 8).padding(.trailing, remove == nil ? 0 : 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(name)
        .accessibilityIdentifier("conversation-attachment")
        .task(id: piece) {
            guard piece.piece == "image", let encoded = piece.data else { return }
            let target = CGSize(width: side * 3, height: side * 3)
            thumbnail = await Task.detached(priority: .userInitiated) {
                guard let data = Data(base64Encoded: encoded), let image = UIImage(data: data) else { return nil }
                return await image.byPreparingThumbnail(ofSize: target) ?? image
            }.value
        }
    }
}

/// Pastes images from the edit menu. Text paste stays with the text field.
/// The SwiftUI paste hook exists from iOS 27 and the Xcode 27 SDK (Swift 6.4). Earlier
/// systems and older SDKs, such as CI's Xcode 26, keep picker and drag only.
/// Pasted pictures join the model's attachments.
struct ImagePaste: ViewModifier {
    let model: ConversationModel
    var enabled = true
    func body(content: Content) -> some View {
        #if compiler(>=6.4)
        if #available(iOS 27.0, *), enabled {
            content.pasteDestination(for: Data.self) { items in
                for data in items {
                    Task {
                        let type = await Task.detached(priority: .userInitiated) {
                            CGImageSourceCreateWithData(data as CFData, nil).flatMap(CGImageSourceGetType).flatMap { UTType($0 as String) } ?? .png
                        }.value
                        await model.attach(data, type: type, fileName: "Pasted image." + (type.preferredFilenameExtension ?? "png"))
                    }
                }
            } validator: { $0 }
        } else { content }
        #else
        content
        #endif
    }
}

/// Anchored outside the controls so filtering does not resize the thread or cover the tray.
struct ConversationCommands: View {
    let model: ConversationModel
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
                        .font(ConversationTypography.metadata).frame(minHeight: 44)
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
                            Text(command.description).foregroundStyle(PanelsTheme.muted)
                        }.font(ConversationTypography.body).lineLimit(1)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .padding(.horizontal, 14).contentShape(Rectangle())
                    }.buttonStyle(.plain)
                }
            }
        }
        .id(query)
        .frame(height: height)
        .background(PanelsTheme.composer, in: RoundedRectangle(cornerRadius: 14))
        .overlay(RoundedRectangle(cornerRadius: 14).stroke(PanelsTheme.border))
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

// TRIAL ONLY, not for the batch: which way the focus of a closing box is cleared. v0, x1 or x2.
// The log is in the shared folder of the Mac, or in the app's Documents on a phone.
enum Diag {
    static let folder = "/tmp/panels-keyboard-trial"
    static let v = ProcessInfo.processInfo.environment["KEYBOARD_TRIAL"] ?? (try? String(contentsOfFile: folder + "/variant", encoding: .utf8)) ?? "x1"
    static let file: String = {
        if FileManager.default.isWritableFile(atPath: folder + "/log") { return folder + "/log" }
        let own = URL.documentsDirectory.appending(path: "panels-keyboard-trial.log").path
        if !FileManager.default.fileExists(atPath: own) { FileManager.default.createFile(atPath: own, contents: nil) }
        return own
    }()
    static func log(_ line: String) {
        guard let h = FileHandle(forWritingAtPath: file) else { return }
        h.seekToEndOfFile(); h.write(Data(String(format: "%.3f app %@ %@\n", Date().timeIntervalSince1970, v, line).utf8)); try? h.close()
    }
}
private final class ComposerTextView: UITextView {
    var name = ""
    override func becomeFirstResponder() -> Bool {
        let keyboard = ConversationKeyboard.shared, was = keyboard.taking
        keyboard.taking = true
        defer { keyboard.taking = was }
        let had = window != nil, became = super.becomeFirstResponder()
        Diag.log("become \(name) window=\(had) \(became)")
        return became
    }
    override func didMoveToWindow() {
        super.didMoveToWindow()
        Diag.log("window \(name) \(window != nil)")
    }
}
