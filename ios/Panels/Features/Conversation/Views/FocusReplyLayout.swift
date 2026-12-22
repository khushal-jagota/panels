import SwiftUI
import UIKit

extension EnvironmentValues {
    @Entry var focusDocuments: [String: PanelsMarkdownMemo.Styled] = [:]
}

/// Keep the current transcript's measurements across lazy row removal. Do not
/// replace the displayed rows with a half-measured version of the next frame.
struct FocusReplyLayouts {
    struct Request: Hashable {
        let sources: Set<String>
        let baseURL: URL
        let conversationID: String?
        let width: CGFloat
        let scale: CGFloat

        var textWidth: CGFloat {
            floor((width - 2 * PanelsTheme.Focus.threadInset) * PanelsTheme.Focus.width - 2 * PanelsTheme.Focus.bubbleInset)
        }
    }

    private var request: Request?
    /// What the current text was measured for.
    var measuredFor: Request? { request }
    private(set) var documents: [String: PanelsMarkdownMemo.Styled] = [:]
    var previous = ConversationThreadLayout(rows: [], lens: .focus)

    func display(_ current: ConversationThreadLayout, for next: Request) -> ConversationThreadLayout {
        if ready(for: next) { return current }
        guard request?.conversationID == next.conversationID, request?.baseURL == next.baseURL else {
            return ConversationThreadLayout(rows: [], lens: .focus)
        }
        return previous
    }

    func ready(for next: Request) -> Bool {
        next.sources.isEmpty || request == next
    }

    @MainActor func prepare(_ next: Request, layout: ConversationThreadLayout) async -> Self? {
        guard next.textWidth > 0 else { return nil }
        var kept = documents
        if let request, request.baseURL == next.baseURL, request.textWidth == next.textWidth,
           request.scale == next.scale {
            kept = kept.filter { next.sources.contains($0.key) }
        } else {
            kept = [:]
        }
        let missing = next.sources.subtracting(kept.keys)
        if !missing.isEmpty {
            _ = Self.textKitReady
            let prepared = await Self.measure(missing, for: next)
            guard !Task.isCancelled else { return nil }
            kept.merge(prepared) { _, new in new }
        }
        return Self(request: next, documents: kept, previous: layout)
    }

    /// The first layout manager in the process sets up a shared TextKit class, and that setup
    /// posts a defaults notification that SwiftUI handles under its update lock. Made on a
    /// background thread while SwiftUI lays out text on the main thread, it deadlocks. Make
    /// the first one here, on the main thread, before any background measurement.
    @MainActor private static let textKitReady: Void = { _ = NSLayoutManager() }()

    private nonisolated static func measure(_ sources: Set<String>, for request: Request) async -> [String: PanelsMarkdownMemo.Styled] {
        var result: [String: PanelsMarkdownMemo.Styled] = [:]
        for source in sources {
            if Task.isCancelled { break }
            var document = PanelsMarkdownMemo().document(source: source, baseURL: request.baseURL,
                                                        codeSize: PanelsMarkdownTextSize.conversation.code * request.scale, focus: .agent)
            document.measure(width: request.textWidth, scale: request.scale)
            result[source] = document
        }
        return result
    }
}

private extension PanelsMarkdownMemo.Styled {
    mutating func measure(width: CGFloat, scale: CGFloat) {
        var display: [ArtifactMarkdownBlock] = []
        var index = 0
        let size = PanelsMarkdownTextSize.conversation
        let font = UIFont.systemFont(ofSize: size.paragraph * scale)
        let lineSpacing = PanelsTheme.Focus.lineSpacing * scale
        let color = UIColor(FocusMarkdown.agent.ink)
        while index < blocks.count {
            let block = blocks[index]
            display.append(block)
            index += 1
            if block.kind == .code && block.chart == nil {
                let mono = UIFont.monospacedSystemFont(ofSize: size.code * scale, weight: .regular)
                measured[block.id] = PreparedSelectableText(line: AttributedString(block.text), font: mono, color: color)
                continue
            }
            if let rows = tables[block.id] {
                measuredTables[block.id] = rows.enumerated().map { row, cells in
                    let face = UIFont.systemFont(ofSize: PanelsTheme.Item.tableSize * scale, weight: row == 0 ? .semibold : .regular)
                    return cells.map { PreparedSelectableText(line: $0, font: face, color: color) }
                }
                continue
            }
            guard let first = inline[block.id] else { continue }
            var face = font
            if case .heading(let level) = block.kind {
                face = .systemFont(ofSize: size.heading * scale, weight: level == 2 || level == 3 ? .semibold : .bold)
            }
            let text = NSMutableAttributedString(attributedString: PanelsSelectableText.nativeText(
                first, font: face, color: color, lineSpacing: lineSpacing))
            // Bound the amount of text a new native view must draw. Keep
            // headings separate for the VoiceOver rotor and preserve list marks.
            while block.kind == .paragraph || block.kind == .list,
                  text.length < PanelsTheme.Focus.proseLength, index < blocks.count {
                let next = blocks[index]
                guard next.kind == .paragraph || next.kind == .list, let part = inline[next.id] else { break }
                let paragraph = NSMutableParagraphStyle()
                paragraph.lineSpacing = lineSpacing
                paragraph.paragraphSpacing = PanelsTheme.Focus.paragraphGap
                text.append(NSAttributedString(string: "\n", attributes: [.font: font]))
                text.addAttribute(.paragraphStyle, value: paragraph, range: (text.string as NSString).paragraphRange(
                    for: NSRange(location: text.length - 1, length: 1)))
                text.append(PanelsSelectableText.nativeText(part, font: font, color: color, lineSpacing: lineSpacing))
                index += 1
            }
            let inset = block.kind == .quote ? 2 + PanelsTheme.Space.md : 0
            measured[block.id] = PreparedSelectableText(text, width: max(1, width - inset))
        }
        blocks = display
    }
}

/// Keep the measured space even when the native view is out of range. The screen comes from
/// the thread list that hosts the row, or else from the enclosing SwiftUI scroll view.
struct FocusSlice<Content: View>: View {
    var selected = false
    var margin: CGFloat = 1
    @ViewBuilder let content: Content
    @Environment(\.conversationRowViewport) private var row

    var body: some View {
        GeometryReader { proxy in
            let viewport = row.map { row in
                row.visible?.offsetBy(dx: 0, dy: -proxy.frame(in: .named(ConversationRowViewport.space)).minY)
            } ?? proxy.bounds(of: .scrollView(axis: .vertical))
            let nearby = viewport.map { viewport in
                let buffer = viewport.height * margin
                return viewport.maxY + buffer >= 0 && viewport.minY - buffer <= proxy.size.height
            }
            if selected || nearby != false { content }
        }
    }
}

struct FocusTextSlice: View {
    let layout: PreparedSelectableText
    @State private var selected = false

    var body: some View {
        // Bring the native text in half a screen before the adjacent picture
        // so text layout and preview work do not land in the same update.
        FocusSlice(selected: selected, margin: 1.5) {
            PanelsSelectableText(prepared: layout) { selected = $0 }
                .environment(\.markdownLinkInk, FocusMarkdown.agent.ink)
        }
        .frame(width: layout.size.width, height: layout.size.height)
    }
}
