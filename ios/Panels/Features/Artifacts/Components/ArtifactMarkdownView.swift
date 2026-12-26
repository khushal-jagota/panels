import AVFoundation
import Charts
import SwiftUI
import UIKit

/// Short prose inherits its surrounding font, spacing and line limits.
struct InlineProse: View {
    @Environment(AppStore.self) private var store
    let source: String

    init(_ source: String) { self.source = source }

    var body: some View {
        Text(TextLink.styled(InlineMarkdown.render(source, baseURL: store.baseURL))).tint(TextLink.ink)
    }
}

struct ArtifactMarkdownView: View {
    let source: String
    let baseURL: URL
    var body: some View {
        ScrollView {
            PanelsMarkdown(source: source, baseURL: baseURL, textSize: .reading, lazy: true)
                .frame(maxWidth: 720, alignment: .leading)
                .padding(PanelsTheme.Space.xl).frame(maxWidth: .infinity)
        }
    }
}

/// The app's one Markdown display: artifacts, proposals, messages, Ticket fields, page prose and
/// conversation rows. Code and tables scroll sideways without widening the page; text hugs its
/// own width, so a short message keeps a short bubble.
/// The size a caller reads Markdown at. Long documents read at the body size. Messages,
/// proposals and Ticket fields read at 15 points with 13-point code.
/// Manager and Chief page text reads at 15 points in the recap's tone, so it sits under the
/// page's head as it does on the web, and its headings take the same tone.
/// Every size sets its headings one point over its paragraphs. Page text and long documents set
/// their code 1.5 points under them.
enum PanelsMarkdownTextSize {
    case compact, reading, conversation, page
    /// The paragraph size before Dynamic Type: `.reading` is the system body size.
    var paragraph: CGFloat { switch self { case .reading: 17; case .compact, .conversation, .page: PanelsTheme.TypeScale.readingSize } }
    var heading: CGFloat { paragraph + 1 }
    var code: CGFloat { switch self { case .compact, .conversation: PanelsTheme.Item.codeSize; case .reading, .page: paragraph - 1.5 } }
    var paragraphColor: Color { self == .page ? PanelsTheme.muted : PanelsTheme.Web.text }
    var headingColor: Color { self == .page ? PanelsTheme.muted : PanelsTheme.Web.strong }
}

enum FocusMarkdown {
    case own, agent
    var ink: Color {
        switch self {
        case .own: PanelsTheme.Focus.bubbleOwnInk
        case .agent: PanelsTheme.strong
        }
    }
    var well: Color { self == .own ? PanelsTheme.Focus.ownCodeSurface : PanelsTheme.Focus.codeSurface }
}

struct PanelsMarkdown: View {
    let source: String
    let baseURL: URL
    var textSize = PanelsMarkdownTextSize.compact
    var focus: FocusMarkdown? = nil
    /// A proposal leads with its first paragraph.
    var emphasizesFirstParagraph = false
    var chatMedia = false
    /// Only the artifact page uses a lazy stack. Focus reserves measured space
    /// for each slice so the reply height stays stable for Latest and the read point.
    var lazy = false
    var linkedMedia: [String: ConversationItem.LinkedMedia?]? = nil
    /// A proposal shows its pictures, films and pages in their places. Other text shows its pictures
    /// and films at its end, and no pages.
    var inPlace = false
    /// Set for a message of an agent. Its pages run in their places.
    var livePages: LiveMessagePages? = nil
    @Environment(\.openURL) private var openURL
    @Environment(AppStore.self) private var store
    @State private var selectedFile: ConversationFileLink?
    @State private var detected: [String: ConversationItem.LinkedMedia?] = [:]

    private func media(for file: ConversationFileLink) -> ConversationItem.LinkedMedia? {
        // An explicit null means a plain link. Only a missing key needs HEAD.
        if let value = linkedMedia?[file.id] { return value }
        return detected[file.id] ?? nil
    }
    @Environment(\.focusDocuments) private var focusDocuments
    @State private var memo = PanelsMarkdownMemo()
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1
    private var size: CGFloat { textSize.paragraph }
    private var codeSize: CGFloat { textSize.code * scale }
    @ScaledMetric(relativeTo: .body) private var bodyLineSpacing: CGFloat = 5
    @ScaledMetric(relativeTo: .body) private var firstParagraphLineSpacing: CGFloat = 4

