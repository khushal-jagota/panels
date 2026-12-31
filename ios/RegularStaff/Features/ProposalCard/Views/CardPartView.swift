import SwiftUI

struct CardPartView: View {
    let drawn: DrawnPart
    var isSmall = false
    var inItem = false

    var body: some View {
        if drawn.part.kind == .html { CardHTMLPart(drawn: drawn, isSmall: isSmall) }
        else {
            VStack(alignment: .leading, spacing: isSmall ? 2 : [.text, .anything].contains(drawn.part.kind) ? 4 : 11) {
                if let label = drawn.label { CardLabel(label: label, count: drawn.part.kind == .images ? drawn.value.array.count : 0, isSmall: isSmall) }
                CardValue(drawn: drawn, inItem: inItem)
            }
        }
    }
}

private struct CardLabel: View {
    let label: String
    var count = 0
    let isSmall: Bool
    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(label).regularStaffScaledFont(size: isSmall ? RegularStaffTheme.TypeScale.smallestSize : RegularStaffTheme.TypeScale.readingSize, weight: isSmall ? .regular : .semibold)
                .foregroundStyle(isSmall ? RegularStaffTheme.Web.tertiary : RegularStaffTheme.Web.strong).accessibilityAddTraits(isSmall ? [] : .isHeader)
            if count > 1 { Text("\(count)").regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary) }
        }
    }
}

private struct CardHTMLPart: View {
    let drawn: DrawnPart
    let isSmall: Bool
    @Environment(\.cardPlace) private var place

    var body: some View {
        if let place {
            LiveHTMLPart(address: drawn.value["address"].text, label: drawn.label, title: drawn.part.label, isSmall: isSmall,
                         note: place.isEdited ? CardPartHTML.editedNote : nil, home: place.home, files: place.files)
        }
    }
}

/// HTML of a Worker, live in its place.
struct LiveHTMLPart: View {
    let address: String
    let label: String?
    let title: String
    var isSmall = false
    var note: String? = nil
    /// HTML in a text can be a whole page with its own look.
    var inText = false
    /// On a page of a Manager or The Boss, tall HTML scrolls in a window.
    var onPage = false
    let home: URL
    let files: CardFiles
    @State private var frame: SealedFrame?
    @State private var isFull = false
    @Environment(\.pageSizes) private var sizes

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            LiveHTMLHead(label: label, title: title, isSmall: isSmall, frame: frame, isFull: $isFull)
            if let note { Text(note).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary) }
            if let frame {
                SealedHTMLView(frame: frame, title: title, answersName: inText ? label ?? "" : title, holds: inText ? .page : .part, size: sizes[address] ?? 0, isFull: $isFull,
                               read: { _ in try await files.html(address) }) { EmptyView() }
            } else { Color.clear.frame(height: SealedFrame.partHeight) }
        }
        .onAppear { if frame == nil { frame = SealedFrame(page: .bundled, home: home, address: address, windowHeight: onPage ? Self.windowHeight : nil) } }
        // The width changes when the phone turns.
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { _ in if onPage { frame?.windowHeight = Self.windowHeight } }
    }

    /// Some of the page stays beside the window, so that a person can always scroll past it.
    static var windowHeight: Double {
        let screen = UIApplication.shared.connectedScenes.lazy.compactMap { ($0 as? UIWindowScene)?.coordinateSpace.bounds.height }.first
        return min(SealedFrame.partHeight, (screen ?? .infinity) * 0.7)
    }
}

struct LiveHTMLHead: View {
    let label: String?
    let title: String
    var isSmall = false
    let frame: SealedFrame?
    @Binding var isFull: Bool

    var body: some View {
        let canOpen = frame?.webView != nil && frame?.isShown == true
        HStack(spacing: 8) {
            if let label { CardLabel(label: label, isSmall: isSmall) }
            Spacer(minLength: 0)
            // It keeps its space before the page shows, so nothing moves.
            Button { isFull = true } label: {
                Image(systemName: "arrow.up.left.and.arrow.down.right").font(.footnote).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    .frame(width: 44, height: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).padding(.vertical, -12).padding(.trailing, -14)
            .accessibilityLabel("Show \(title) on the full screen")
            .opacity(canOpen ? 1 : 0).disabled(!canOpen).accessibilityHidden(!canOpen)
        }
    }
}

private struct CardValue: View {
    let drawn: DrawnPart
    let inItem: Bool
    @Environment(\.cardPlace) private var place
    @Environment(\.openURL) private var openURL

