import SwiftUI

private typealias Palette = PanelsTheme.Web

private extension PanelsTheme.Web {
    static let tile = Color(dark: 0x222222, light: Paper.well)
    static let iconFill = Color(dark: 0x262626, light: Paper.control)
    static let ringTrack = Color(hex: 0x4a4a4a)
    static let ringHead = Color(hex: 0xd9d9d9)
    static let scrimError = Color(hex: 0xf0c9c6)
}

struct ShareSheetView: View {
    @Bindable var model: ShareModel
    let cancel: () -> Void
    @FocusState private var noteFocused: Bool
    @State private var reasonOpen = false
    @ScaledMetric(relativeTo: .body) private var signSize: CGFloat = 16
    private var undelivered: Undelivered? { if case .failed(let value) = model.phase { value } else { nil } }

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
                if !model.items.isEmpty { shared.padding(.bottom, 20) }
                Text("Send to").font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                    .padding(.horizontal, 4).padding(.bottom, 6)
                destinations
                if let note = model.managersNote {
                    Text(note).font(.system(size: 13)).foregroundStyle(Palette.tertiary)
                        .padding(.horizontal, 4).padding(.top, 8)
                }
            }
            .padding(.horizontal, 16).padding(.top, 4).padding(.bottom, 14)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollDismissesKeyboard(.interactively)
        .safeAreaInset(edge: .bottom, spacing: 0) { dock }
    }

    // MARK: Shared items

    private var shared: some View {
        let media = model.items.filter(\.isMedia)
        return VStack(alignment: .leading, spacing: 8) {
            if media.count == 1 { single(media[0]) }
            else if media.count > 1 {
                LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 6), count: 4), spacing: 6) {
                    ForEach(media) { tile($0) }
                }
            }
            ForEach(media.filter { $0.error != nil }) { item in
                Text(left(item)).font(.system(size: 13)).foregroundStyle(Palette.error).padding(.horizontal, 2)
            }
            ForEach(model.items.filter { !$0.isMedia }) { card($0) }
        }
    }

    private func left(_ item: ShareItem) -> String {
        let thing = item.kind == .video ? "This video" : "This photo"
        return thing + (item.tooLarge ? " is too large to include." : " could not be included.") + " The rest will send."
    }

    private func single(_ item: ShareItem) -> some View {
        Group {
            if let preview = item.preview {
                Image(decorative: preview, scale: 1).resizable().scaledToFit()
                    .overlay(alignment: .bottomLeading) { badge(item) }
                    .overlay { state(item, icon: 22) }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
                    .frame(maxWidth: .infinity, maxHeight: 176, alignment: .leading)
            } else {
                Palette.tile.frame(width: 132, height: 176)
                    .overlay { state(item, icon: 22) }
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            }
        }
        .accessibilityElement()
        .accessibilityLabel(item.kind == .video ? "Video" : "Photo")
    }

    private func tile(_ item: ShareItem) -> some View {
        Palette.tile.aspectRatio(1, contentMode: .fit)
            .overlay { if let preview = item.preview { Image(decorative: preview, scale: 1).resizable().scaledToFill() } }
            .overlay(alignment: .bottomLeading) { badge(item) }
            .overlay { state(item, icon: 22) }
            .clipShape(RoundedRectangle(cornerRadius: 10))
            .accessibilityElement()
            .accessibilityLabel(item.kind == .video ? "Video" : "Photo")
    }

    @ViewBuilder private func badge(_ item: ShareItem) -> some View {
        if item.kind == .video, let duration = item.duration {
            HStack(spacing: 4) {
                Image(systemName: "play.fill").font(.system(size: 9))
                Text(Self.length(duration))
            }
            .font(.system(size: 12, weight: .semibold)).monospacedDigit().foregroundStyle(.white)
            .shadow(color: .black.opacity(0.6), radius: 3, y: 1)
            .padding(6)
        }
    }

    @ViewBuilder private func state(_ item: ShareItem, icon: CGFloat) -> some View {
        if item.preparing {
            Color.black.opacity(0.45).overlay { ShareRing(track: Palette.ringTrack, head: Palette.ringHead) }
        } else if item.error != nil {
            Color.black.opacity(0.55).overlay {
                Image(systemName: "exclamationmark.triangle").font(.system(size: icon)).foregroundStyle(Palette.scrimError)
            }
        }
    }

    private static func length(_ seconds: Double) -> String {
        let whole = Int(seconds.rounded())
        return "\(whole / 60):" + String(format: "%02d", whole % 60)
    }

    @ViewBuilder private func card(_ item: ShareItem) -> some View {
        switch item.kind {
        case .text where item.error == nil:
            Text(InlineMarkdown.label(item.text ?? "")).font(.system(size: 15)).foregroundStyle(Palette.text).lineLimit(6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, 14).padding(.vertical, 12)
                .panelsCard(Palette.surface2, radius: 12)
        case .link where item.error == nil:
            let host = Self.host(item.text)
            row(title: item.title.map(InlineMarkdown.label) ?? host, detail: item.title == nil ? nil : host, failed: false) {
                if let icon = item.icon { Image(decorative: icon, scale: 1).resizable().scaledToFit().frame(width: 28, height: 28) }
                else { Text(host.prefix(1).uppercased()).font(.system(size: 17, weight: .semibold)).foregroundStyle(Palette.tertiary) }
            }
        default:
            let failure = item.error == nil ? nil : item.tooLarge ? "Too large to include" : "Could not be included"
            row(title: item.name.isEmpty ? "File" : item.name, detail: failure ?? item.detail, failed: failure != nil) {
                Image(systemName: "doc").font(.system(size: 20)).foregroundStyle(Palette.tertiary)
            }
        }
    }

    private func row(title: String, detail: String?, failed: Bool, @ViewBuilder icon: () -> some View) -> some View {
        HStack(spacing: 12) {
            RoundedRectangle(cornerRadius: 8).fill(Palette.iconFill).frame(width: 44, height: 44).overlay { icon() }
            VStack(alignment: .leading, spacing: 2) {
                Text(title).font(.system(size: 15, weight: .medium)).foregroundStyle(Palette.strong).lineLimit(1)
                if let detail { Text(detail).font(.system(size: 13)).foregroundStyle(failed ? Palette.error : Palette.tertiary).lineLimit(1) }
            }
            Spacer(minLength: 0)
        }
        .padding(10).frame(minHeight: 64)
        .panelsCard(Palette.surface2, radius: 12)
    }

    private static func host(_ link: String?) -> String {
        let host = link.flatMap(URL.init(string:))?.host() ?? link ?? ""
        return host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
    }

    // MARK: Destinations

    private var destinations: some View {
        VStack(spacing: 0) {
            destination(RoleName.boss, .chief)
            ForEach(model.managers) { manager in
                Palette.border.frame(height: 1)
                destination(InlineMarkdown.label(manager.title), .manager(manager))
            }
        }
        .panelsCard(Palette.surface2, radius: 12)
        .disabled(model.isBusy)
    }

    private func destination(_ title: String, _ value: ShareModel.Destination) -> some View {
        let selected = model.destination == value
        let failed = selected ? undelivered : nil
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
                .frame(width: side, height: side).background(Palette.iconFill, in: Circle())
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

    // MARK: Dock

    private var dock: some View {
        VStack(spacing: 10) {
            note
            sendButton
        }
        .padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 10)
        .background(Palette.surface)
        .overlay(alignment: .top) { Palette.border.frame(height: 1) }
        .onChange(of: undelivered) { _, failure in
            if failure?.unconfirmed == false { UINotificationFeedbackGenerator().notificationOccurred(.error) }
        }
    }

    private var note: some View {
        TextField("", text: $model.message, prompt: Text("Add a note…").foregroundStyle(Palette.tertiary), axis: .vertical)
            .lineLimit(1...5).font(.system(size: 15)).foregroundStyle(Palette.strong)
            .focused($noteFocused)
            .padding(12)
            .frame(minHeight: 44)
            .background(Palette.composer, in: RoundedRectangle(cornerRadius: 12))
            .overlay(RoundedRectangle(cornerRadius: 12).stroke(noteFocused ? Palette.accent.opacity(0.6) : PanelsTheme.cardEdge, lineWidth: 1))
            .disabled(model.isBusy)
    }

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

    private var sendButton: some View {
        Button {
            noteFocused = false
            Task { await model.send() }
        } label: {
            HStack(spacing: 10) {
                if model.isBusy { ShareRing(track: PanelsTheme.ink.opacity(0.25), head: PanelsTheme.ink) }
                Text(sendTitle).lineLimit(1)
            }
            .font(.system(size: 16.5, weight: .semibold)).foregroundStyle(PanelsTheme.ink)
            .frame(maxWidth: .infinity).frame(height: 54)
            .background(Palette.accent, in: RoundedRectangle(cornerRadius: 12))
            .opacity(model.canSend || model.isBusy ? 1 : 0.5)
        }
        .buttonStyle(PressStyle())
        .disabled(!model.canSend)
        .accessibilityIdentifier("share.send")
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

private struct PressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.scaleEffect(configuration.isPressed ? 0.98 : 1)
    }
}