    var body: some View {
        let prepared = focus == .agent ? focusDocuments[source] : nil
        let document = prepared ?? memo.document(source: source, baseURL: baseURL, codeSize: codeSize, focus: focus, inPlace: inPlace, livePages: livePages != nil)
        Group {
            if lazy {
                LazyVStack(alignment: .leading, spacing: PanelsTheme.Space.md) { content(document) }
            } else {
                VStack(alignment: .leading, spacing: focus == nil ? PanelsTheme.Space.md : PanelsTheme.Focus.paragraphGap) { content(document) }
            }
        }
        .environment(\.openURL, OpenURLAction { url in
            if let link = ConversationFileLink(url, baseURL: baseURL, label: ""),
               let file = document.files.first(where: { $0.id == link.id }) ?? document.pageFile(link.id) {
                selectedFile = file
            } else { openURL(url) }
            return .handled
        })
        .background {
            ForEach(document.files) { file in
                if linkedMedia?[file.id] == nil {
                    Color.clear.task(id: baseURL) {
                        let value = try? await file.metadata(store.client)
                        if !Task.isCancelled { detected.updateValue(value, forKey: file.id) }
                    }
                }
            }
        }
        .fullScreenCover(item: $selectedFile) { file in
            let kind = media(for: file)?.kind
            ConversationMediaViewer(name: file.label, opening: .chat(file.label, image: kind == "image", video: kind == "video"),
                                    page: FileOpening.sealedPage(try? store.client.conversationFileURL(file.conversation, storedFileID: file.file), name: file.label)) { arriving in
                try await store.client.downloadConversationFile(file.conversation, storedFileID: file.file, fileName: file.label, media: kind == "image" || kind == "video", arriving: arriving)
            }
        }
    }

    @ViewBuilder private func content(_ document: PanelsMarkdownMemo.Styled) -> some View {
        ForEach(document.blocks) { block in
            if let shown = block.shown { media(shown) }
            else if let layout = document.measured[block.id] {
                switch block.kind {
                case .code:
                    ScrollView(.horizontal) {
                        FocusTextSlice(layout: layout).padding(.vertical, 10).padding(.leading, 12).padding(.trailing, 40)
                    }
                    .background(FocusMarkdown.agent.well, in: RoundedRectangle(cornerRadius: 10))
                    .overlay(alignment: .topTrailing) { ConversationCopyButton(text: block.text).padding(4) }
                case .quote:
                    HStack(alignment: .top, spacing: PanelsTheme.Space.md) {
                        Rectangle().fill(PanelsTheme.Web.tertiary).frame(width: 2, height: layout.size.height)
                        FocusTextSlice(layout: layout)
                    }
                case .heading:
                    FocusTextSlice(layout: layout).accessibilityAddTraits(.isHeader)
                        .padding(.top, block.id == 0 ? 0 : PanelsTheme.Space.sm)
                default: FocusTextSlice(layout: layout)
                }
            } else {
                normalBlock(block, document).holdsPagePlace()
            }
            if let under = document.under[block.id] { ForEach(Array(under.enumerated()), id: \.offset) { media($0.element) } }
        }
        if !inPlace {
            ForEach(document.files) { media(.file($0)) }
            ForEach(document.media) { media(.media($0)) }
        }
    }

