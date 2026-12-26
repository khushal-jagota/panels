import SwiftUI

enum ReviewStyle {
    static let gutter: CGFloat = 20
    static let actionHeight: CGFloat = 46
    static let contentFadeHeight: CGFloat = 22
    static let swipeFraction: CGFloat = 0.30
}

/// Review's two button tiers, equal width in a row: the quiet secondary fill, and the
/// accent fill with inverse ink for the one action that moves work forward.
struct ReviewButtonStyle: ButtonStyle {
    var primary = false
    var pressed: (Bool) -> Void = { _ in }
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .panelsScaledFont(size: 14.5, weight: .semibold)
            .lineLimit(1).minimumScaleFactor(0.8)
            .padding(.horizontal, PanelsTheme.Space.md)
            .frame(maxWidth: .infinity, minHeight: ReviewStyle.actionHeight)
            .foregroundStyle(primary ? PanelsTheme.ink : PanelsTheme.Web.strong)
            .background(primary ? PanelsTheme.accent : PanelsTheme.Web.button, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.lg))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .opacity(isEnabled ? 1 : 0.38)
            .onChange(of: configuration.isPressed) { _, isPressed in pressed(isPressed) }
    }
}

/// The visible scroll boundary already excludes the dock and keyboard.
private struct DecisionScrollBottomKey: EnvironmentKey {
    static let defaultValue: CGFloat? = nil
}

private extension EnvironmentValues {
    var decisionScrollBottom: CGFloat? {
        get { self[DecisionScrollBottomKey.self] }
        set { self[DecisionScrollBottomKey.self] = newValue }
    }
}

struct DecisionScrollViewport: ViewModifier {
    var enabled = true
    func body(content: Content) -> some View {
        GeometryReader { geometry in
            content.environment(\.decisionScrollBottom, enabled
                ? geometry.frame(in: .global).maxY : nil)
        }
    }
}

/// Mask the foreground before its card background, so text fades into that exact fill.
struct DecisionForegroundFade: ViewModifier {
    @Environment(\.decisionScrollBottom) private var bottom
    @ViewBuilder func body(content: Content) -> some View {
        if let bottom {
            content.mask {
                GeometryReader { geometry in
                    let fadeStart = bottom - geometry.frame(in: .global).minY - ReviewStyle.contentFadeHeight
                    VStack(spacing: 0) {
                        Color.black.frame(height: max(0, fadeStart))
                        LinearGradient(colors: [.black, .clear], startPoint: .top, endPoint: .bottom)
                            .frame(height: ReviewStyle.contentFadeHeight)
                        Color.clear
                    }
                    .offset(y: min(0, fadeStart))
                }
            }
        } else { content }
    }
}

/// Reports once the end of the content is above the scroll fade, while `watched`.
struct ReviewSeenToItsEnd: ViewModifier {
    let watched: Bool
    let seen: () -> Void
    @Environment(\.decisionScrollBottom) private var bottom
    @State private var end: CGFloat?
    func body(content: Content) -> some View {
        content
            .onGeometryChange(for: CGFloat.self) { $0.frame(in: .global).maxY } action: { end = $0 }
            .onChange(of: watched && end != nil && bottom != nil && end! <= bottom! - ReviewStyle.contentFadeHeight, initial: true) { _, now in
                if now { seen() }
            }
    }
}

/// A continuous opaque surface below the scroll fade, above the keyboard and home indicator.
struct ReviewDock<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(spacing: 10) { content }
            .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 12)
            .frame(maxWidth: .infinity)
            .background(PanelsTheme.Web.surface.ignoresSafeArea(.container, edges: .bottom))
    }
}

/// Equal-width buttons in one row; stacked at accessibility sizes.
struct ReviewButtonRow<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        if typeSize.isAccessibilitySize { VStack(spacing: PanelsTheme.Space.sm) { content } }
        else { HStack(spacing: PanelsTheme.Space.sm) { content } }
    }
}

/// The open card no longer waits. The line and the button take the place of its decision buttons.
struct ReviewEnded {
    /// Empty while the home is asked what happened.
    let line: String?
    let button: String
    let act: () -> Void
}