    var body: some View {
        let part = drawn.part, value = drawn.value
        switch part.kind {
        case .text, .anything:
            if let place { TextWithPictures(text: value.text, baseURL: place.home, emphasizesFirstParagraph: drawn.lead, bleed: inItem ? 0 : place.bleed) }
        case .number, .choice:
            let number = CardNumber(part, value.text)
            HStack(alignment: .firstTextBaseline, spacing: 5) {
                Text(number.text).regularStaffScaledFont(size: inItem ? 18 : 20, weight: .semibold).monospacedDigit().foregroundStyle(RegularStaffTheme.Web.strong)
                if !number.unit.isEmpty { Text(number.unit).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary) }
            }.textSelection(.enabled)
        case .table: CardTable(columns: part.columns ?? [], rows: value.cardRows)
        case .images: CardImages(images: value.cardImages, form: drawn.form, label: part.label, inItem: inItem)
        case .file:
            Button { if let url = place?.url(value["address"].text) { openURL(url) } } label: {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Image(systemName: "doc").font(.footnote).foregroundStyle(RegularStaffTheme.Web.tertiary)
                    Text(part.label).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.readingSize).foregroundStyle(RegularStaffTheme.Web.text)
                    Text("\(value["name"].text) \(cardByteSize(value["byte_count"].number ?? 0))")
                        .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                }.multilineTextAlignment(.leading).frame(minHeight: 44).contentShape(Rectangle())
            }.buttonStyle(.plain).padding(.vertical, -8)
        case .items: CardItems(items: value.cardItems.map { DrawnItem(part.parts ?? [], $0) }, form: drawn.form)
        case .html: EmptyView()
        }
    }
}

private struct CardLine: View {
    let source: String
    @Environment(\.cardPlace) private var place
    init(_ source: String) { self.source = source }
    var body: some View {
        Text(TextLink.styled(InlineMarkdown.render(source, baseURL: place?.home))).tint(TextLink.ink).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
    }
}

// MARK: Items that scroll sideways

private struct CardStrip<Content: View>: View {
    let count: Int
    let spacing: CGFloat
    /// The items in view and the next one load their pictures.
    @ViewBuilder let content: (ClosedRange<Int>) -> Content
    @State private var loads = 0...1
    @State private var at: Int?
    @State private var atEnd = false
    @Environment(\.cardPlace) private var place

    var body: some View {
        let bleed = place?.bleed ?? 0
        VStack(spacing: 12) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: spacing) { content(loads) }.scrollTargetLayout()
            }
            .contentMargins(.horizontal, bleed, for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
            .scrollPosition(id: $at)
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .onScrollGeometryChange(for: Bool.self) { $0.visibleRect.maxX >= $0.contentSize.width - 2 && $0.contentOffset.x > 2 } action: { _, end in atEnd = end }
            .onScrollGeometryChange(for: ClosedRange<Int>.self) { geometry in
                let step = max((geometry.contentSize.width + spacing) / CGFloat(max(count, 1)), 1)
                let first = max(0, Int(geometry.visibleRect.minX / step))
                return first...max(first, Int((geometry.visibleRect.maxX / step).rounded(.up)))
            } action: { _, range in loads = range }
            .modifier(ReviewStrip())
            .padding(.horizontal, -bleed)
            .environment(\.cardStrip, true)
            if count > 1 {
                HStack(spacing: 6) {
                    ForEach(0..<count, id: \.self) { index in
                        Circle().fill(RegularStaffTheme.Web.tertiary).opacity(index == (atEnd ? count - 1 : at ?? 0) ? 1 : 0.35).frame(width: 6, height: 6)
                    }
                }.frame(maxWidth: .infinity).accessibilityHidden(true)
            }
        }
    }
}

private struct CardImages: View {
    let images: [CardImage]
    let form: DrawnPart.Form
    let label: String
    let inItem: Bool
    @Environment(\.pictureSet) private var set
    @Environment(\.cardPlace) private var place
    @Environment(\.picturesWait) private var waits
    @State private var isNear = false

    var body: some View {
        let pictures = images.map { StripPicture($0, label: label) }
        if let set {
            if form != .cover {
                PictureStrip(pictures, in: set, place: .init(bleed: inItem ? 0 : place?.bleed ?? 0, wraps: form == .grid, label: label))
            } else if let first = pictures.first {
                PictureTile(picture: first, box: .cover, loads: isNear && !waits, set: set, isCover: true)
                    .background { FocusSlice(margin: 0.25) { Color.clear.onAppear { isNear = true }.onDisappear { isNear = false } } }
            }
        }
    }
}

// MARK: Items

private struct CardItems: View {
    let items: [DrawnItem]
    let form: DrawnPart.Form

    var body: some View {
        if form == .strip {
            CardStrip(count: items.count, spacing: 14) { loads in
                ForEach(items.indices, id: \.self) { index in
                    CardItem(item: items[index]).environment(\.picturesWait, !loads.contains(index))
                        .containerRelativeFrame(.horizontal, alignment: .leading) { width, _ in min(290, width * 0.88) }
                }
            }
        } else {
            VStack(alignment: .leading, spacing: 22) {
                ForEach(items.indices, id: \.self) { index in
                    if index > 0 { Divider().overlay(RegularStaffTheme.Web.border) }
                    CardItem(item: items[index])
                }
            }
        }
    }
}