    @ViewBuilder private func media(_ shown: ShownMedia) -> some View {
        switch shown {
        case .page(let address, let name):
            LiveHTMLPart(address: address, label: name.isEmpty ? nil : name, title: name.isEmpty ? "HTML" : name, inText: true,
                         home: baseURL, files: store.client.cardFiles).id(address)
        case .messagePage(let link):
            if let livePages, livePages.holds(link) {
                ChatPageView(page: livePages.pages.page(link, home: baseURL, in: .bundled), owner: livePages.owner).id(link.address)
            } else {
                Text(TextLink.styled(InlineMarkdown.render("[\(link.file.label)](\(link.address))", baseURL: baseURL))).tint(TextLink.ink)
            }
        case .file(let file):
            let media = media(for: file)
            let pending = linkedMedia?[file.id] == nil && detected[file.id] == nil
            if pending || file.piece(media) != nil {
                ConversationMediaTile(.link(file, media), nearbyOnly: focus == .agent).id(baseURL)
            }
        case .media(let target):
            if chatMedia {
                ConversationMediaTile(.folder(target), nearbyOnly: focus == .agent).id(baseURL)
            } else {
                ArtifactInlineMediaPreview(target: target, takesShape: inPlace).id(baseURL)
            }
        }
    }

    @ViewBuilder private func normalBlock(_ block: ArtifactMarkdownBlock, _ document: PanelsMarkdownMemo.Styled) -> some View {
        switch block.kind {
        case .rule: Divider().overlay(PanelsTheme.Web.border)
        case .code:
            if let chart = block.chart { ArtifactChartView(chart: chart) }
            else if let focus {
                ScrollView(.horizontal) {
                    PanelsSelectableText(block.text, font: .monospacedSystemFont(ofSize: codeSize, weight: .regular), color: UIColor(focus.ink))
                        .fixedSize(horizontal: true, vertical: false)
                        .padding(.vertical, 10).padding(.leading, 12).padding(.trailing, 40)
                }
                .background(focus.well, in: RoundedRectangle(cornerRadius: 10))
                .overlay(alignment: .topTrailing) { ConversationCopyButton(text: block.text).padding(4) }
            } else if textSize == .conversation && chatMedia {
                // A code block in the conversation: the well, radius 12, mono,
                // and an icon-only copy button at its top right.
                ScrollView(.horizontal) {
                    PanelsSelectableText(block.text, font: .monospacedSystemFont(ofSize: codeSize, weight: .regular), color: UIColor(PanelsTheme.Web.text))
                        .padding(.vertical, PanelsTheme.Space.md).padding(.leading, PanelsTheme.Space.lg).padding(.trailing, 40)
                        .fixedSize(horizontal: true, vertical: false)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(PanelsTheme.Item.well, in: RoundedRectangle(cornerRadius: PanelsTheme.Item.radius))
                .overlay(alignment: .topTrailing) { ConversationCopyButton(text: block.text).padding(4) }
            } else {
                ScrollView(.horizontal) {
                    PanelsSelectableText(block.text, font: .monospacedSystemFont(ofSize: codeSize, weight: .regular), color: UIColor(PanelsTheme.Web.text)).padding(PanelsTheme.Space.md).fixedSize(horizontal: true, vertical: false)
                }.modifier(ReviewStrip()).background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: PanelsTheme.Radius.md))
            }
        case .heading(let level):
            text(document.inline[block.id], pointSize: textSize.heading * scale,
                 weight: level == 2 || level == 3 ? .semibold : .bold, color: textSize.headingColor).accessibilityAddTraits(.isHeader)
                .padding(.top, block.id == 0 ? 0 : PanelsTheme.Space.sm)
        case .quote:
            HStack(alignment: .top, spacing: PanelsTheme.Space.md) {
                Rectangle().fill(PanelsTheme.Web.tertiary).frame(width: 2)
                text(document.inline[block.id], pointSize: size * scale, color: PanelsTheme.Web.secondary, lineSpacing: bodyLineSpacing)
            }.fixedSize(horizontal: false, vertical: true)
        case .paragraph, .list:
            if let rows = document.tables[block.id] {
                PanelsMarkdownTable(rows: rows, pointSize: (focus == nil ? size : PanelsTheme.Item.tableSize) * scale,
                                    focus: focus, measured: document.measuredTables[block.id])
            } else {
                let lead = emphasizesFirstParagraph && block.id == 0 && block.kind == .paragraph
                text(document.inline[block.id], pointSize: (lead ? size + 1 : size) * scale, weight: lead ? .medium : .regular,
                     color: lead ? PanelsTheme.Web.strong : textSize.paragraphColor, lineSpacing: lead ? firstParagraphLineSpacing : bodyLineSpacing)
            }
        }
    }

    private func text(_ value: AttributedString?, pointSize: CGFloat, weight: UIFont.Weight = .regular, color: Color, lineSpacing: CGFloat = 0) -> some View {
        PanelsSelectableText(value ?? AttributedString(), font: .systemFont(ofSize: pointSize, weight: weight), color: UIColor(focus?.ink ?? color), lineSpacing: focus == nil ? lineSpacing : PanelsTheme.Focus.lineSpacing * scale)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// A Markdown table, laid out the way the web lays one out. No word breaks between its letters:
/// a column is at least as wide as its longest word, and long text wraps between words. A table
/// too wide for its space scrolls sideways in its own box, not the page.
private struct PanelsMarkdownTable: View {
    let rows: [[AttributedString]]
    let pointSize: CGFloat
    let focus: FocusMarkdown?
    let measured: [[PreparedSelectableText]]?
    @State private var available: CGFloat = 0
    private var padding: CGFloat { PanelsTheme.Space.sm }

    var body: some View {
        let columnCount = rows.map(\.count).max() ?? 0
        let widths: [CGFloat] = if let measured {
            (0..<columnCount).map { column in
                (measured.compactMap { $0.indices.contains(column) ? $0[column].size.width : nil }.max() ?? 0) + 14
            }
        } else {
            columnWidths(count: columnCount)
        }
        ScrollView(.horizontal) {
            MarkdownTableLayout(widths: widths) {
                ForEach(Array(rows.enumerated()), id: \.offset) { index, cells in
                    ForEach(0..<columnCount, id: \.self) { column in
                        Group {
                            if let measured {
                                if column < cells.count { FocusTextSlice(layout: measured[index][column]) }
                                else { Color.clear.frame(height: 0) }
                            } else {
                                PanelsSelectableText(column < cells.count ? cells[column] : AttributedString(),
                                                     font: font(row: index), color: UIColor(focus?.ink ?? PanelsTheme.Web.text))
                            }
                        }
                            .padding(.vertical, focus == nil ? padding : 5)
                            .padding(.leading, focus == nil ? padding : 0)
                            .padding(.trailing, focus == nil ? padding : 14)
                            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                            .background(index == 0 && focus == nil ? PanelsTheme.Web.surface : Color.clear)
                            .overlay(alignment: .bottom) {
                                if focus == nil { Rectangle().stroke(PanelsTheme.Web.border, lineWidth: 1) }
                                else if index < rows.count - 1 { Divider() }
                            }
                    }
                }
            }
        }
        .modifier(ReviewStrip())
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { available = $0 }
    }

    private func columnWidths(count: Int) -> [CGFloat] {
        let grid = rows.enumerated().map { index, cells in
            (0..<count).map { column in
                PanelsSelectableText.nativeText(column < cells.count ? cells[column] : AttributedString(),
                                                font: font(row: index), color: UIColor(focus?.ink ?? PanelsTheme.Web.text))
            }
        }
        let natural = (0..<count).map { column in grid.map { ceil($0[column].size().width) }.max() ?? 0 }
        if focus != nil { return natural.map { $0 + 14 } }
        let minimum = (0..<count).map { column in (grid.map { longestWord($0[column]) }.max() ?? 0) + 1 }
        return MarkdownTableColumns.widths(minimum: minimum.map { Double($0 + 2 * padding) },
                                           natural: natural.map { Double($0 + 2 * padding) },
                                           available: Double(available)).map { CGFloat($0) }
    }

    private func font(row: Int) -> UIFont { .systemFont(ofSize: pointSize, weight: row == 0 ? .semibold : .regular) }

    /// The widest run of text between two spaces, as drawn.
    private func longestWord(_ text: NSAttributedString) -> CGFloat {
        let string = text.string as NSString
        var widest: CGFloat = 0, start = 0
        for index in 0...string.length {
            let atSpace = index == string.length || CharacterSet.whitespacesAndNewlines.contains(UnicodeScalar(string.character(at: index)) ?? " ")
            guard atSpace else { continue }
            if index > start { widest = max(widest, ceil(text.attributedSubstring(from: NSRange(location: start, length: index - start)).size().width)) }
            start = index + 1
        }
        return widest
    }
}

/// Places a table's cells, row by row, at the given column widths. Each row is as tall as its
/// tallest cell at those widths.
struct MarkdownTableLayout: Layout {
    let widths: [CGFloat]

    private func rowHeights(_ subviews: Subviews) -> [CGFloat] {
        guard !widths.isEmpty else { return [] }
        return stride(from: 0, to: subviews.count, by: widths.count).map { first in
            widths.indices.reduce(0) { tallest, column in
                guard first + column < subviews.count else { return tallest }
                return max(tallest, subviews[first + column].sizeThatFits(ProposedViewSize(width: widths[column], height: nil)).height)
            }
        }
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        CGSize(width: widths.reduce(0, +), height: rowHeights(subviews).reduce(0, +))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for (row, height) in rowHeights(subviews).enumerated() {
            var x = bounds.minX
            for (column, width) in widths.enumerated() {
                let index = row * widths.count + column
                guard index < subviews.count else { break }
                subviews[index].place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(width: width, height: height))
                x += width
            }
            y += height
        }
    }
}