extension ReviewSession {
    /// What stands in place of the card's buttons once it no longer waits.
    func ended(_ item: ReviewItem, leave: @escaping (_ opensNewVersion: Bool) -> Void) -> ReviewEnded? {
        guard let notice, notice.item.id == item.id else { return nil }
        return ReviewEnded(line: noticeLine, button: notice.button) { leave(notice.newVersion != nil) }
    }
}

extension EnvironmentValues {
    @Entry var reviewEnded: ReviewEnded? = nil
}

/// The decision buttons keep their place when the card ends, so nothing on the card moves.
struct ReviewDecisionRow<Buttons: View>: View {
    /// A voice note still runs.
    var held = false
    @ViewBuilder let buttons: Buttons
    @Environment(\.reviewEnded) private var ended
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        ZStack {
            ReviewButtonRow { buttons }
                .opacity(ended == nil ? 1 : 0).allowsHitTesting(ended == nil).accessibilityHidden(ended != nil)
            if let ended {
                let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: PanelsTheme.Space.sm))
                    : AnyLayout(HStackLayout(spacing: PanelsTheme.Space.md))
                layout {
                    Text(ended.line ?? "").panelsScaledFont(size: 14).foregroundStyle(PanelsTheme.Web.secondary)
                        .lineLimit(2).minimumScaleFactor(0.8).multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("review.ended")
                    Button(ended.button) { Haptics.play(.tap); ended.act() }
                        .buttonStyle(ReviewButtonStyle()).fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: false)
                        .disabled(held).accessibilityIdentifier("review.ended.next")
                }
            }
        }
    }
}

/// A note on the card itself, never a banner: a refusal, or an older home.
struct ReviewInlineNote: View {
    enum Tone { case refused, info }
    let tone: Tone
    let title: String
    var text: String? = nil
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).textSelection(.enabled).panelsScaledFont(size: 13, weight: .semibold)
            if let text { InlineProse(text).textSelection(.enabled).panelsScaledFont(size: 13).fixedSize(horizontal: false, vertical: true) }
        }
        .foregroundStyle(tone == .refused ? PanelsTheme.Web.errorText : PanelsTheme.accentText)
        .padding(.horizontal, 13).padding(.vertical, 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(tone == .refused ? PanelsTheme.Web.errorSurface : PanelsTheme.accentSurface, in: RoundedRectangle(cornerRadius: 11))
        .overlay(RoundedRectangle(cornerRadius: 11).stroke(tone == .refused ? PanelsTheme.Web.error.opacity(0.28) : PanelsTheme.accent.opacity(0.22), lineWidth: 1))
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier(tone == .refused ? "review.refusal" : "review.notice")
    }
}

extension ReturnedDecision {
    /// Why it came back, behind the sign in its box.
    func undelivered(ends: Bool) -> Undelivered { Undelivered(decision: title(ends: ends), reason: text) }
}

/// A stage at the left and its Reviewer at the right, on the Review card and on the Ticket page.
struct StageHeader<Mark: View, Key: View>: View {
    /// The Ticket page opens and closes its rows here.
    struct Row { let id: String; let expanded: Bool; let toggle: () -> Void }
    let label: String
    var current = true
    var row: Row? = nil
    /// A moved proposal's Reviewer title, if wider than the standard role words.
    var reviewerTitle: String? = nil
    @ViewBuilder let mark: Mark
    @ViewBuilder let reviewer: (_ showsFace: Bool) -> Key
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        if size.isAccessibilitySize {
            VStack(alignment: .leading, spacing: 8) {
                titleControl
                reviewer(false)
            }
        } else {
            let needed = StageHeaderFit.requiredWidth(label: label, hasMark: row != nil,
                                                      reviewerTitle: reviewerTitle, dynamicTypeSize: size)
            ViewThatFits(in: .horizontal) {
                headerRow(showsFace: true)
                    .frame(minWidth: needed)
                headerRow(showsFace: false)
            }
        }
    }

    private func headerRow(showsFace: Bool) -> some View {
        HStack(spacing: 8) {
            titleControl
            reviewer(showsFace)
        }
    }

    @ViewBuilder private var titleControl: some View {
        if let row {
            Button(action: row.toggle) { name.contentShape(Rectangle()) }
                .buttonStyle(StageKeyStyle()).accessibilityIdentifier("ticket-step-\(row.id)")
                .accessibilityValue(row.expanded ? "Expanded" : "Collapsed")
        } else { name }
    }

    private var name: some View {
        HStack(spacing: 10) {
            mark
            Text(InlineMarkdown.label(label)).panelsScaledFont(size: PanelsTheme.Web.bodySize, weight: current ? .semibold : .regular)
            Spacer(minLength: 0)
        }
        .foregroundStyle(current ? PanelsTheme.Web.strong : PanelsTheme.Web.secondary)
        .multilineTextAlignment(.leading).padding(.horizontal, 12).padding(.vertical, 6)
        .frame(minHeight: 44)
    }
}

