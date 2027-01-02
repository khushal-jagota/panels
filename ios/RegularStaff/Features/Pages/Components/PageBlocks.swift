import SwiftUI

/// Recursive native renderer for the Page block kinds.
struct PageBlocks: View {
    let blocks: [PageJSON]
    let session: PageSession
    var body: some View {
        let shown = PagePresentation.drawn(blocks)
        // Blocks stand 32 apart. A text block that follows a text block stands 8 below it, so a list reads as a list.
        let isProse = shown.map { $0.type == "text" && ShownMedia.holderPage($0["text"].text, baseURL: session.baseURL) == nil }
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(shown.enumerated()), id: \.element.id) { index, block in
                PageBlock(block: block, session: session).holdsPagePlace()
                    .padding(.top, index == 0 ? 0 : isProse[index] && isProse[index - 1] ? 8 : 32)
            }
        }.frame(maxWidth: .infinity, alignment: .leading)
    }
}
private struct PageBlock: View {
    let block: PageJSON
    let session: PageSession
    @Environment(AppStore.self) private var store
    @State private var selectedView: String?
    @ViewBuilder var body: some View {
        switch block.type {
        case "html":
            let address = block["file"].text
            let name = block["title"].text
            LiveHTMLPart(address: address, label: name.isEmpty ? nil : name, title: name.isEmpty ? "HTML" : name, inText: true, onPage: true,
                         home: session.baseURL, files: store.client.cardFiles).id(address)
        case "text":
            if let (address, name) = ShownMedia.holderPage(block["text"].text, baseURL: session.baseURL) {
                LiveHTMLPart(address: address, label: name.isEmpty ? nil : name, title: name.isEmpty ? "HTML" : name, inText: true, onPage: true,
                             home: session.baseURL, files: store.client.cardFiles).id(address)
            } else { text(block["text"].text, markdown: true) }
        case "buttons": ActionButtons(actions: block["actions"].array.map(SavedButton.init), file: block["file"].string, holder: session.holder)
        case "chart": PageChart(block: block, session: session)
        case "checklist":
            // Block IDs are local to the page. Back retains the same holder and item.
            PageChecklist(block: block, session: session, supplementary: true).id(session.holder)
        case "grid": PageBlocks(blocks: block["blocks"].array, session: session)
        case "section":
            VStack(alignment: .leading, spacing: 20) {
                heading
                if let summary = block["summary"].string { text(summary).font(.footnote).foregroundStyle(RegularStaffTheme.PageKit.faint) }
                if block["views"].array.isEmpty { PageBlocks(blocks: block["blocks"].array, session: session) } else { views }
            }
        case "segmented": views
        case "table": PageTable(block: block, reading: session.readings?.tables?[block.id])
        case "callout":
            VStack(alignment: .leading, spacing: 12) {
                if let title = block["title"].string { text(title).regularStaffScaledFont(size: 15, weight: .medium) }
                text(block["text"].text).regularStaffScaledFont(size: 15).foregroundStyle(RegularStaffTheme.muted)
            }.modifier(PagePanel()).overlay(alignment: .leading) { Capsule().fill(RegularStaffTheme.PageKit.tone(block["tone"].text)).frame(width: 2).padding(.vertical, 24) }
        case "metrics":
            VStack(spacing: 16) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    VStack(alignment: .leading, spacing: 12) {
                        HStack(alignment: .top) {
                            text(item["label"].text).regularStaffScaledFont(size: 15)
                            if let change = item["change"].string { text(change).regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize).foregroundStyle(RegularStaffTheme.PageKit.tone(item["tone"].text)).padding(6).background(RegularStaffTheme.PageKit.raised, in: Capsule()) }
                        }
                        text(item["value"].text).regularStaffScaledFont(size: 24, relativeTo: .title, weight: .medium)
                        if let hint = item["hint"].string { text(hint).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.PageKit.faint) }
                    }.modifier(PagePanel())
                }
            }
        case "properties":
            VStack(alignment: .leading, spacing: 20) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    VStack(alignment: .leading, spacing: 8) {
                        text(item["label"].text).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.PageKit.faint)
                        text(item["value"].text).font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
                    }
                }
            }
        case "status":
            HStack(spacing: 8) {
                Circle().fill(RegularStaffTheme.PageKit.tone(block["tone"].text)).frame(width: 6, height: 6)
                text(block["label"].text).regularStaffScaledFont(size: 15, weight: .medium)
            }.foregroundStyle(RegularStaffTheme.PageKit.tone(block["tone"].text))
        case "rows":
            VStack(spacing: 0) {
                ForEach(Array(block["items"].array.enumerated()), id: \.offset) { index, item in
                    HStack(alignment: .top, spacing: 12) {
                        VStack(alignment: .leading, spacing: 6) {
                            text(item["title"].text).regularStaffScaledFont(size: 15, weight: .medium).foregroundStyle(RegularStaffTheme.muted)
                            if let detail = item["detail"].string { text(detail).regularStaffScaledFont(size: 13).foregroundStyle(RegularStaffTheme.PageKit.faint) }
                        }
                        VStack(alignment: .trailing, spacing: 6) {
                            if let status = item["status"].string { text(status).regularStaffScaledFont(size: 13).foregroundStyle(RegularStaffTheme.PageKit.tone(item["tone"].text)) }
                            if let meta = item["meta"].string { text(meta).regularStaffScaledFont(size: 13).foregroundStyle(RegularStaffTheme.PageKit.faint) }
                        }.frame(maxWidth: 120)
                    }.padding(.vertical, 16)
                    if index < block["items"].array.count - 1 { Divider() }
                }
            }
        default: EmptyView()
        }
    }
    @ViewBuilder private func text(_ value: String, markdown: Bool = false) -> some View {
        if markdown { RegularStaffMarkdown(source: value, baseURL: session.baseURL, textSize: .page) } else { PageReadText(value: value) }
    }
    @ViewBuilder private var heading: some View {
        let title = text(block["title"].text).regularStaffScaledFont(size: 16, weight: .semibold).foregroundStyle(RegularStaffTheme.muted)
        if block["actions"].array.isEmpty { title } else {
            ButtonHeading {
                title
                ActionButtons(actions: block["actions"].array.map(SavedButton.init), holder: session.holder)
            }
        }
    }
    private var views: some View {
        let views = block["views"].array
        let current = views.first { $0.id == selectedView } ?? views.first
        return VStack(alignment: .leading, spacing: 24) {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 20) {
                    ForEach(views, id: \.id) { view in
                        VStack(spacing: 4) {
                            Button(InlineMarkdown.label(view["label"].text)) { if current?.id != view.id { selectedView = view.id; Haptics.play(.selection) } }
                                .regularStaffScaledFont(size: 13, weight: .medium).foregroundStyle(current?.id == view.id ? RegularStaffTheme.strong : RegularStaffTheme.PageKit.faint)
                                .accessibilityAddTraits(current?.id == view.id ? .isSelected : [])
                            Rectangle().fill(current?.id == view.id ? RegularStaffTheme.muted : .clear).frame(height: 1)
                        }
                    }
                }
            }
            if let current { PageBlocks(blocks: current["blocks"].array, session: session) }
        }
    }
}