/// One parse per source, kept by the view: a redraw, such as another row's reply streaming in,
/// reads the stored blocks and styled text instead of parsing again.
final class PanelsMarkdownMemo {
    struct Styled {
        var blocks: [ArtifactMarkdownBlock]
        var measured: [Int: PreparedSelectableText] = [:]
        var measuredTables: [Int: [[PreparedSelectableText]]] = [:]
        let inline: [Int: AttributedString]
        let tables: [Int: [[AttributedString]]]
        let media: [ArtifactTarget]
        let files: [ConversationFileLink]
        var under: [Int: [ShownMedia]] = [:]
        func pageFile(_ id: String) -> ConversationFileLink? {
            blocks.lazy.compactMap { if case .messagePage(let page) = $0.shown, page.address == id { page.file } else { nil } }.first
        }
    }
    private struct Key: Equatable { let source: String; let baseURL: URL; let codeSize: CGFloat; let focus: FocusMarkdown?; let inPlace: Bool; let livePages: Bool }
    private var key: Key?
    private var styled: Styled?

    func document(source: String, baseURL: URL, codeSize: CGFloat, focus: FocusMarkdown?, inPlace: Bool = false, livePages: Bool = false) -> Styled {
        let next = Key(source: source, baseURL: baseURL, codeSize: codeSize, focus: focus, inPlace: inPlace, livePages: livePages)
        if next == key, let styled { return styled }
        let document = ArtifactMarkdownDocument(source: source, baseURL: baseURL, inPlace: inPlace, livePages: livePages)
        func style(_ text: AttributedString) -> AttributedString {
            var value = text
            for run in value.runs {
                if run.inlinePresentationIntent?.contains(.code) == true {
                    value[run.range].uiKit.font = .monospacedSystemFont(ofSize: codeSize, weight: .regular)
                    value[run.range].backgroundColor = focus?.well ?? PanelsTheme.Web.code
                }
            }
            return value
        }
        let result = Styled(blocks: document.blocks, inline: document.inline.mapValues(style),
                            tables: document.tables.mapValues { $0.map { $0.map(style) } }, media: document.media, files: document.files, under: document.under)
        key = next; styled = result
        return result
    }
}

