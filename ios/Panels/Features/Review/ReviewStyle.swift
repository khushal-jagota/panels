import SwiftUI

enum ReviewStyle {
    static let gutter: CGFloat = 20
    static let actionHeight: CGFloat = 46
    static let contentFadeHeight: CGFloat = 22
    static let swipeFraction: CGFloat = 0.30
}

struct ReviewButtonStyle: ButtonStyle {
    var primary = false
    @Environment(\.isEnabled) private var isEnabled
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .panelsScaledFont(size: 14.5, weight: .semibold)
            .lineLimit(1).minimumScaleFactor(0.8)
            .padding(.horizontal, PanelsTheme.Space.md)
            .frame(maxWidth: .infinity, minHeight: ReviewStyle.actionHeight)
            .foregroundStyle(primary ? PanelsTheme.ink : PanelsTheme.Web.strong)
            .background(primary ? PanelsTheme.accent : PanelsTheme.Web.composer, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.lg))
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
            .opacity(isEnabled ? 1 : 0.38)
    }
}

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

struct ReviewDock<Content: View>: View {
    @ViewBuilder let content: Content
    var body: some View {
        VStack(spacing: 10) { content }
            .padding(.horizontal, 18).padding(.top, 8).padding(.bottom, 12)
            .frame(maxWidth: .infinity)
            .background(PanelsTheme.Web.surface.ignoresSafeArea(.container, edges: .bottom))
    }
}

struct ReviewButtonRow<Content: View>: View {
    @ViewBuilder let content: Content
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        if typeSize.isAccessibilitySize { VStack(spacing: PanelsTheme.Space.sm) { content } }
        else { HStack(spacing: PanelsTheme.Space.sm) { content } }
    }
}

struct ReviewInlineNote: View {
    enum Tone { case refused, info }
    let tone: Tone
    let title: String
    let text: String
    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).textSelection(.enabled).panelsScaledFont(size: 13, weight: .semibold)
            InlineProse(text).textSelection(.enabled).panelsScaledFont(size: 13).fixedSize(horizontal: false, vertical: true)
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

struct ReviewerKey: View {
    let ticket: TicketDetail
    var stage: String? = nil
    private var inStage: Bool { stage != nil }
    var open = false
    var name: String? = nil
    let show: () -> Void
    @Environment(AppStore.self) private var store
    @State private var voicePending = false

    var body: some View {
        let server = LocalStore.server(store.baseURL)
        let draft = inStage && stage != ticket.stage ? nil : ticket.pendingProposal.map { DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: $0) + ":guidance" }
        let reviewer = InlineMarkdown.label(name ?? ticket.reviewerRole)
        Button(action: show) {
            HStack(spacing: 4) {
                Text("Reviewer").opacity(0.75)
                Text(reviewer).fontWeight(.medium)
                if !inStage { Image(systemName: "chevron.down").font(.caption2) }
            }
            .panelsScaledFont(size: PanelsTheme.Web.smallSize)
            .padding(.horizontal, inStage ? 12 : 4).frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(StageKeyStyle(reviewer: inStage, open: open))
        .systemCopyText("Reviewer \(reviewer)")
        .accessibilityLabel("Reviewer \(reviewer)")
        .accessibilityIdentifier("decision.reviewer")
        // A reviewer handoff changes the draft identity, so wait for any voice note on this
        // proposal.
        .disabled(voicePending)
        .onChange(of: "\(server)|\(draft ?? "")|\(LocalStore.shared.outgoingRevision(server))", initial: true) { _, _ in
            guard let draft else { voicePending = false; return }
            voicePending = DecisionGuidance.voicePending(store: .shared, server: server, draftID: draft)
        }
    }
}

struct ProposalText: View {
    let proposal: TicketProposal
    let lead: Bool
    @Environment(AppStore.self) private var store
    var body: some View {
        PanelsMarkdown(source: proposal.body, baseURL: store.baseURL, emphasizesFirstParagraph: lead)
    }
}

