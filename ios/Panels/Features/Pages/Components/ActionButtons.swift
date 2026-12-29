import SwiftUI

private extension EnvironmentValues {
    @Entry var askPageQuestion: (ActionPresses) -> Void = { _ in }
}

/// The page keeps the question open even if a refresh removes the entire button group.
struct PageActionAnswers: ViewModifier {
    @State private var answering: ActionPresses?

    private var isPresented: Binding<Bool> {
        Binding { answering?.box?.action.ask != nil } set: { if !$0 { answering?.close() } }
    }

    func body(content: Content) -> some View {
        content
            .environment(\.askPageQuestion, { answering = $0 })
            .sheet(isPresented: isPresented, onDismiss: { answering = nil }) {
                if let answering { ActionBox(presses: answering) }
            }
    }
}

/// The buttons of a Manager on its page: the typical buttons, or HTML that draws them. The HTML
/// only names a saved action.
struct ActionButtons: View {
    let actions: [SavedButton]
    var file: String? = nil
    let holder: PageHolder
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.askPageQuestion) private var askPageQuestion
    @State private var presses = ActionPresses()
    private var isPressable: Bool { holder.id.map { store.archivedAt($0) == nil } ?? true }

    var body: some View {
        Group { if let file { DrawnButtons(file: file, presses: presses, isPressable: isPressable) { typical }.id(file) } else { typical } }
            .onAppear(perform: connect)
            .onChange(of: actions) { connect() }
            .onChange(of: isPressable) { connect() }
            .onChange(of: presses.box?.action.ask) { _, question in
                if question != nil { askPageQuestion(presses) }
            }
            .onChange(of: presses.done?.answer) { _, answer in
                guard let answer else { return }
                Haptics.play(.success)
                AccessibilityNotification.Announcement("\(answer.done): \(answer.what)").post()
            }
            .onChange(of: presses.box?.step) { _, step in
                switch step {
                case .failed, .changed: Haptics.play(.error)
                default: break
                }
            }
    }

    private func connect() {
        presses.actions = actions
        presses.isPressable = isPressable
        presses.send = { [client = store.client, holder] in try await client.press($0, of: holder, $1) }
        presses.openChat = { [openRoute, holder] in openRoute(.conversation(owner: holder.conversationOwner, id: nil, linked: false)) }
    }

    private var typical: some View {
        ButtonRow(spacing: 8) {
            ForEach(actions, id: \.name) { action in
                let answer = presses.done.flatMap { $0.action == action ? $0.answer : nil }
                let runs = presses.running == action
                Button { Haptics.play(.tap); presses.press(action) } label: {
                    // The button gets no narrower while it says what it did.
                    ZStack {
                        Text(verbatim: action.label).opacity(answer != nil || runs ? 0 : 1)
                        if let answer { Label(answer.done, systemImage: "checkmark").labelStyle(DoneLabel()) }
                    }
                    .overlay { if runs { RingSpinner(size: .compact) } }
                }
                .buttonStyle(ActionButtonStyle())
                .disabled(!isPressable)
                .accessibilityLabel(Text(verbatim: action.label))
                .accessibilityValue(answer?.done ?? (runs ? "Working" : ""))
                .accessibilityIdentifier("action-button-\(action.name)")
                .popover(isPresented: presses.opens { $0.action.name == action.name && !$0.place.isDrawn }, arrowEdge: .top) { ActionBox(presses: presses) }
            }
        }
    }

}

/// The buttons in HTML of a Manager.
private struct DrawnButtons<Instead: View>: View {
    let file: String
    let presses: ActionPresses
    let isPressable: Bool
    /// The typical buttons, in place of HTML that cannot run.
    @ViewBuilder let instead: Instead
    @Environment(AppStore.self) private var store
    @State private var frame: SealedFrame?
    /// The place of buttons in HTML that never showed on this phone.
    private static var firstHeight: Double { 96 }

    var body: some View {
        Group {
            if let frame {
                SealedHTMLView(frame: frame, title: "Buttons", holds: .part, isFull: .constant(false),
                               read: { [files = store.client.cardFiles] _ in try await files.html(file) }) { instead }
                    .popover(isPresented: presses.opens(\.place.isDrawn), attachmentAnchor: .rect(.rect(place)), arrowEdge: .top) { ActionBox(presses: presses) }
            } else { Color.clear.frame(height: Self.firstHeight) }
        }
        .allowsHitTesting(isPressable).opacity(isPressable ? 1 : 0.5)
        .onAppear {
            guard frame == nil else { return }
            frame = SealedFrame(page: .bundled, home: store.baseURL, address: file, windowHeight: LiveHTMLPart.windowHeight, firstHeight: Self.firstHeight)
            frame?.presses = presses
        }
        // The width changes when the phone turns.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { _ in frame?.windowHeight = LiveHTMLPart.windowHeight }
    }