/// A `panels-chart` snapshot as the web's chat chart draws it: the title, the plot and, with two
/// or more series, a plain legend in the plot colours. No headline, range switch or inspection.
private struct ArtifactChartView: View {
    let chart: ArtifactChart

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            Text(InlineMarkdown.label(chart.title)).textSelection(.enabled).panelsScaledFont(size: 15, weight: .semibold).foregroundStyle(PanelsTheme.Web.strong)
                .accessibilityAddTraits(.isHeader)
            plot.frame(height: PanelsTheme.PageKit.plotHeight)
            if chart.series.count > 1 { legend }
        }
        .padding(PanelsTheme.Space.lg)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(PanelsTheme.Web.code, in: RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius))
        .overlay(RoundedRectangle(cornerRadius: PanelsTheme.Web.cardRadius).stroke(PanelsTheme.Web.border, lineWidth: 1))
    }

    /// Bars and lines share the page chart series palette.
    private func color(_ index: Int) -> Color { PanelsTheme.PageKit.seriesColor(nil, index: index, composed: !chart.isLine) }

    private var plot: some View {
        Chart {
            if chart.isLine {
                ForEach(Array(chart.series.enumerated()), id: \.element.key) { index, series in
                    ForEach(linePoints(series)) { point in
                        if index == 0 {
                            AreaMark(x: .value("Label", point.label), y: .value("Value", point.value), series: .value("Line", point.line), stacking: .unstacked)
                                .foregroundStyle(LinearGradient(colors: [color(0).opacity(0.16), color(0).opacity(0)], startPoint: .top, endPoint: .bottom))
                                .interpolationMethod(.monotone).accessibilityHidden(true)
                        }
                        LineMark(x: .value("Label", point.label), y: .value("Value", point.value), series: .value("Line", point.line))
                            .foregroundStyle(color(index)).interpolationMethod(.monotone)
                            .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                            .accessibilityLabel(InlineMarkdown.label("\(series.name), \(point.label)")).accessibilityValue(chart.reading(point.value))
                        // A reading with no neighbour has no line to sit on.
                        if point.alone {
                            PointMark(x: .value("Label", point.label), y: .value("Value", point.value))
                                .foregroundStyle(color(index)).symbolSize(28).accessibilityHidden(true)
                        }
                    }
                }
            } else {
                ForEach(chart.data) { datum in
                    ForEach(Array(chart.series.enumerated()), id: \.element.key) { index, series in
                        if let value = datum.values[series.key] {
                            if chart.stacked {
                                BarMark(x: .value("Label", datum.id), y: .value("Value", value))
                                    .foregroundStyle(Color.clear)
                                    .accessibilityLabel(InlineMarkdown.label("\(series.name), \(datum.label)")).accessibilityValue(chart.reading(value))
                            } else {
                                BarMark(x: .value("Label", datum.id), y: .value("Value", value))
                                    .foregroundStyle(Color.clear)
                                    .position(by: .value("Series", series.key))
                                    .accessibilityLabel(InlineMarkdown.label("\(series.name), \(datum.label)")).accessibilityValue(chart.reading(value))
                            }
                        }
                    }
                }
            }
        }
        .chartXScale(domain: chart.data.map(\.id))
        .chartYScale(domain: .automatic(includesZero: true))
        .chartXAxis {
            AxisMarks(values: axisLabels) { value in
                AxisValueLabel { Text(InlineMarkdown.label(value.as(String.self) ?? "")).textSelection(.enabled).font(.system(size: 11)).foregroundStyle(PanelsTheme.Web.tertiary) }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine().foregroundStyle(PanelsTheme.PageKit.grid)
                AxisValueLabel {
                    if let number = value.as(Double.self) {
                        Text(chart.tick(number)).textSelection(.enabled).font(.system(size: 11)).foregroundStyle(PanelsTheme.Web.tertiary)
                    }
                }
            }
        }
        .chartLegend(.hidden)
        .chartOverlay { proxy in
            GeometryReader { geometry in
                if !chart.isLine, let frame = proxy.plotFrame {
                    let plot = geometry[frame]
                    Canvas { context, _ in
                        let slot = plot.width / CGFloat(max(1, chart.data.count))
                        let groupWidth = min(40, slot * 0.7)
                        for datum in chart.data {
                            guard let x = proxy.position(forX: datum.id), let zero = proxy.position(forY: 0.0) else { continue }
                            if chart.stacked {
                                for positive in [true, false] {
                                    let parts = chart.series.enumerated().compactMap { index, series -> (Int, Double)? in
                                        guard let value = datum.values[series.key], positive ? value > 0 : value < 0 else { return nil }
                                        return (index, value)
                                    }
                                    let total = parts.reduce(0.0) { $0 + $1.1 }
                                    guard let end = proxy.position(forY: total), !parts.isEmpty else { continue }
                                    let rect = CGRect(x: plot.minX + x - groupWidth / 2, y: plot.minY + min(zero, end), width: groupWidth, height: abs(end - zero))
                                    let cap = UnevenRoundedRectangle(topLeadingRadius: positive ? 6 : 0, bottomLeadingRadius: positive ? 0 : 6, bottomTrailingRadius: positive ? 0 : 6, topTrailingRadius: positive ? 6 : 0)
                                    var clipped = context
                                    clipped.clip(to: cap.path(in: rect))
                                    var start = 0.0
                                    for (index, value) in parts {
                                        guard let from = proxy.position(forY: start), let to = proxy.position(forY: start + value) else { continue }
                                        let part = CGRect(x: rect.minX, y: plot.minY + min(from, to), width: rect.width, height: abs(to - from) + 0.5)
                                        clipped.fill(Path(part), with: .color(color(index)))
                                        start += value
                                    }
                                }
                            } else {
                                let width = groupWidth / CGFloat(max(1, chart.series.count))
                                for (index, series) in chart.series.enumerated() {
                                    guard let value = datum.values[series.key], let end = proxy.position(forY: value) else { continue }
                                    let rect = CGRect(x: plot.minX + x - groupWidth / 2 + CGFloat(index) * width, y: plot.minY + min(zero, end), width: max(0, width - 2), height: abs(end - zero))
                                    let cap = UnevenRoundedRectangle(topLeadingRadius: value >= 0 ? 6 : 0, bottomLeadingRadius: value < 0 ? 6 : 0, bottomTrailingRadius: value < 0 ? 6 : 0, topTrailingRadius: value >= 0 ? 6 : 0)
                                    context.fill(cap.path(in: rect), with: .color(color(index)))
                                }
                            }
                        }
                    }.allowsHitTesting(false)
                }
            }
        }
    }

    /// Every label while they fit; past six, about five evenly spaced, as Chart.js skips ticks.
    private var axisLabels: [String] {
        let labels = chart.data.map(\.id)
        guard labels.count > 6 else { return labels }
        let step = Int((Double(labels.count) / 5).rounded(.up))
        return stride(from: 0, to: labels.count, by: step).map { labels[$0] }
    }

    private struct LinePoint: Identifiable {
        let id: String
        let label: String
        let value: Double
        /// A missing reading breaks the line, so each unbroken run is its own line.
        let line: String
        let alone: Bool
    }

    private func linePoints(_ series: ArtifactChart.Series) -> [LinePoint] {
        var runs: [[(String, Double)]] = [[]]
        for datum in chart.data {
            if let value = datum.values[series.key] { runs[runs.count - 1].append((datum.id, value)) }
            else if !(runs.last?.isEmpty ?? true) { runs.append([]) }
        }
        return runs.enumerated().flatMap { run, points in
            points.map { LinePoint(id: $0.0, label: $0.0, value: $0.1, line: "\(series.key)#\(run)", alone: points.count == 1) }
        }
    }

    private var legend: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: PanelsTheme.Space.lg) { legendItems }
            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) { legendItems }
        }.panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
    }

    private var legendItems: some View {
        ForEach(Array(chart.series.enumerated()), id: \.element.key) { index, series in
            Text(InlineMarkdown.label(series.name)).textSelection(.enabled).foregroundStyle(color(index))
        }
    }
}

