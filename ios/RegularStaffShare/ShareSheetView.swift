import SwiftUI

private typealias Palette = RegularStaffTheme.Web

enum ShareStyle {
    static let tile = Color(dark: 0x222222, light: Paper.well)
    static let iconFill = Color(dark: 0x262626, light: Paper.control)
}

/// This view reads nothing that changes. Each part below observes only what it shows, so a
/// letter in the note updates nothing outside the note.
struct ShareSheetView: View {
    let model: ShareModel
    let cancel: () -> Void

    var body: some View {
        NavigationStack {
            Group {
                if model.client == nil { notSetUp } else { sheet }
            }
            .background(Palette.surface.ignoresSafeArea())
            .navigationTitle("Regular Staff")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarLeading) { closeButton } }
        }
        .tint(Palette.accent)
    }

    @ViewBuilder private var closeButton: some View {
        if #available(iOS 26, *) {
            Button(role: .close, action: cancel)
        } else {
            Button(action: cancel) { Image(systemName: "xmark") }.accessibilityLabel("Close")
        }
    }

    private var notSetUp: some View {
        VStack(spacing: 0) {
            Image(systemName: "iphone").font(.system(size: 40)).foregroundStyle(Palette.tertiary)
            Text("Open Regular Staff first").font(.system(size: 20, weight: .semibold)).foregroundStyle(Palette.strong)
                .padding(.top, 12).padding(.bottom, 6)
            Text("Connect the app to your home once, then share again.").font(.system(size: 15))
                .foregroundStyle(Palette.secondary).multilineTextAlignment(.center)
        }
        .padding(.horizontal, 40).padding(.bottom, 80)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var sheet: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                ShareItemsView(model: model)
                Text("Send to").font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                    .padding(.horizontal, 4).padding(.bottom, 6)
                ShareRecipients(model: model)
            }
            .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { ShareDock(model: model, cancel: cancel) }
    }
}

private extension ShareModel {
    var undelivered: Undelivered? { if case .failed(let value) = phase { value } else { nil } }
}

private struct ShareRecipients: View {
    let model: ShareModel
    @State private var reasonOpen = false
    @ScaledMetric(relativeTo: .body) private var signSize: CGFloat = 16

    var body: some View {
        destinations
        if let note = model.managersNote {
            Text(note).font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                .padding(.horizontal, 4).padding(.top, 8)
        }
    }

    private var destinations: some View {
        VStack(spacing: 0) {
            destination(RoleName.boss, .chief)
            ForEach(model.managers) { manager in
                Palette.border.frame(height: 1)
                destination(InlineMarkdown.label(manager.title), .manager(manager))
            }
        }
        .regularStaffCard(Palette.surface2, radius: 12)
        .disabled(model.isBusy)
    }

    private func destination(_ title: String, _ value: ShareModel.Destination) -> some View {
        let selected = model.destination == value
        let failed = selected ? model.undelivered : nil
        return Button {
            guard !selected else { if failed != nil { reasonOpen = true }; return }
            model.destination = value
            UISelectionFeedbackGenerator().selectionChanged()
        } label: {
            HStack {
                Text(title).font(.system(size: 16)).foregroundStyle(Palette.strong).lineLimit(1)
                Spacer()
                Image(systemName: "checkmark").font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Palette.accent).opacity(selected && failed == nil ? 1 : 0)
            }
            .padding(.horizontal, 14).frame(minHeight: 48).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
        .overlay(alignment: .trailing) { if let failed { sign(failed).padding(.trailing, 7) } }
    }

