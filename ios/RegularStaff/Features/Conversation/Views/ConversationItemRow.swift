import SwiftUI
import UIKit

struct ConversationItemRow<Details: View>: View {
    let line: ConversationItemLine
    var turning = true
    var nested = false
    @Binding var open: Bool
    var copyText: (() -> String)? = nil
    @ViewBuilder var details: () -> Details
    @State private var drawn = false
    @State private var copied = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        let radius = nested ? RegularStaffTheme.Item.innerRadius : RegularStaffTheme.Item.radius
        let fill = nested ? RegularStaffTheme.Item.control : RegularStaffTheme.Item.well
        VStack(alignment: .leading, spacing: 0) {
            row
            if drawn || open {
                details()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(height: open ? nil : 0, alignment: .top)
                    .clipped()
                    .opacity(open ? 1 : 0)
                    .accessibilityHidden(!open)
            }
        }
        .padding(.horizontal, nested ? 0 : 8)
        .background(open ? fill : .clear, in: RoundedRectangle(cornerRadius: radius))
        .overlay(alignment: .topTrailing) {
            if open, let copyText { copyButton(copyText) }
        }
        .padding(.horizontal, nested ? 0 : -8)
        .padding(.bottom, open && !nested ? 4 : 0)
        .transaction(value: open) { transaction in
            transaction.animation = reduceMotion ? nil : RegularStaffTiming.move.animation
            if !open, drawn {
                transaction.addAnimationCompletion(criteria: .removed) {
                    if !open { drawn = false }
                }
            }
        }
        .onChange(of: line.status) { previous, status in
            if previous == .waiting && status != .waiting { open = false }
        }
        .onChange(of: open) { _, value in if value { drawn = true } }
    }

    private var row: some View {
        Button {
            drawn = true
            withAnimation(reduceMotion ? nil : RegularStaffTiming.move.animation) { open.toggle() }
        } label: {
            ConversationItemSentence(line: line, turning: turning, nested: nested)
                .padding(.trailing, open && copyText != nil ? 32 : 0)
        }
        .buttonStyle(ConversationItemPressStyle())
        .accessibilityValue(open ? "Expanded" : "Collapsed")
        .accessibilityHint(open ? "Closes the details" : "Opens the details")
    }

    private func copyButton(_ text: @escaping () -> String) -> some View {
        Button {
            UIPasteboard.general.string = text()
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.6)); copied = false }
        } label: {
            ConversationItemIcon(mark: .icon(copied ? .check : .copy)).foregroundStyle(RegularStaffTheme.Item.quiet)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : "Copy")
        .accessibilityIdentifier("conversation-item-copy")
    }
}

extension ConversationItemRow where Details == ConversationItemWords<RegularStaffSelectableTextWrapper> {
    init(line: ConversationItemLine, open: Binding<Bool>) {
        self.init(line: line, open: open) { ConversationItemWords(line.words) }
    }
}

private struct ConversationItemSentence: View {
    let line: ConversationItemLine
    var turning = true
    var nested = false
    @ScaledMetric(relativeTo: .footnote) private var rowHeight = RegularStaffTheme.Item.rowHeight
    @ScaledMetric(relativeTo: .footnote) private var nestedHeight = RegularStaffTheme.Item.nestedRowHeight
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    private var spoken: String {
        [line.status == .running ? "Running" : nil, line.displayLabel, line.displayPreview, line.ended].compactMap { $0 }.joined(separator: ", ")
    }

    var body: some View {
        let stacked = dynamicTypeSize.isAccessibilitySize
        HStack(alignment: stacked ? .top : .center, spacing: 8) {
            Group {
                switch line.status {
                case .done: ConversationItemIcon(mark: line.mark).foregroundStyle(line.failed ? RegularStaffTheme.Item.failure : RegularStaffTheme.Item.quiet)
                case .running: ConversationItemRing(turning: turning, color: line.failed ? RegularStaffTheme.Item.failure : RegularStaffTheme.Item.ringHead)
                case .waiting: ConversationItemRing(turning: turning, color: RegularStaffTheme.Item.accent)
                }
            }
            .padding(.top, !stacked ? 0 : dynamicTypeSize.isAccessibilitySize ? 12 : 5)
            let label = Text(line.displayLabel)
                .foregroundStyle(line.failed && line.ended == nil ? RegularStaffTheme.Item.failure : line.status == .waiting ? RegularStaffTheme.Item.accent : RegularStaffTheme.Item.label)
            let preview = line.displayPreview.flatMap { $0.isEmpty ? nil : $0 }.map {
                Text($0).modifier(PreviewFont(literal: line.previewLiteral)).foregroundStyle(RegularStaffTheme.Item.system)
            }
            let ended = line.ended.map {
                Text($0).regularStaffScaledFont(size: RegularStaffTheme.Item.captionSize, relativeTo: .footnote)
                    .monospacedDigit().foregroundStyle(line.failed ? RegularStaffTheme.Item.failure : RegularStaffTheme.Item.system)
            }
            if stacked {
                VStack(alignment: .leading, spacing: 2) {
                    label
                    if let preview { preview.lineLimit(3) }
                    if let ended { ended }
                }
                .padding(.vertical, 4)
            } else {
                label
                    .lineLimit(1)
                    .layoutPriority(line.preview == nil ? 0 : 1)
                if let preview { preview.lineLimit(1).truncationMode(.tail) }
                if let ended { ended.lineLimit(1).layoutPriority(2) }
            }
            Spacer(minLength: 0)
        }
        .regularStaffScaledFont(size: RegularStaffTheme.Item.labelSize, relativeTo: .footnote)
        .frame(minHeight: nested ? nestedHeight : rowHeight)
        .contentShape(Rectangle().inset(by: nested ? -8 : -6))
        .accessibilityElement(children: .ignore).accessibilityLabel(spoken)
    }

