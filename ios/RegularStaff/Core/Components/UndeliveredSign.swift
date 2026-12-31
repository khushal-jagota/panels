import SwiftUI

/// The round sign of a message that did not go, or that may have arrived. It holds the menu with the words.
struct UndeliveredSign: View {
    static let gap: CGFloat = 9
    let undelivered: Undelivered
    /// The message's words, for "Copy message".
    var message = ""
    /// Opened by a tap on the message too.
    @Binding var open: Bool
    var run: (Undelivered.Action) -> Void = { _ in }
    @ScaledMetric(relativeTo: .body) private var iconSize: CGFloat = 16
    @State private var afterClosing: Undelivered.Action?
    private var side: CGFloat { max(30, iconSize + 14) }

    var body: some View {
        let sign = undelivered.sign
        Button {
            Haptics.play(.tap)
            if let action = sign.action { run(action) } else { open = true }
        } label: {
            Image(systemName: sign.icon).font(.system(size: iconSize, weight: .medium))
                .foregroundStyle(sign.failure ? RegularStaffTheme.Item.failure : RegularStaffTheme.Item.quiet)
                .frame(width: side, height: side)
                .background(RegularStaffTheme.Focus.bubble, in: Circle())
                .contentShape(Rectangle().inset(by: min(0, (side - 44) / 2)))
        }
        .buttonStyle(.plain)
        .accessibilityLabel(sign.label)
        .accessibilityIdentifier(sign.failure ? "undelivered.sign" : "unconfirmed.sign")
        .popover(isPresented: $open) {
            UndeliveredMenu(undelivered: undelivered, actions: undelivered.actions.filter { $0 != .copyMessage || !message.isEmpty }) { action in
                open = false
                // Each of these opens a sheet or a dialog, which cannot stand beside the menu.
                if action == .chooseModel || action == .newConversation { afterClosing = action } else { run(action) }
            }
            .presentationCompactAdaptation(.popover)
            .onDisappear {
                guard let action = afterClosing else { return }
                afterClosing = nil
                run(action)
            }
        }
    }
}

private struct UndeliveredMenu: View {
    let undelivered: Undelivered
    let actions: [Undelivered.Action]
    let choose: (Undelivered.Action) -> Void
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        Group {
            if typeSize.isAccessibilitySize { ScrollView { content }.scrollBounceBehavior(.basedOnSize) } else { content }
        }
        .frame(width: 270)
        .accessibilityIdentifier("undelivered.menu")
    }
    private var content: some View {
        VStack(alignment: .leading, spacing: 0) {
            Text(InlineMarkdown.label(undelivered.head))
                .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize)
                .foregroundStyle(RegularStaffTheme.Item.quiet)
                .lineLimit(typeSize.isAccessibilitySize ? nil : 4)
                .fixedSize(horizontal: false, vertical: true)
                .padding(.horizontal, 16).padding(.vertical, 12)
            ForEach(actions, id: \.self) { action in
                Divider()
                Button(role: action == .dismiss ? .destructive : nil) { choose(action) } label: {
                    Text(action.title).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.readingSize)
                        .foregroundStyle(action == .dismiss ? RegularStaffTheme.Item.failure : RegularStaffTheme.strong)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                        .padding(.horizontal, 16)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("undelivered.\(action)")
            }
        }
    }
}

/// A bubble or a picture that did not go, or that may have arrived: a tap opens its menu, and its
/// sign stands to its left.
struct UndeliveredMark: ViewModifier {
    let undelivered: Undelivered?
    let message: String
    /// Only the last part of a message has the sign.
    var signed = true
    @Binding var open: Bool
    let run: (Undelivered.Action) -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        content
            .accessibilityHidden(undelivered != nil)
            .overlay {
                if let undelivered {
                    Color.clear.contentShape(Rectangle())
                        .onTapGesture { Haptics.play(.tap); open = true }
                        .accessibilityElement()
                        .accessibilityLabel("\(undelivered.title). \(message)")
                        .accessibilityAddTraits(.isButton)
                        .accessibilityActions {
                            ForEach(undelivered.actions, id: \.self) { action in Button(action.title) { run(action) } }
                        }
                }
            }
            .overlay(alignment: .bottomLeading) {
                Group {
                    if signed, let undelivered {
                        UndeliveredSign(undelivered: undelivered, message: message, open: $open, run: run)
                            .transition(reduceMotion ? .identity : .opacity.combined(with: .scale(scale: 0.6)))
                    }
                }
                .padding(.trailing, UndeliveredSign.gap)
                // With no width, the sign and its gap stand outside the left edge of the message.
                .frame(width: 0, alignment: .trailing)
            }
            .animation(reduceMotion ? nil : RegularStaffTiming.move.animation, value: undelivered)
    }
}

/// The message that possibly arrived, above the empty box of Review.
struct UnconfirmedBubble: View {
    let message: UnconfirmedMessage
    let run: (Undelivered.Action) -> Void
    @State private var open = false

    var body: some View {
        FocusBubble(own: true) {
            Text(InlineMarkdown.label(message.text)).lineLimit(2)
                .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.readingSize)
                .foregroundStyle(RegularStaffTheme.Focus.bubbleOwnInk)
        }
        .modifier(UndeliveredMark(undelivered: message.undelivered, message: message.text, open: $open) { action in
            if action == .copyMessage { UIPasteboard.general.string = message.text; Haptics.play(.success) } else { run(action) }
        })
        .frame(maxWidth: .infinity, alignment: .trailing)
    }
}