    /// Why the share did not go, in place of the check of its recipient.
    private func sign(_ undelivered: Undelivered) -> some View {
        let sign = undelivered.sign, side = max(30, signSize + 14)
        return Button { reasonOpen = true } label: {
            Image(systemName: sign.icon).font(.system(size: signSize, weight: .medium))
                .foregroundStyle(sign.failure ? Palette.errorText : Palette.secondary)
                .frame(width: side, height: side).background(ShareStyle.iconFill, in: Circle())
                .contentShape(Rectangle().inset(by: min(0, (side - 44) / 2)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(sign.label)
        .accessibilityIdentifier("share.undelivered")
        .popover(isPresented: $reasonOpen) {
            Text(undelivered.head).font(.footnote).foregroundStyle(Palette.text)
                .fixedSize(horizontal: false, vertical: true)
                .frame(width: 238, alignment: .leading)
                .padding(16)
                .presentationCompactAdaptation(.popover)
        }
    }
}

private struct ShareDock: View {
    let model: ShareModel
    let cancel: () -> Void
    @State private var focus = ShareNoteFocus()

    var body: some View {
        VStack(spacing: 10) {
            ShareNote(model: model, focus: focus)
            if model.hasUnreadableLink && !model.isBusy {
                if model.phase == .ready {
                    Text("Could not read the link. Nothing was sent.")
                        .font(.subheadline).foregroundStyle(Palette.errorText)
                    Button("Retry") {
                        focus.end()
                        Task { await model.retryLinks() }
                    }
                    .buttonStyle(ShareActionStyle())
                    .disabled(model.preparingKind != nil)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 24) { linkChoices.fixedSize() }
                    VStack(spacing: 0) { linkChoices }
                }
            } else {
                ShareSendButton(model: model, focus: focus)
            }
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 10)
        .background(Palette.surface)
        .overlay(alignment: .top) { Palette.border.frame(height: 1) }
    }

    @ViewBuilder private var linkChoices: some View {
        Button("Cancel", role: .cancel, action: cancel)
            .frame(minHeight: 44)
        if model.hasNote {
            Button("Send note without link") {
                focus.end()
                Task { await model.send(withoutUnreadableLinks: true) }
            }
            .disabled(!model.canSendWithoutLink)
            .frame(minHeight: 44)
        }
    }
}

private struct ShareNote: View {
    let model: ShareModel
    let focus: ShareNoteFocus
    @State private var height = ShareNoteTextView.oneLine
    @State private var focused = false

    var body: some View {
        ShareNoteEditor(model: model, focus: focus, busy: model.isBusy, height: $height, focused: $focused)
            .frame(height: height)
            .padding(12)
            .frame(minHeight: 44)
            .background(Palette.composer, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(focused ? Palette.accent.opacity(0.6) : RegularStaffTheme.cardEdge, lineWidth: 1))
    }
}

private struct ShareSendButton: View {
    let model: ShareModel
    let focus: ShareNoteFocus

    private var sendTitle: String {
        switch model.phase {
        case .failed(let undelivered): undelivered.unconfirmed ? "Send again" : "Try again"
        case .sending: "Sending"
        case .waiting:
            switch model.preparingKind {
            case .video: "Preparing video"
            case .photo: "Preparing photo"
            default: "Preparing"
            }
        case .ready: model.destination == .choose ? "Choose a recipient" : "Send to " + model.destinationName
        }
    }

    var body: some View {
        Button {
            focus.end()
            Task { await model.send() }
        } label: {
            HStack(spacing: 10) {
                if model.isBusy { ShareRing(track: RegularStaffTheme.ink.opacity(0.25), head: RegularStaffTheme.ink) }
                Text(sendTitle).lineLimit(1)
            }
        }
        .buttonStyle(ShareActionStyle(busy: model.isBusy))
        .disabled(!model.canSend)
        .accessibilityIdentifier("share.send")
        .onChange(of: model.undelivered) { _, failure in
            if failure?.unconfirmed == false { UINotificationFeedbackGenerator().notificationOccurred(.error) }
        }
    }
}

private struct ShareRing: View {
    let track: Color
    let head: Color
    @State private var turning = false

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: 2)
            Circle().trim(from: 0, to: 0.25).stroke(head, style: StrokeStyle(lineWidth: 2, lineCap: .round))
        }
        .frame(width: 16, height: 16)
        .rotationEffect(.degrees(turning ? 360 : 0))
        .animation(.linear(duration: 0.8).repeatForever(autoreverses: false), value: turning)
        .onAppear { turning = true }
    }
}

private struct ShareActionStyle: ButtonStyle {
    var busy = false
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.system(size: 16.5, weight: .semibold)).foregroundStyle(RegularStaffTheme.ink)
            .frame(maxWidth: .infinity).frame(height: 54)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: 12))
            .opacity(enabled || busy ? 1 : 0.5)
            .scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}
