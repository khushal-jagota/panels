import SwiftUI

struct ConversationQueueTray: View {
    typealias Prompt = ConversationConfiguration.HeldPrompt
    let model: ConversationModel
    let backend: TicketBackend?
    let keyboardUp: Bool
    let card: Bool
    let changingID: String?
    let change: (Prompt, ConversationQueueChange) -> Void
    let edit: (Prompt) -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.barAtSide) private var barAtSide
    @State private var openID: String?
    @State private var heights: [String: CGFloat] = [:]
    /// One line of the queue's text at the current text size.
    @ScaledMetric(relativeTo: .subheadline) private var lineHeight: CGFloat = 20
    private var rowHeight: CGFloat { max(44, lineHeight + 16) }
    @State private var position = ScrollPosition(edge: .bottom)
    @State private var pinned = true
    @State private var faded = false

    private var height: CGFloat {
        let prompts = model.waitingPrompts
        let limit: CGFloat = keyboardUp ? 236 : 320
        if let openID {
            return min(limit, (heights[openID] ?? rowHeight) + (prompts.count > 1 ? rowHeight : 0) + 8)
        }
        // The newest rows. A row that says it switches the model is taller than one line.
        let shown = prompts.suffix(keyboardUp ? 2 : 3)
        let rows = shown.reduce(0) { $0 + (heights[$1.heldPromptId] ?? rowHeight) }
        let tallest = shown.contains { $0.selectionChange != nil } ? limit : .infinity
        return min(tallest, rows + 8)
    }

    private var divider: Color {
        Color(dark: .white.opacity(0.07), light: RegularStaffTheme.lift.opacity(0.09)) // --cv-line
    }

    var body: some View {
        let prompts = model.waitingPrompts
        let shape = UnevenRoundedRectangle(topLeadingRadius: 14, topTrailingRadius: 14)
        VStack(spacing: 0) {
            if let reason = model.machineWaitingReason {
                Text(reason).conversationMetadata().foregroundStyle(RegularStaffTheme.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 14).padding(.vertical, 6)
            }
            rows(prompts)
        }
        .background(RegularStaffTheme.Web.answer)
        .clipShape(shape)
        .overlay(shape.strokeBorder(RegularStaffTheme.border).padding(.bottom, -1).clipped())
        .padding(.horizontal, (card ? ConversationLayout.cardInset : ConversationLayout.restingInset(barAtSide: barAtSide)) + 12)
        .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: card)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(prompts.count == 1 ? "1 queued message" : "\(prompts.count) queued messages")
    }

    private func rows(_ prompts: [Prompt]) -> some View {
        ScrollView {
            VStack(spacing: 0) {
                ForEach(prompts, id: \.heldPromptId) { prompt in
                    let id = prompt.heldPromptId
                    row(prompt, open: openID == id)
                        .overlay(alignment: .top) {
                            if id != prompts.first?.heldPromptId {
                                divider.frame(height: 1).padding(.leading, 14)
                            }
                        }
                        .opacity(changingID == id ? 0.45 : 1)
                        .transition(.queueFold)
                        .id(id)
                }
            }
            .scrollTargetLayout()
            .padding(.bottom, 8)
            .disabled(changingID != nil)
        }
        .scrollIndicators(.hidden)
        .scrollBounceBehavior(.basedOnSize)
        .defaultScrollAnchor(.bottom, for: .initialOffset)
        .scrollPosition($position)
        .onScrollGeometryChange(for: CGFloat.self) {
            $0.contentSize.height - $0.visibleRect.height
        } action: { _, overflow in
            if overflow <= 0 { pinned = true }
            if pinned, openID == nil { position.scrollTo(edge: .bottom) }
        }
        .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.minY > 2 } action: { _, value in
            faded = value
        }
        .onScrollPhaseChange { _, phase, context in
            if phase == .interacting { pinned = false }
            if phase == .idle {
                let geometry = context.geometry
                pinned = geometry.visibleRect.maxY >= geometry.contentSize.height - 2
            }
        }
        .frame(height: height)
        .onChange(of: openID) {
            if let openID { position.scrollTo(id: openID, anchor: .top) }
        }
        .onChange(of: openID.flatMap { heights[$0] }) {
            if let openID { position.scrollTo(id: openID, anchor: .top) }
        }
        .onChange(of: prompts.map(\.heldPromptId)) { _, ids in
            if let openID, !ids.contains(openID) { self.openID = nil }
        }
        .mask {
            VStack(spacing: 0) {
                LinearGradient(colors: [.clear, .black], startPoint: .top, endPoint: .bottom)
                    .frame(height: faded ? 24 : 0)
                Color.black
            }
        }
    }

    private func row(_ prompt: Prompt, open: Bool) -> some View {
        let steer = model.queueSteer(for: prompt)
        let switchLine = model.switchLine(for: prompt, in: backend)
        let waitsToSwitch = prompt.selectionChange?.accountId != nil && switchLine != nil
        return HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Button {
                    openID = open ? nil : prompt.heldPromptId
                } label: {
                    let sender = prompt.queueSender.map { Text("\($0): ").foregroundColor(RegularStaffTheme.faint) } ?? Text("")
                    Text("\(sender)\(prompt.queueLabel)")
                        .font(ConversationTypography.body).foregroundStyle(RegularStaffTheme.text)
                        .multilineTextAlignment(.leading).lineLimit(open ? nil : 1)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.vertical, open ? 12 : 0)
                        .frame(maxWidth: .infinity, minHeight: rowHeight, alignment: .leading)
                        .padding(.leading, 14)
                        .contentShape(Rectangle())
                }
                if let switchLine, waitsToSwitch {
                    switchWords(switchLine).fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, 14).padding(.bottom, 5)
                } else if let switchLine {
                    ViewThatFits(in: .horizontal) {
                        HStack(spacing: 8) {
                            switchWords(switchLine).lineLimit(1)
                            Spacer(minLength: 0)
                            lineButton("Send now to switch", .sendNow, prompt)
                        }
                        VStack(alignment: .leading, spacing: 0) {
                            switchWords(switchLine).fixedSize(horizontal: false, vertical: true)
                            lineButton("Send now to switch", .sendNow, prompt)
                        }
                    }
                    .padding(.leading, 14).padding(.bottom, 5)
                } else if open {
                    // Send now can stop the turn, so a tap meant for Steer must not reach it.
                    HStack(spacing: 16) {
                        if steer != .hidden { lineButton("Steer", .steer, prompt) }
                        lineButton("Send now", .sendNow, prompt)
                    }
                    // Each button reacts 7 points above and below its drawing.
                    .padding(.leading, 14).padding(.top, -7).padding(.bottom, 5)
                }
            }
            Button { change(prompt, .discard) } label: {
                Image(systemName: "xmark").font(.system(size: 13))
                    .foregroundStyle(RegularStaffTheme.Item.quiet).frame(width: 44, height: rowHeight)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("Remove from the queue")
        }
        .buttonStyle(.plain)
        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { heights[prompt.heldPromptId] = $0 }
        .contextMenu {
            if steer != .hidden {
                Button("Steer", systemImage: "arrow.turn.down.right") { change(prompt, .steer) }
                    .disabled(steer != .enabled)
            }
            if !waitsToSwitch { Button("Send now", systemImage: "arrow.up") { change(prompt, .sendNow) } }
            Button("Edit", systemImage: "pencil") { edit(prompt) }
            if !prompt.text.isEmpty {
                Button("Copy", systemImage: "doc.on.doc") { UIPasteboard.general.string = prompt.text }
            }
            Button("Remove", systemImage: "trash", role: .destructive) { change(prompt, .discard) }
        }
    }

    private func switchWords(_ words: String) -> some View {
        Text(words).conversationMetadata().foregroundStyle(RegularStaffTheme.muted)
    }

    private func lineButton(_ title: String, _ action: ConversationQueueChange, _ prompt: Prompt) -> some View {
        let enabled = model.offersQueueChange(action, changing: changingID != nil)
        return Button { change(prompt, action) } label: {
            Text(title)
                .font(.system(size: 15, weight: .medium))
                .foregroundStyle(enabled ? RegularStaffTheme.text : RegularStaffTheme.faint)
                .padding(.horizontal, 14).frame(height: 30)
                .background(RegularStaffTheme.Item.control, in: Capsule())
                .frame(height: 44)
                .contentShape(Rectangle())
        }
            .disabled(!enabled).opacity(enabled ? 1 : 0.6)
    }
}

extension AnyTransition {
    static var queueFold: AnyTransition {
        .modifier(active: QueueFold(amount: 0), identity: QueueFold(amount: 1))
    }
}

private struct QueueFold: ViewModifier {
    let amount: CGFloat
    func body(content: Content) -> some View {
        content.scaleEffect(x: 1, y: amount, anchor: .bottom).opacity(amount)
    }
}