    private struct PreviewFont: ViewModifier {
        let literal: Bool
        @ScaledMetric(relativeTo: .footnote) private var monoSize = RegularStaffTheme.Item.captionSize
        func body(content: Content) -> some View {
            if literal { content.font(.system(size: monoSize, design: .monospaced)) } else { content }
        }
    }
}

struct ConversationItemLink: View {
    let line: ConversationItemLine
    let route: AppRoute?
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry

    var body: some View {
        if let route {
            Button {
                if let textEntry { textEntry.endEditingBeforeNavigation { openRoute(route) } }
                else { openRoute(route) }
            } label: {
                ConversationItemSentence(line: line)
            }
            .buttonStyle(ConversationItemPressStyle(holds: false))
            .accessibilityAddTraits(.isLink)
        } else {
            ConversationItemSentence(line: line)
        }
    }
}

struct ConversationItemPressStyle: PrimitiveButtonStyle {
    var holds = true
    @Environment(\.conversationRowTap) private var rowTap
    func makeBody(configuration: Configuration) -> some View {
        Button { if holds { rowTap?.hold() }; configuration.trigger() } label: { configuration.label }
            .buttonStyle(Highlight())
    }
    private struct Highlight: ButtonStyle {
        func makeBody(configuration: Configuration) -> some View {
            configuration.label
                .background(configuration.isPressed ? RegularStaffTheme.Item.control : .clear,
                            in: RoundedRectangle(cornerRadius: RegularStaffTheme.Item.innerRadius).inset(by: -4))
        }
    }
}

@MainActor struct ConversationRowTap {
    let hold: () -> Void
}

extension EnvironmentValues {
    @Entry var conversationRowTap: ConversationRowTap? = nil
}

struct ConversationThreadButtonStyle: PrimitiveButtonStyle {
    @Environment(\.conversationRowTap) private var rowTap
    func makeBody(configuration: Configuration) -> some View {
        Button { rowTap?.hold(); configuration.trigger() } label: { configuration.label }
            .buttonStyle(.borderless)
    }
}

struct ConversationItemWords<Content: View>: View {
    @ViewBuilder var content: () -> Content
    var body: some View {
        content()
            .regularStaffScaledFont(size: RegularStaffTheme.Item.metaSize, relativeTo: .footnote)
            .foregroundStyle(RegularStaffTheme.Item.quiet)
            .padding(.leading, 24).padding(.trailing, 16).padding(.top, 6).padding(.bottom, 9)
    }
}
extension ConversationItemWords where Content == RegularStaffSelectableTextWrapper {
    init(_ text: String) { self.init { RegularStaffSelectableTextWrapper(text: text) } }
}
struct RegularStaffSelectableTextWrapper: View {
    let text: String
    var monospaced = false
    @ScaledMetric(relativeTo: .footnote) private var size = RegularStaffTheme.Item.metaSize
    var body: some View {
        RegularStaffSelectableText(text, font: monospaced ? .monospacedSystemFont(ofSize: size, weight: .regular) : .systemFont(ofSize: size), color: UIColor(RegularStaffTheme.Item.quiet))
    }
}

struct ConversationItemOutput: View {
    let text: String
    @ScaledMetric(relativeTo: .footnote) private var size = RegularStaffTheme.Item.outputSize
    var body: some View {
        ScrollView(.vertical) {
            RegularStaffSelectableText(text, font: .monospacedSystemFont(ofSize: size, weight: .regular), color: UIColor(RegularStaffTheme.Item.quiet))
                .frame(maxWidth: .infinity, alignment: .leading)
        }
        .scrollBounceBehavior(.basedOnSize)
        .frame(maxHeight: 216)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.leading, 24).padding(.trailing, 16).padding(.vertical, 8)
    }
}

struct ConversationStatusLineView<Actions: View>: View {
    let line: ConversationStatusLine
    var turning = true
    var accent = false
    @ViewBuilder var actions: () -> Actions
    var body: some View {
        HStack(spacing: 8) {
            if let mark = line.mark {
                Group {
                    switch mark {
                    case .ring: ConversationItemRing(turning: turning)
                    case .dot: Circle().fill(RegularStaffTheme.Item.system).frame(width: 6, height: 6)
                    case .failure: Circle().fill(RegularStaffTheme.Item.failure).frame(width: 6, height: 6)
                    case .waiting: Circle().fill(RegularStaffTheme.Item.accent).frame(width: 6, height: 6)
                    case .icon(let name): ConversationItemIcon(mark: .icon(name), size: name == .check ? 14 : 16)
                    }
                }
                .frame(width: RegularStaffTheme.Item.slot, height: RegularStaffTheme.Item.slot)
            }
            Text(InlineMarkdown.label(line.words)).foregroundStyle(accent ? RegularStaffTheme.Item.accent : RegularStaffTheme.Item.system)
                .monospacedDigit()
                .frame(maxWidth: .infinity, alignment: .leading)
            actions()
        }
        .regularStaffScaledFont(size: RegularStaffTheme.Item.metaSize, relativeTo: .footnote)
        .foregroundStyle(RegularStaffTheme.Item.system)
        .frame(minHeight: 20)
    }
}
extension ConversationStatusLineView where Actions == EmptyView {
    init(line: ConversationStatusLine, turning: Bool = true, accent: Bool = false) {
        self.init(line: line, turning: turning, accent: accent) { EmptyView() }
    }
}
