import SwiftUI
import UIKit

/// Inline notes use the same inset as decision notes.
extension View {
    func conversationNote() -> some View {
        padding(.leading, 24).padding(.bottom, 8)
    }
}

/// One conversation item: a row that reads as one sentence, icon · label · preview, and,
/// when it has more to say, the card it opens into (items/ConversationItem.svelte).
///
/// The label is narration ink and the preview system ink, both regular weight. While the
/// thing runs or waits, the ring takes the icon's slot. The line and its details share
/// one surface, which grows down from the line and shrinks back to it.
struct ConversationItemRow<Details: View>: View {
    let line: ConversationItemLine
    var focusBubble = false
    var turning = true
    /// A step inside a run's card: 28 tall, flush with the card.
    var nested = false
    /// Whether the row opens. A row with nothing to open is a still line.
    var opens = true
    @Binding var open: Bool
    var copyText: (() -> String)? = nil
    /// Where a row that goes somewhere goes (a Ticket the agent created).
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
            // A link leaves the thread. It must not stop following, or Back returns short of the newest line.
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

    private var standardSentence: some View {
        // At accessibility sizes the preview goes under the label, so neither is cut to a word.
        let stacked = dynamicTypeSize.isAccessibilitySize
        return HStack(alignment: stacked ? .top : .center, spacing: 8) {
            Group {
                switch line.status {
                case .done: ConversationItemIcon(mark: line.mark).foregroundStyle(PanelsTheme.Item.quiet)
                case .running: ConversationItemRing(turning: turning)
                case .waiting: ConversationItemRing(turning: turning, color: PanelsTheme.Item.accent)
                }
            }
            .padding(.top, stacked ? 12 : 0)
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
    /// A still row: nothing to open.
    init(line: ConversationItemLine, focusBubble: Bool = false, turning: Bool = true, nested: Bool = false, copyText: (() -> String)? = nil, link: AppRoute? = nil) {
        self.init(line: line, focusBubble: focusBubble, turning: turning, nested: nested, opens: false, open: .constant(false), copyText: copyText, link: link) { EmptyView() }
    }
}

/// A pressed row fills with the control colour and its label lightens, as the web's hover.
/// A row that opens in place holds the thread. A row that leaves the thread does not.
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

/// The full conversation's hold for a tap. A button in the thread calls it before it acts, so the
/// thread stops following its bottom edge and what the tap opens grows below the tapped row.
/// A link that leaves the thread does not call it.
@MainActor struct ConversationRowTap {
    let hold: () -> Void
}

extension EnvironmentValues {
    @Entry var conversationRowTap: ConversationRowTap? = nil
}

/// The look of a plain button, for every button in the thread without a style of its own.
struct ConversationThreadButtonStyle: PrimitiveButtonStyle {
    @Environment(\.conversationRowTap) private var rowTap
    func makeBody(configuration: Configuration) -> some View {
        Button { rowTap?.hold(); configuration.trigger() } label: { configuration.label }
            .buttonStyle(.borderless)
    }
}

/// The words inside an open card: 13 points in the card's quiet ink, with the same space
/// above as below.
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

/// A command's or a tool's output inside an open card: mono, capped in height, scrolling in place.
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

/// The thread's one system line: a mark in a 16-point slot, then the words, in system ink
/// at 13 points (SystemLine.svelte).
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