    private var place: CGRect { if case .drawn(let place) = presses.box?.place { place } else { .zero } }
}

private extension ActionPresses {
    func opens(_ stands: @escaping (Box) -> Bool) -> Binding<Bool> {
        Binding { self.box.map { $0.action.ask == nil && stands($0) } ?? false } set: { if !$0 { self.close() } }
    }
}

/// The box at a button: it asks for what is missing, asks before a step, and says what was done.
private struct ActionBox: View {
    let presses: ActionPresses
    /// The words stay while the box closes.
    @State private var last: ActionPresses.Box?
    @State private var answer = ""
    @FocusState private var types: Bool

    var body: some View {
        Group {
            if let box = presses.box ?? last { content(box) }
        }
        .regularStaffScaledFont(size: 14)
        .foregroundStyle(RegularStaffTheme.Web.text)
        .padding(isSheet ? 20 : 12)
        .frame(maxWidth: isSheet ? .infinity : nil, maxHeight: isSheet ? .infinity : nil, alignment: .topLeading)
        .presentationCompactAdaptation(isSheet ? .sheet : .popover)
        .presentationDetents([.medium, .large])
        .presentationBackground(RegularStaffTheme.Web.raised)
        .interactiveDismissDisabled(presses.running != nil)
        .onChange(of: presses.box, initial: true) { _, box in if let box { last = box } }
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("action-box")
    }

    @ViewBuilder private func content(_ box: ActionPresses.Box) -> some View {
        switch box.step {
        case .done(let said):
            Label("\(said.done): \(said.what)", systemImage: "checkmark").labelStyle(DoneLabel())
                .modifier(BoxWords())
        case .failed(let reason, _):
            HStack(spacing: 12) {
                Text(reason).foregroundStyle(RegularStaffTheme.error).modifier(BoxWords())
                Button("Try again") { presses.go("") }.buttonStyle(ActionButtonStyle()).fixedSize()
            }
        case .changed(let reason, _):
            if answer.isEmpty {
                Text(reason).foregroundStyle(RegularStaffTheme.error).modifier(BoxWords())
            } else {
                VStack(alignment: .leading, spacing: 12) {
                    Text(reason).foregroundStyle(RegularStaffTheme.error).fixedSize(horizontal: false, vertical: true)
                    CopyKey(text: answer, label: "Copy answer")
                    ScrollView {
                        Text(verbatim: answer).textSelection(.enabled)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityIdentifier("action-kept-answer")
                    }.scrollBounceBehavior(.basedOnSize)
                }
            }
        case .asks, .runs:
            let runs = box.step == .runs
            VStack(alignment: .leading, spacing: 8) {
                if box.action.ask != nil || box.isClosed, let question = box.action.question {
                    Text(verbatim: box.isClosed ? HiddenCharacters.visible(question) : question).modifier(BoxWords())
                }
                if box.isClosed {
                    ScrollView {
                        ConnectionRequestFields(box.action.sends(answer.trimmingCharacters(in: .whitespacesAndNewlines))) {
                            Text(verbatim: $0).fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(width: isSheet ? nil : 290).frame(maxHeight: isSheet ? .infinity : 260).scrollBounceBehavior(.basedOnSize)
                    .accessibilityIdentifier("action-sends")
                }
                HStack(spacing: 12) {
                    if let ask = box.action.ask {
                        TextField(ask, text: $answer).focused($types).submitLabel(.send)
                            .regularStaffScaledFont(size: 16)
                            .padding(.horizontal, 10).frame(minWidth: 210, maxWidth: isSheet ? .infinity : 210).frame(minHeight: 40)
                            .background(RegularStaffTheme.Web.recessed, in: RoundedRectangle(cornerRadius: 10))
                            .disabled(runs)
                            .onSubmit { go() }
                            // Only a sure press puts the keyboard in the answer.
                            .onAppear { types = box.sure }
                            .accessibilityIdentifier("action-answer")
                    } else if !box.isClosed, let question = box.action.question { Text(verbatim: question).modifier(BoxWords()) }
                    Button(action: go) {
                        Text(verbatim: box.action.go).opacity(runs ? 0 : 1)
                            .overlay { if runs { RingSpinner(size: .compact, color: RegularStaffTheme.ink) } }
                    }
                    .buttonStyle(ActionButtonStyle(isPrimary: true))
                    .fixedSize()
                    .accessibilityLabel(Text(verbatim: box.action.go))
                    .accessibilityIdentifier("action-go")
                }
            }
        }
    }

    private var isSheet: Bool { (presses.box ?? last)?.action.ask != nil }

    private func go() {
        if presses.box?.action.ask != nil, answer.allSatisfy(\.isWhitespace) { types = true }
        presses.go(answer)
    }
}

/// A popover takes the width of its words on one line, so long words need a limit.
private struct BoxWords: ViewModifier {
    func body(content: Content) -> some View {
        content.multilineTextAlignment(.leading).frame(maxWidth: 230, alignment: .leading).fixedSize(horizontal: false, vertical: true)
    }
}

private struct DoneLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) { configuration.icon.font(.caption.weight(.semibold)); configuration.title }
            .foregroundStyle(RegularStaffTheme.Web.success)
    }
}