struct ReviewerKey: View {
    let ticket: TicketDetail
    let stage: String
    var open = false
    var showsFace = true
    let person: Principal?
    let name: String
    let show: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var held = false

    private var avatar: ReviewerAvatar { .forReviewer(person) }
    private var showFace: Bool { showsFace && !typeSize.isAccessibilitySize && avatar != .none }
    static func spokenLabel(for name: String) -> String { "Reviewer \(InlineMarkdown.label(name))" }

    var body: some View {
        let server = LocalStore.server(store.baseURL)
        let proposal = stage == ticket.stage ? ticket.pendingProposal : nil
        let draft = proposal.map { DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: $0) } ?? ""
        let reviewer = InlineMarkdown.label(name)
        let spoken = Self.spokenLabel(for: name)
        Button(action: show) {
            HStack(spacing: showFace ? 0 : 4) {
                Text("Reviewer").opacity(0.75)
                if showFace {
                    ReviewerFaceView(avatar: avatar, size: StageHeaderFit.buttonFaceSize, showDashForNone: false)
                        .padding(.leading, 8)
                        .padding(.trailing, 4)
                }
                Text(reviewer).fontWeight(.medium)
            }
            .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
            .padding(.horizontal, 12).frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(StageKeyStyle(reviewer: true, open: open))
        .systemCopyText(spoken)
        .accessibilityLabel(spoken)
        .accessibilityIdentifier("decision.reviewer")
        // A handoff changes the draft identity. Wait for any voice note or decision on this proposal.
        .disabled(held)
        .onChange(of: "\(server)|\(draft)|\(LocalStore.shared.outgoingRevision(server))", initial: true) { _, _ in
            held = proposal.map { DecisionGuidance.reviewerHeld(store: .shared, server: server, ticketID: ticket.id, proposal: $0) } ?? false
        }
    }
}

/// A proposal or a result of any shape. The home sends no card for one text.
struct ProposalContent: View {
    let card: ProposalCard?
    let text: String
    let pages: [ShownPage]?
    var lead = false
    /// The space at each side.
    let bleed: CGFloat
    @Environment(AppStore.self) private var store
    var body: some View {
        Group {
            if let card { ProposalCardView(card: card, home: store.baseURL, files: store.client.cardFiles, bleed: bleed) }
            else { PanelsMarkdown(source: text, baseURL: store.baseURL, emphasizesFirstParagraph: lead, inPlace: true) }
        }.environment(\.pageSizes, pages.sizes)
    }
}

/// Says that a command wrote the proposal, with its run record.
struct CommandRunLine: View {
    let proposal: TicketProposal
    let ticketID: String
    var body: some View {
        if let run = proposal.commandRun {
            VStack(alignment: .leading, spacing: 4) {
                InlineProse("Proposed by the command. [Run record](\(run.recordPath(ticketID: ticketID)))")
                if run.checkoutChanged { Text("Checkout changed during the run") }
            }
            .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary)
            .accessibilityIdentifier("proposal.commandRun")
        }
    }
}

/// The system scrolls a focused field clear of the keyboard only. On the Ticket page the docked
/// message box still covers the note, and in Review the first letter scrolls it behind the keyboard.
struct DecisionNoteInSight: ViewModifier {
    static let target = "decision-note"
    let focused: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private struct Room: Equatable { var covered: CGFloat; var content: CGFloat }

    func body(content: Content) -> some View {
        ScrollViewReader { proxy in
            content
                .onScrollGeometryChange(for: Room.self) { Room(covered: $0.contentInsets.bottom, content: $0.contentSize.height) } action: { old, new in
                    if new.covered > old.covered || new.content > old.content { show(proxy) }
                }
                .onChange(of: focused) { _, _ in if ConversationKeyboard.shared.up { show(proxy) } }
        }
    }