/// This view never receives a non-media file, so prose cannot open one in full.
private struct ArtifactInlineMediaPreview: View {
    let target: ArtifactTarget
    /// In a proposal, a picture or film has the height of its own shape at the width of the card.
    let takesShape: Bool
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var document: ArtifactDocument?
    @State private var image: UIImage?
    @State private var shape: CGSize?
    @State private var wait = FileWait()
    /// Set once this preview read the server's file. Until then a failed read runs again after the next connection.
    @State private var isFresh = false
    @State private var playing = false
    private var video: Bool { ArtifactInlineMedia.isVideo(target) }

    private var limit: CGFloat { shape == nil ? PanelsTheme.inlineArtifactMediaHeight : SealedFrame.partHeight }
    private var hasPicture: Bool { image != nil || (video && document != nil) }

    var body: some View {
        let box = ConversationMediaBox(limit: limit, shape: shape)
        box {
            if let image {
                Button {
                    if video { playing = true } else { follow() }
                } label: {
                    Image(uiImage: image).resizable().scaledToFit()
                        .frame(maxHeight: limit)
                        .overlay {
                            if video {
                                Image(systemName: "play.fill").foregroundStyle(.white)
                                    .padding(14).background(.black.opacity(0.65), in: Circle())
                            }
                        }
                }.buttonStyle(.plain)
                    .accessibilityLabel(video ? "Play \(target.title)" : target.title)
                    .accessibilityIdentifier(video ? "inline-artifact-video" : "inline-artifact-image")
            } else if let document, video {
                ArtifactMediaView(url: document.localURL)
                    .frame(height: shape == nil ? limit : nil)
                    .modifier(ReviewStrip(always: true))
                    .accessibilityLabel(target.title)
                    .accessibilityIdentifier("inline-artifact-video")
            } else { Color.clear }
        }
        .fileWait($wait, place: hasPicture ? nil : wait.place, name: target.title, quietInLoss: true) { wait.readAgain() }
        .clipped()
        .background { if takesShape { ReadingPlace(shape: shape, box: box) } }
        .task(id: "\(store.baseURL)|\(target.id)|\(isFresh ? 0 : wait.read)") { await load() }
        .fullScreenCover(isPresented: $playing) {
            ConversationMediaViewer(name: target.title, opening: .video) { arriving in
                let client = store.client
                return try await client.downloadChatOriginal(client.artifactURL(target), fileName: target.path, arriving: arriving)
            }
        }
    }