private struct ActionButtonStyle: ButtonStyle {
    var isPrimary = false
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.regularStaffScaledFont(size: 14, weight: .medium)
            .foregroundStyle(!isEnabled ? RegularStaffTheme.Web.faint : isPrimary ? RegularStaffTheme.ink : RegularStaffTheme.Web.text)
            .padding(.horizontal, 14).padding(.vertical, 6).frame(minHeight: 36)
            .background(isPrimary ? RegularStaffTheme.Web.strong : configuration.isPressed ? RegularStaffTheme.Web.inputHover : RegularStaffTheme.Web.button,
                        in: RoundedRectangle(cornerRadius: 10))
            .scaleEffect(configuration.isPressed && !reduceMotion ? 0.98 : 1)
            // Rows stand 8 apart, so the touch areas of two rows meet and do not overlap.
            .contentShape(Rectangle().inset(by: -4))
    }
}

/// Buttons side by side, on more lines if they need them.
private struct ButtonRow: Layout {
    let spacing: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let frames = frames(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: frames.map(\.maxX).max() ?? 0, height: frames.map(\.maxY).max() ?? 0)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(subviews, width: bounds.width)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY), proposal: ProposedViewSize(frame.size))
        }
    }
    private func frames(_ subviews: Subviews, width: CGFloat) -> [CGRect] {
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0
        return subviews.map { view in
            var size = view.sizeThatFits(.unspecified)
            if size.width > width { size = view.sizeThatFits(ProposedViewSize(width: width, height: nil)) }
            // The bounds can lose a fraction of a point.
            if x > 0, x + size.width > width + 0.5 { x = 0; y += line + spacing; line = 0 }
            defer { x += size.width + spacing; line = max(line, size.height) }
            return CGRect(origin: CGPoint(x: x, y: y), size: size)
        }
    }
}

/// A heading with its buttons at the right end, or under it if they do not fit beside it.
struct ButtonHeading: Layout {
    private static let gap: CGFloat = 16

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity, (title, buttons, isBeside) = parts(subviews, width: width)
        let whole = width.isFinite ? width : title.width + Self.gap + buttons.width
        return CGSize(width: whole, height: isBeside ? max(title.height, buttons.height - 12) : title.height + 8 + buttons.height)
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let (title, buttons, isBeside) = parts(subviews, width: bounds.width)
        if isBeside {
            subviews[0].place(at: CGPoint(x: bounds.minX, y: bounds.midY), anchor: .leading, proposal: ProposedViewSize(title))
            subviews[1].place(at: CGPoint(x: bounds.maxX, y: bounds.midY), anchor: .trailing, proposal: ProposedViewSize(buttons))
        } else {
            subviews[0].place(at: bounds.origin, proposal: ProposedViewSize(title))
            subviews[1].place(at: CGPoint(x: bounds.minX, y: bounds.maxY), anchor: .bottomLeading, proposal: ProposedViewSize(buttons))
        }
    }
    private func parts(_ subviews: Subviews, width: CGFloat) -> (title: CGSize, buttons: CGSize, isBeside: Bool) {
        let title = subviews[0].sizeThatFits(.unspecified), buttons = subviews[1].sizeThatFits(.unspecified)
        if title.width + Self.gap + buttons.width <= width { return (title, buttons, true) }
        let line = ProposedViewSize(width: width, height: nil)
        return (subviews[0].sizeThatFits(line), subviews[1].sizeThatFits(line), false)
    }
}

/// The buttons above the list of Tickets. They take a third of the screen at most, so the list stays in view.
struct ButtonsAboveTickets<Content: View>: View {
    @ViewBuilder let content: Content
    @State private var height: CGFloat = 0
    @State private var limit: CGFloat = .infinity

    var body: some View {
        ScrollView { content.onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height = $0 } }
            .scrollDisabled(height <= limit)
            .scrollClipDisabled(height <= limit)
            .frame(height: min(height, limit))
            .onGeometryChange(for: CGFloat.self) { _ in Self.third } action: { limit = $0 }
            .accessibilityElement(children: .contain).accessibilityLabel("Buttons")
    }

    private static var third: CGFloat {
        let screen = UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.coordinateSpace.bounds.height }.first
        return (screen ?? .infinity) / 3
    }
}