private struct CardItem: View {
    let item: DrawnItem
    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            if let images = item.images { CardImages(images: images.value.cardImages, form: images.form, label: images.part.label, inItem: true) }
            if let title = item.title { CardLine(title.value.text).regularStaffScaledFont(size: 15, weight: .semibold).foregroundStyle(RegularStaffTheme.Web.strong) }
            ForEach(Array(item.rows.enumerated()), id: \.offset) { _, row in
                switch row {
                case .part(let part): CardPartView(drawn: part, isSmall: true, inItem: true)
                case .facts(let facts): FactRow(across: 28, down: 10) { ForEach(facts, id: \.part.id) { CardPartView(drawn: $0, isSmall: true, inItem: true) } }
                case .columns, .fold: EmptyView()
                }
            }
        }
    }
}

// MARK: Table

private struct CardTable: View {
    let columns: [String]
    let rows: [[String]]
    @Environment(\.cardPlace) private var place
    @State private var width: CGFloat = 0
    @ScaledMetric(relativeTo: .body) private var scale: CGFloat = 1

    var body: some View {
        let form = CardTableForm(columns: columns, rows: rows)
        Group { if form.blocks && place?.isNarrow != false { blocks(form) } else { table(form) } }
            .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.readingSize).foregroundStyle(RegularStaffTheme.Web.text)
            .frame(maxWidth: .infinity, alignment: .leading)
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
    }

    private func cell(_ row: [String], _ at: Int) -> String { at < row.count ? row[at] : "" }

    private func textWidth(_ text: String, _ size: CGFloat) -> CGFloat {
        ceil((text as NSString).size(withAttributes: [.font: UIFont.systemFont(ofSize: size * scale)]).width) + 1
    }

    private func table(_ form: CardTableForm) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            MarkdownTableLayout(widths: widths) {
                ForEach(-1..<rows.count, id: \.self) { row in
                    ForEach(columns.indices, id: \.self) { at in
                        Group {
                            if row < 0 { Text(columns[at]).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary) }
                            else { CardLine(cell(rows[row], at)).foregroundStyle(at == 0 ? RegularStaffTheme.Web.strong : RegularStaffTheme.Web.text).monospacedDigit() }
                        }
                        .multilineTextAlignment(form.numeric[at] ? .trailing : .leading)
                        .padding(.top, row < 0 ? 0 : 10).padding(.bottom, row < 0 ? 7 : row == rows.count - 1 ? 0 : 10)
                        .padding(.trailing, at == columns.count - 1 ? 0 : 16)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: form.numeric[at] ? .topTrailing : .topLeading)
                        .overlay(alignment: .bottom) { if row < rows.count - 1 { RegularStaffTheme.Web.border.frame(height: 1) } }
                    }
                }
            }
        }
        .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
        .modifier(ReviewStrip())
    }

    private var widths: [CGFloat] {
        func size(_ text: String) -> CGFloat { textWidth(text, RegularStaffTheme.TypeScale.readingSize) }
        let texts = columns.indices.map { at in [columns[at]] + rows.map { InlineMarkdown.label(cell($0, at)) } }
        let gaps = columns.indices.map { $0 == columns.count - 1 ? 0.0 : 16 }
        let natural = zip(texts, gaps).map { cells, gap in Double(cells.map(size).max() ?? 0) + gap }
        let least = zip(texts, gaps).map { cells, gap in Double(cells.flatMap { $0.split(whereSeparator: \.isWhitespace) }.map { size(String($0)) }.max() ?? 0) + gap }
        let fitted = MarkdownTableColumns.widths(minimum: least, natural: natural, available: Double(width))
        let used = fitted.reduce(0, +)
        return fitted.map { CGFloat(used > 0 && used < Double(width) ? $0 * Double(width) / used : $0) }
    }

    private func blocks(_ form: CardTableForm) -> some View {
        let names = max(1, min(columns.dropFirst().map { textWidth($0, RegularStaffTheme.TypeScale.smallestSize) }.max() ?? 0, width * (form.pairs ? 0.22 : 0.38)))
        return VStack(alignment: .leading, spacing: 14) {
            ForEach(rows.indices, id: \.self) { index in
                let row = rows[index]
                let cells = columns.indices.dropFirst().filter { form.pairs || !cell(row, $0).isEmpty }
                if index > 0 { RegularStaffTheme.Web.border.frame(height: 1) }
                VStack(alignment: .leading, spacing: 6) {
                    CardLine(cell(row, 0)).fontWeight(.medium).foregroundStyle(RegularStaffTheme.Web.strong)
                    Grid(alignment: .topLeading, horizontalSpacing: form.pairs ? 12 : 14, verticalSpacing: 4) {
                        ForEach(Array(stride(from: 0, to: cells.count, by: form.pairs ? 2 : 1)), id: \.self) { from in
                            GridRow {
                                ForEach(cells[(cells.startIndex + from)..<min(cells.startIndex + from + (form.pairs ? 2 : 1), cells.endIndex)], id: \.self) { at in
                                    Text(columns[at]).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.Web.tertiary)
                                        .frame(width: names, alignment: .leading).fixedSize(horizontal: false, vertical: true)
                                    CardLine(cell(row, at).isEmpty ? "–" : cell(row, at)).monospacedDigit().frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