    private func follow() {
        if let url = try? store.client.artifactURL(target) { openURL(url) }
    }
    /// Keep the saved copy visible while the server checks its version.
    private func load() async {
        wait.start()
        do {
            try await loadArtifact(target, client: store.client, shown: document, arriving: { [number = wait.load] in wait.answer(load: number) }) { result in
                try Task.checkCancellation()
                let photo = ArtifactInlineMedia.isPhoto(target)
                let loaded = photo ? UIImage(contentsOfFile: result.localURL.path) : nil
                if photo, loaded == nil {
                    throw APIError(status: 0, message: "This image could not be opened.")
                }
                let size = !takesShape ? nil : photo ? loaded?.size : await ArtifactInlineMedia.filmSize(result.localURL)
                try Task.checkCancellation()
                shape = size.flatMap { $0.width > 0 && $0.height > 0 ? $0 : nil }
                image = loaded; document = result
            }
            isFresh = true
        } catch {
            // The server no longer has this file: its answer replaces the copy.
            if (error as? APIError)?.status == 404 { image = nil; document = nil; isFresh = false }
            if !Task.isCancelled { wait.fail(error) }
        }
    }
}

private struct ReadingPlace: UIViewRepresentable {
    let shape: CGSize?
    let box: ConversationMediaBox

    func makeCoordinator() -> Shown { Shown() }
    func makeUIView(context: Context) -> ReadingPlaceView {
        let view = ReadingPlaceView()
        view.isUserInteractionEnabled = false
        context.coordinator.shape = shape
        return view
    }
    func updateUIView(_ view: ReadingPlaceView, context: Context) {
        guard context.coordinator.shape != shape else { return }
        context.coordinator.shape = shape
        view.noteReadingPlace(next: box.height(width: view.bounds.width))
    }

    final class Shown { var shape: CGSize? }
}

private extension ArtifactInlineMedia {
    /// The size at which a film plays, with its rotation.
    static func filmSize(_ file: URL) async -> CGSize? {
        guard let track = try? await AVURLAsset(url: file).loadTracks(withMediaType: .video).first,
              let (size, turn) = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
        let shown = CGRect(origin: .zero, size: size).applying(turn)
        return shown.size
    }
}