    private func show(_ proxy: ScrollViewProxy) {
        guard focused else { return }
        withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { proxy.scrollTo(Self.target) }
    }
}

/// A note and two explicit decisions. Files can carry the entire revision request.
struct DecisionNoteActions: View {
    @Binding var note: String
    let showsSendBack: Bool
    let canReturn: Bool
    let ready: Bool
    /// The home is too old for this approval. The other actions stay.
    let approvalOff: Bool
    /// This approval ends the Ticket.
    let ends: Bool
    var busyAction: String? = nil
    var error: String? = nil
    var noteEnabled = true
    var accessory: AnyView? = nil
    /// Why the last decision came back.
    var returned: Undelivered? = nil
    /// The note's pictures and files, where the note takes them (Review and the Ticket page).
    var attachments: ComposerDraft? = nil
    /// What the User chose and wrote in the HTML of the proposal.
    var answers: () -> KeptAnswers.Summary? = { nil }
    /// False while the note on screen belongs to an old proposal: a new file would go to that draft.
    var takesFiles = true
    /// A command takes text only. A file that the note already holds stays until the person removes it.
    var isCommandStage = false
    var focusRequest = 0
    var blurRequest = 0
    var onFocus: (Bool) -> Void = { _ in }
    let onApprove: () -> Void
    let onSendBack: () -> Void
    @Environment(\.screenTextEntry) private var textEntry
    @State private var inputID = UUID()
    @State private var requestedNote = false
    @State private var returnedOpen = false
    @State private var backPress = PressedWords()
    @State private var approvePress = PressedWords()
    @State private var picking = AttachmentPicking()
    private var empty: Bool {
        note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (attachments?.attachments.isEmpty ?? true) && answers()?.changed != true
    }
    private var holdsRefusedFiles: Bool {
        guard isCommandStage, let attachments else { return false }
        return !attachments.attachments.isEmpty || attachments.preparingPhoto
    }
    private var focused: Bool { textEntry?.focus.wrappedValue == inputID }
    var body: some View {
        let answers = self.answers(), words = answers?.text ?? ""
        VStack(spacing: 10) {
            if let answers, answers.count > 0 {
                VStack(alignment: .leading, spacing: 4) {
                    Text(answers.count == 1 ? "1 answer goes with your decision" : "\(answers.count) answers go with your decision")
                        .panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.tertiary).frame(maxWidth: .infinity, alignment: .leading)
                        .accessibilityIdentifier("review.answers")
                    AnswersText(text: answers.shown)
                }
            }
            VStack(alignment: .leading, spacing: 6) {
                if let attachments, !attachments.attachments.isEmpty || attachments.preparingPhoto {
                    ConversationAttachmentTray(pieces: attachments.attachments, inPreparation: attachments.filesInPreparation,
                        preparing: attachments.preparingDraftPhotos,
                        removeInPreparation: noteEnabled && busyAction == nil ? { attachments.removeInPreparation($0) } : nil,
                        remove: noteEnabled && busyAction == nil ? { index in
                            guard attachments.attachments.indices.contains(index) else { return }
                            attachments.attachments.remove(at: index)
                        } : nil)
                        .padding(.top, 6)
                }
                if holdsRefusedFiles {
                    ComposerReason(text: "A command gets only the text, not files. Remove the files first.")
                        .accessibilityIdentifier("review.filesRefused")
                }
                if let error = attachments?.sendError {
                    ComposerReason(text: error)
                }
                HStack(alignment: .bottom, spacing: 4) {
                    if let attachments, !isCommandStage {
                        AttachmentMenu(model: attachments, picking: $picking) {
                            Image(systemName: "plus").font(.system(size: 16, weight: .medium)).frame(width: 40, height: 40).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(PanelsTheme.Web.secondary)
                        .disabled(!noteEnabled || !takesFiles || busyAction != nil)
                        .accessibilityLabel("Add a picture or file")
                        .accessibilityIdentifier("review.attach")
                    }
                    noteField
                    if let returned { UndeliveredSign(undelivered: returned, open: $returnedOpen).frame(minWidth: 40, minHeight: 40) }
                    if let accessory { accessory }
                }
            }.padding(.leading, attachments == nil || isCommandStage ? 12 : 2).padding(.trailing, 4).padding(.vertical, 1)
                .background(PanelsTheme.Web.composer, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(focused || (requestedNote && empty) ? PanelsTheme.Web.accent.opacity(0.6) : PanelsTheme.cardEdge, lineWidth: 1))
            ReviewDecisionRow(held: !noteEnabled) {
                if showsSendBack {
                    Button {
                        guard backPress.take(shown: words, now: self.answers()?.text ?? "") else { return }
                        if empty { requestedNote = true; textEntry?.requestFocus(inputID) }
                        else { textEntry?.endEditing(); onSendBack() }
                    } label: { actionLabel("Send back", systemImage: "arrow.uturn.backward", active: busyAction == "back") }
                        .buttonStyle(ReviewButtonStyle { backPress.press($0, words: words) })
                        .disabled(!ready || !canReturn || !noteEnabled || holdsRefusedFiles || busyAction != nil)
                        .accessibilityIdentifier("review.sendBack")
                }
                Button {
                    guard approvePress.take(shown: words, now: self.answers()?.text ?? "") else { return }
                    textEntry?.endEditing(); onApprove()
                } label: { actionLabel(ApprovalWords(ends: ends).action, systemImage: "checkmark", active: busyAction == "approve") }
                    .buttonStyle(ReviewButtonStyle { approvePress.press($0, words: words) })
                    .disabled(!ready || approvalOff || !noteEnabled || holdsRefusedFiles || busyAction != nil)
                    .accessibilityLabel(busyAction == "approve" ? ApprovalWords(ends: ends).saving : ApprovalWords(ends: ends).action)
                    .accessibilityIdentifier("review.approve")
            }
            if showsSendBack && !canReturn {
                Text("No Worker conversation exists for this revision.").textSelection(.enabled)
                    .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.tertiary).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let error {
                Text(error).textSelection(.enabled).panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize).foregroundStyle(PanelsTheme.Web.error).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("review.decisionError").cardError(error)
            }
        }
        .foregroundStyle(PanelsTheme.Web.text)
        .modifier(AttachmentPickers(picking: $picking))
        .onChange(of: attachments?.sendError) { _, reason in if reason != nil { Haptics.play(.error) } }
        .onChange(of: empty) { _, empty in if !empty { requestedNote = false } }
        .onChange(of: noteEnabled) { _, enabled in if !enabled { textEntry?.endEditing() } }
        .onChange(of: focused) { _, focused in onFocus(focused) }
        .onChange(of: focusRequest) { _, _ in textEntry?.requestFocus(inputID) }
        .onChange(of: blurRequest) { _, _ in textEntry?.endEditing() }
    }
    private var noteField: some View {
        let prompt = requestedNote && empty ? "Add a note to send back" : "Add a note for the Worker…"
        return TextField(prompt, text: $note, prompt: .panelsPrompt(prompt), axis: .vertical)
            .lineLimit(1...5).panelsScaledFont(size: 15)
            .foregroundStyle(PanelsTheme.Web.strong)
            .frame(minHeight: 32).padding(.vertical, 5)
            .disabled(!noteEnabled || busyAction != nil)
            .accessibilityIdentifier("review.revision")
            .modifier(NotePaste(model: attachments, enabled: takesFiles && !isCommandStage))
            .screenTextInput(inputID)
    }
    /// The decision's mark, a return arrow or a tick, before its word, in the word's font and colour.
    private func actionLabel(_ title: String, systemImage: String, active: Bool) -> some View {
        HStack(spacing: 6) { Image(systemName: systemImage).accessibilityHidden(true); Text(title) }.opacity(active ? 0 : 1).overlay { if active { RingSpinner(size: .compact, color: PanelsTheme.Web.text) } }
    }
}

/// Pasted pictures join the note, as they join a message.
private struct NotePaste: ViewModifier {
    let model: ComposerDraft?
    let enabled: Bool
    @ViewBuilder func body(content: Content) -> some View {
        if let model { content.modifier(ImagePaste(model: model, enabled: enabled)) } else { content }
    }
}