struct DecisionNoteActions: View {
    @Binding var note: String
    let showsSendBack: Bool
    let canReturn: Bool
    let ready: Bool
    var busyAction: String? = nil
    var error: String? = nil
    var noteEnabled = true
    var accessory: AnyView? = nil
    var attachments: ConversationModel? = nil
    var focusRequest = 0
    var blurRequest = 0
    let onApprove: () -> Void
    let onSendBack: () -> Void
    @Environment(\.screenTextEntry) private var textEntry
    @State private var inputID = UUID()
    @State private var requestedNote = false
    private var empty: Bool {
        note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (attachments?.attachments.isEmpty ?? true)
    }
    private var focused: Bool { textEntry?.focus.wrappedValue == inputID }
    var body: some View {
        VStack(spacing: 10) {
            VStack(alignment: .leading, spacing: 6) {
                if let attachments, !attachments.attachments.isEmpty || attachments.preparingPhoto {
                    ConversationAttachmentTray(pieces: attachments.attachments, preparingPhotoNames: attachments.preparingPhotos.values.sorted(),
                        preparing: attachments.preparingDraftPhotos, preparingVideos: Array(attachments.preparingVideos.values), remove: noteEnabled && busyAction == nil ? { index in
                            guard attachments.attachments.indices.contains(index) else { return }
                            attachments.attachments.remove(at: index)
                        } : nil)
                        .padding(.top, 6)
                }
                if let error = attachments?.error {
                    Text(error).textSelection(.enabled).panelsScaledFont(size: 12.5).foregroundStyle(PanelsTheme.Web.error)
                }
                HStack(alignment: .bottom, spacing: 4) {
                    if let attachments {
                        AttachmentMenu(model: attachments) {
                            Image(systemName: "plus").font(.system(size: 16, weight: .medium)).frame(width: 40, height: 40).contentShape(Rectangle())
                        }
                        .buttonStyle(.plain).foregroundStyle(PanelsTheme.Web.secondary)
                        .disabled(!noteEnabled || busyAction != nil)
                        .accessibilityLabel("Add a picture or file")
                        .accessibilityIdentifier("review.attach")
                    }
                    noteField
                    if let accessory { accessory }
                }
            }.padding(.leading, attachments == nil ? 12 : 2).padding(.trailing, 4).padding(.vertical, 1)
                .background(PanelsTheme.Web.composer, in: RoundedRectangle(cornerRadius: 12))
                .overlay(RoundedRectangle(cornerRadius: 12).stroke(focused || (requestedNote && empty) ? PanelsTheme.Web.accent.opacity(0.6) : Color.clear, lineWidth: 1))
            ReviewButtonRow {
                if showsSendBack {
                    Button {
                        if empty { requestedNote = true; textEntry?.requestFocus(inputID) }
                        else { textEntry?.endEditing(); onSendBack() }
                    } label: { actionLabel("Send back", systemImage: "arrow.uturn.backward", active: busyAction == "back") }
                        .buttonStyle(ReviewButtonStyle())
                        .disabled(!ready || !canReturn || !noteEnabled || busyAction != nil)
                        .accessibilityIdentifier("review.sendBack")
                }
                Button { onApprove(); textEntry?.focus.wrappedValue = nil } label: { actionLabel("Approve", systemImage: "checkmark", active: busyAction == "approve") }
                    .buttonStyle(ReviewButtonStyle())
                    .disabled(!ready || !noteEnabled || busyAction != nil)
                    .accessibilityLabel(busyAction == "approve" ? "Saving approval" : "Approve")
                    .accessibilityIdentifier("review.approve")
            }
            if showsSendBack && !canReturn {
                Text("No Worker conversation exists for this revision.").textSelection(.enabled)
                    .panelsScaledFont(size: 12.5).foregroundStyle(PanelsTheme.Web.tertiary).frame(maxWidth: .infinity, alignment: .leading)
            }
            if let error {
                Text(error).textSelection(.enabled).panelsScaledFont(size: 12.5).foregroundStyle(PanelsTheme.Web.error).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityIdentifier("review.decisionError")
            }
        }
        .foregroundStyle(PanelsTheme.Web.text)
        .onChange(of: empty) { _, empty in if !empty { requestedNote = false } }
        .onChange(of: noteEnabled) { _, enabled in if !enabled { textEntry?.endEditing() } }
        .onChange(of: focusRequest) { _, _ in textEntry?.requestFocus(inputID) }
        .onChange(of: blurRequest) { _, _ in textEntry?.endEditing() }
    }
    private var noteField: some View {
        TextField(requestedNote && empty ? "Add a note to send back" : "Add a note for the Worker…", text: $note, axis: .vertical)
            .lineLimit(1...5).panelsScaledFont(size: 15)
            .foregroundStyle(PanelsTheme.Web.strong)
            .frame(minHeight: 32).padding(.vertical, 5)
            .disabled(!noteEnabled || busyAction != nil)
            .accessibilityIdentifier("review.revision")
            .modifier(NotePaste(model: attachments))
            .screenTextInput(inputID)
    }
    private func actionLabel(_ title: String, systemImage: String, active: Bool) -> some View {
        HStack(spacing: 6) { Image(systemName: systemImage).accessibilityHidden(true); Text(title) }.opacity(active ? 0 : 1).overlay { if active { RingSpinner(size: .compact, color: PanelsTheme.Web.text) } }
    }
}

private struct NotePaste: ViewModifier {
    let model: ConversationModel?
    @ViewBuilder func body(content: Content) -> some View {
        if let model { content.modifier(ImagePaste(model: model)) } else { content }
    }
}