/// Phone table: one outer frame, headers and rows, original row identity
/// survives sorting. Deliberate owner exception to the web's nested table frame.
private struct PageTable: View {
    let block: PageJSON
    let reading: PageJSON?
    private var cells: [PageJSON] { reading?["rows"].array ?? block["rows"].array }
    @State private var sortColumn: Int?
    @State private var ascending = true
    private var rows: [(Int, PageJSON)] {
        guard let sortColumn else { return cells.enumerated().map { ($0.offset, $0.element) } }
        return PagePresentation.sortedRows(cells, column: sortColumn, ascending: ascending)
    }
    private var readingColumn: Int? {
        block["columns"].array.indices.dropFirst().last { index in
            let values = cells.compactMap { $0.array.indices.contains(index) ? $0.array[index].string : nil }.filter { $0 != "—" && !$0.isEmpty }
            return !values.isEmpty && values.allSatisfy { $0.range(of: #"^[^\p{L}]*[0-9][^\p{L}]*$"#, options: .regularExpression) != nil }
        }
    }
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            if let caption = block["caption"].string {
                PageReadText(value: caption).regularStaffScaledFont(size: 17, weight: .medium)
            }
            ScrollView(.horizontal, showsIndicators: false) {
                Grid(alignment: .leading, horizontalSpacing: 20, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(block["columns"].array.enumerated()), id: \.offset) { index, column in
                            HStack(spacing: 6) {
                                PageReadText(value: column.text)
                                Button { Haptics.play(.selection); if sortColumn == index { ascending.toggle() } else { sortColumn = index; ascending = true } } label: { Image(systemName: sortColumn == index ? (ascending ? "arrow.up" : "arrow.down") : "arrow.up.arrow.down") }.accessibilityLabel("Sort by " + InlineMarkdown.label(column.text))
                            }.fixedSize().font(RegularStaffTheme.TypeScale.small).padding(.vertical, 10)
                                .accessibilityIdentifier("table-column-" + block.id + "-" + String(index))
                        }
                    }
                    Divider().gridCellUnsizedAxes(.horizontal)
                    ForEach(rows, id: \.0) { rowIndex, row in
                        GridRow {
                            ForEach(Array(row.array.enumerated()), id: \.offset) { index, cell in
                                cellView(cell, rowIndex: rowIndex, column: index)
                                    .fixedSize(horizontal: true, vertical: false).padding(.vertical, 8)
                                    .accessibilityIdentifier("table-cell-" + block.id + "-" + String(rowIndex) + "-" + String(index))
                            }
                        }
                        if rowIndex != rows.last?.0 { Divider().gridCellUnsizedAxes(.horizontal) }
                    }
                }
            }.accessibilityIdentifier("page-table-" + block.id)
            if rows.isEmpty {
                PageReadText(value: block["empty_message"].string ?? (block["binding"].kind == "dataset" && reading == nil ? "Loading table…" : "No rows")).font(.footnote).foregroundStyle(RegularStaffTheme.PageKit.faint)
            }
            if let notice = reading?["notice"].string {
                PageReadText(value: notice).font(.footnote).foregroundStyle(RegularStaffTheme.PageKit.faint)
            }
        }.modifier(PagePanel(padding: 16))
    }
    private func cellView(_ cell: PageJSON, rowIndex: Int, column: Int) -> some View {
        HStack(spacing: 4) {
            if block["cell_tones"].array.indices.contains(rowIndex), block["cell_tones"].array[rowIndex].array.indices.contains(column), let tone = block["cell_tones"].array[rowIndex].array[column].string { Circle().fill(RegularStaffTheme.PageKit.tone(tone)).frame(width: 4, height: 4) }
            PageReadText(value: cell.text)
                .regularStaffScaledFont(size: RegularStaffTheme.TypeScale.smallestSize, weight: column == 0 ? .medium : .regular)
                .foregroundStyle(column == 0 || column == readingColumn ? RegularStaffTheme.strong : RegularStaffTheme.PageKit.faint)
                .monospacedDigit()
        }
    }
}

/// Inline text keeps the typography of each page component.
struct PageReadText: View {
    let value: String
    var body: some View { InlineProse(value).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading) }
}
