import SwiftUI
import UIKit

extension View {
    func conversationNote() -> some View {
        padding(.leading, 24).padding(.bottom, 8)
    }
}

struct ConversationItemRow<Details: View>: View {
    let line: ConversationItemLine
    var focusBubble = false
    var turning = true
    var nested = false
    var opens = true
    @Binding var open: Bool
    var copyText: (() -> String)? = nil
    var link: AppRoute? = nil
    var note: String? = nil
    @ViewBuilder var details: () -> Details
    @State private var drawn = false
    @State private var copied = false
    @State private var bubbleWidth: CGFloat?
    @ScaledMetric(relativeTo: .footnote) private var rowHeight = PanelsTheme.Item.rowHeight
    @ScaledMetric(relativeTo: .footnote) private var nestedHeight = PanelsTheme.Item.nestedRowHeight
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.openRoute) private var openRoute
    @Environment(\.screenTextEntry) private var textEntry

    private var isOpen: Bool { opens && open }

    var body: some View {
        let compact = focusBubble && !isOpen
        let radius = nested ? PanelsTheme.Item.innerRadius : PanelsTheme.Item.radius
        let fill = nested ? PanelsTheme.Item.control : PanelsTheme.Item.well
        VStack(alignment: .leading, spacing: 0) {
            row
            if let note, !note.isEmpty { Text(note).font(ConversationTypography.body).conversationNote() }
            if opens && (drawn || open) {
                details()
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .fixedSize(horizontal: false, vertical: true)
                    .frame(height: isOpen ? nil : 0, alignment: .top)
                    .clipped()
                    .opacity(isOpen ? 1 : 0)
                    .accessibilityHidden(!isOpen)
            }
        }
        .padding(.horizontal, nested ? 0 : 8)
        .background(alignment: .leading) {
            RoundedRectangle(cornerRadius: compact ? PanelsTheme.Focus.radius : radius,
                             style: compact ? .circular : .continuous)
                .fill(focusBubble ? PanelsTheme.Focus.bubble : isOpen ? fill : .clear)
                // Shrink only the surface. The output keeps its line breaks until it disappears.
                .frame(width: compact ? bubbleWidth : nil)
                .overlay {
                    if focusBubble {
                        RoundedRectangle(cornerRadius: compact ? PanelsTheme.Focus.radius : radius,
                                         style: compact ? .circular : .continuous).strokeBorder(PanelsTheme.cardEdge)
                            .frame(width: compact ? bubbleWidth : nil)
                    }
                }
                .padding(.horizontal, compact ? 8 : 0)
        }
        .overlay(alignment: .topTrailing) {
            if !opens || isOpen, let copyText { copyButton(copyText) }
        }
        .padding(.horizontal, nested ? 0 : -8)
        .padding(.bottom, isOpen && !nested ? 4 : 0)
        .transaction(value: isOpen) { transaction in
            transaction.animation = reduceMotion ? nil : PanelsTiming.move.animation
            if !isOpen, drawn {
                transaction.addAnimationCompletion(criteria: .removed) {
                    if !open { drawn = false }
                }
            }
        }
        .onChange(of: open) { _, value in if value { drawn = true } }
    }

    @ViewBuilder private var row: some View {
        if let link {
            // A link leaving the thread must not stop following, or Back returns short of the
            // newest line.
            Button {
                if let textEntry { textEntry.endEditingBeforeNavigation { openRoute(link) } } else { openRoute(link) }
            } label: { sentence }.buttonStyle(ConversationItemPressStyle(holds: false))
                .accessibilityElement(children: .ignore).accessibilityLabel(spoken).accessibilityAddTraits(.isLink)
        } else if opens {
            Button {
                drawn = true
                withAnimation(reduceMotion ? nil : PanelsTiming.move.animation) { open.toggle() }
            } label: { sentence }
            .buttonStyle(ConversationItemPressStyle())
            .accessibilityElement(children: .ignore).accessibilityLabel(spoken)
            .accessibilityValue(open ? "Expanded" : "Collapsed")
            .accessibilityHint(open ? "Closes the details" : "Opens the details")
        } else {
            sentence.accessibilityElement(children: .ignore).accessibilityLabel(spoken)
        }
    }

    private var spoken: String {
        [line.status == .running ? "Running" : nil, line.displayLabel, line.displayPreview, line.ended].compactMap { $0 }.joined(separator: ", ")
    }

    @ViewBuilder private var sentence: some View {
        if focusBubble {
            FocusItemBubble(line: line, turning: turning)
                .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { bubbleWidth = $0 }
        } else { standardSentence }
    }

    @ViewBuilder private var standardSentence: some View {
        if line.wraps, !dynamicTypeSize.isAccessibilitySize {
            ViewThatFits(in: .horizontal) { sentence(stacked: false); sentence(stacked: true) }
        } else { sentence(stacked: dynamicTypeSize.isAccessibilitySize) }
    }

    private func sentence(stacked: Bool) -> some View {
        HStack(alignment: stacked ? .top : .center, spacing: 8) {
            Group {
                switch line.status {
                case .done: ConversationItemIcon(mark: line.mark).foregroundStyle(PanelsTheme.Item.quiet)
                case .running: ConversationItemRing(turning: turning)
                case .waiting: ConversationItemRing(turning: turning, color: PanelsTheme.Item.accent)
                }
            }
            .padding(.top, !stacked ? 0 : dynamicTypeSize.isAccessibilitySize ? 12 : 5)
            let label = Text(line.displayLabel)
                .foregroundStyle(line.status == .waiting ? PanelsTheme.Item.accent : PanelsTheme.Item.label)
            let preview = line.displayPreview.flatMap { $0.isEmpty ? nil : $0 }.map {
                Text($0).modifier(PreviewFont(literal: line.previewLiteral)).foregroundStyle(PanelsTheme.Item.system)
            }
            let ended = line.ended.map {
                Text($0).panelsScaledFont(size: PanelsTheme.Item.captionSize, relativeTo: .footnote)
                    .monospacedDigit().foregroundStyle(PanelsTheme.Item.system)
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
                    .fixedSize(horizontal: line.preview != nil, vertical: false)
                if let preview { preview.lineLimit(1).truncationMode(.tail) }
                if let ended { ended.lineLimit(1).fixedSize() }
            }
            Spacer(minLength: 0)
        }
        .panelsScaledFont(size: PanelsTheme.Item.labelSize, relativeTo: .footnote)
        .padding(.trailing, (!opens || isOpen) && copyText != nil ? 32 : 0)
        .frame(minHeight: nested ? nestedHeight : rowHeight)
        .contentShape(Rectangle().inset(by: nested ? -8 : -6))
    }

    private func copyButton(_ text: @escaping () -> String) -> some View {
        Button {
            UIPasteboard.general.string = text()
            copied = true
            Task { try? await Task.sleep(for: .seconds(1.6)); copied = false }
        } label: {
            ConversationItemIcon(mark: .icon(copied ? .check : .copy)).foregroundStyle(PanelsTheme.Item.quiet)
                .frame(width: 32, height: 32).contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel(copied ? "Copied" : "Copy")
        .accessibilityIdentifier("conversation-item-copy")
    }

    private struct PreviewFont: ViewModifier {
        let literal: Bool
        @ScaledMetric(relativeTo: .footnote) private var monoSize = PanelsTheme.Item.captionSize
        func body(content: Content) -> some View {
            if literal { content.font(.system(size: monoSize, design: .monospaced)) } else { content }
        }
    }
}

extension ConversationItemRow where Details == EmptyView {
    init(line: ConversationItemLine, focusBubble: Bool = false, turning: Bool = true, nested: Bool = false, copyText: (() -> String)? = nil, link: AppRoute? = nil) {
        self.init(line: line, focusBubble: focusBubble, turning: turning, nested: nested, opens: false, open: .constant(false), copyText: copyText, link: link) { EmptyView() }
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
                .background(configuration.isPressed ? PanelsTheme.Item.control : .clear,
                            in: RoundedRectangle(cornerRadius: PanelsTheme.Item.innerRadius).inset(by: -4))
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
            .panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
            .foregroundStyle(PanelsTheme.Item.quiet)
            .padding(.leading, 24).padding(.trailing, 16).padding(.top, 6).padding(.bottom, 9)
    }
}
extension ConversationItemWords where Content == PanelsSelectableTextWrapper {
    init(_ text: String) { self.init { PanelsSelectableTextWrapper(text: text) } }
}
struct PanelsSelectableTextWrapper: View {
    let text: String
    @ScaledMetric(relativeTo: .footnote) private var size = PanelsTheme.Item.metaSize
    var body: some View {
        PanelsSelectableText(text, font: .systemFont(ofSize: size), color: UIColor(PanelsTheme.Item.quiet))
    }
}

struct ConversationItemOutput: View {
    let text: String
    @ScaledMetric(relativeTo: .footnote) private var size = PanelsTheme.Item.outputSize
    var body: some View {
        ScrollView(.vertical) {
            PanelsSelectableText(text, font: .monospacedSystemFont(ofSize: size, weight: .regular), color: UIColor(PanelsTheme.Item.quiet))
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
                    case .dot: Circle().fill(PanelsTheme.Item.system).frame(width: 6, height: 6)
                    case .failure: Circle().fill(PanelsTheme.Item.failure).frame(width: 6, height: 6)
                    case .waiting: Circle().fill(PanelsTheme.Item.accent).frame(width: 6, height: 6)
                    case .icon(let name): ConversationItemIcon(mark: .icon(name), size: name == .check ? 14 : 16)
                    }
                }
                .frame(width: PanelsTheme.Item.slot, height: PanelsTheme.Item.slot)
            }
            Text(InlineMarkdown.label(line.words)).foregroundStyle(accent ? PanelsTheme.Item.accent : PanelsTheme.Item.system)
                .monospacedDigit()
                .frame(maxWidth: .infinity, alignment: .leading)
            actions()
        }
        .panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
        .foregroundStyle(PanelsTheme.Item.system)
        .frame(minHeight: 20)
    }
}
extension ConversationStatusLineView where Actions == EmptyView {
    init(line: ConversationStatusLine, turning: Bool = true, accent: Bool = false) {
        self.init(line: line, turning: turning, accent: accent) { EmptyView() }
    }
}
