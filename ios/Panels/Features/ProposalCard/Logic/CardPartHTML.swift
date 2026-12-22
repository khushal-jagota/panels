import Foundation

/// A part in its standard look as HTML, for an author's design. It has the elements and names that
/// `card.css` draws, as `web/src/components/proposalCard/StillPart.svelte` makes them.
struct CardPartHTML {
    /// After an edit of the text, the HTML parts are from before it.
    let edited: Bool
    let picture: (String) -> String
    /// The whole sealed page of an HTML part.
    let page: (String) -> String
    static let editedNote = "This part is from before the edit."

    func standard(_ part: ProposalPart, _ value: PageJSON) -> String {
        let note = edited && part.kind == .html ? "<p class=\"sp-note\">\(Self.editedNote)</p>" : ""
        return "<div class=\"sp-box\"><div class=\"sp-card\">\(note)\(self.value(part, value, CardRow.standardForm(part, value)))</div></div>"
    }

    private func value(_ part: ProposalPart, _ value: PageJSON, _ form: DrawnPart.Form) -> String {
        switch part.kind {
        case .text: return "<div class=\"sp-text\"><div class=\"markdown\">\(CardMarkdownHTML.blocks(value.text))</div></div>"
        case .number, .choice:
            let number = CardNumber(part, value.text)
            return "<div class=\"sp-figure\">\(escapedHTML(number.text))\(number.unit.isEmpty ? "" : "<small>\(escapedHTML(number.unit))</small>")</div>"
        case .table: return table(part.columns ?? [], value.cardRows)
        case .images:
            let figures = value.cardImages.map { image in
                "<figure><img src=\"\(escapedHTML(picture(image.address)))\" alt=\"\(escapedHTML(image.caption))\">"
                    + (image.caption.isEmpty ? "" : "<figcaption>\(CardMarkdownHTML.inline(image.caption))</figcaption>") + "</figure>"
            }
            return "<div class=\"sp-images\" data-as=\"\(form.rawValue)\"><div class=\"sp-track\">\(figures.joined())</div></div>"
        case .file:
            return "<a class=\"sp-file\" href=\"\(escapedHTML(value["address"].text))\"><svg class=\"sp-icon\" viewBox=\"0 0 16 16\" aria-hidden=\"true\"><path d=\"M4 2.5h5L12.5 6v7.5H4zM9 2.5V6h3.5\"/></svg>"
                + "<span>\(escapedHTML(part.label))</span><small>\(escapedHTML(value["name"].text)) · \(cardByteSize(value["byte_count"].number ?? 0))</small></a>"
        case .html:
            return "<iframe data-panels-frame title=\"\(escapedHTML(part.label))\" sandbox=\"\(SealedPage.seal)\" srcdoc=\"\(escapedHTML(page(value["address"].text)))\"></iframe>"
        case .items:
            let items = value.cardItems.map { item($0, part.parts ?? []) }
            return "<div class=\"sp-items\" data-as=\"\(form.rawValue)\" data-n=\"\(items.count)\"><div class=\"sp-track\">\(items.joined())</div></div>"
        }
    }

    private func item(_ values: [String: PageJSON], _ parts: [ProposalPart]) -> String {
        let drawn = DrawnItem(parts, values)
        let images = drawn.images.map { value($0.part, $0.value, $0.form) } ?? ""
        let title = drawn.title.map { "<div class=\"sp-item-title\">\(CardMarkdownHTML.inline($0.value.text))</div>" } ?? ""
        let rows = drawn.rows.map { row in
            switch row {
            case .part(let part): labelled(part)
            case .facts(let facts): "<div class=\"sp-facts\">\(facts.map(labelled).joined())</div>"
            case .columns, .fold: ""
            }
        }
        return "<article class=\"sp-item\">\(images)\(title)\(rows.joined())</article>"
    }

    private func labelled(_ drawn: DrawnPart) -> String {
        let count = drawn.part.kind == .images && drawn.value.array.count > 1 ? "<em>\(drawn.value.array.count)</em>" : ""
        let label = drawn.label.map { "<div class=\"sp-label\"><span>\(escapedHTML($0))</span>\(count)</div>" } ?? ""
        let note = edited && drawn.part.kind == .html ? "<p class=\"sp-note\">\(Self.editedNote)</p>" : ""
        return "<section class=\"sp-part\" data-part=\"\(escapedHTML(drawn.part.id))\" data-kind=\"\(drawn.part.kind.rawValue)\">\(label)\(note)\(value(drawn.part, drawn.value, drawn.form))</section>"
    }

    private func table(_ columns: [String], _ rows: [[String]]) -> String {
        let form = CardTableForm(columns: columns, rows: rows)
        func side(_ at: Int) -> String { at < form.numeric.count && form.numeric[at] ? " class=\"n\"" : "" }
        let head = columns.enumerated().map { "<th\(side($0))>\(escapedHTML($1))</th>" }.joined()
        let body = rows.map { row in "<tr>\(row.enumerated().map { "<td\(side($0))>\(CardMarkdownHTML.inline($1))</td>" }.joined())</tr>" }.joined()
        let blocks = rows.map { row in
            let cells = columns.enumerated().dropFirst().map { at, column in
                let cell = at < row.count ? row[at] : ""
                return cell.isEmpty && !form.pairs ? "" : "<dt>\(escapedHTML(column))</dt><dd>\(CardMarkdownHTML.inline(cell.isEmpty ? "–" : cell))</dd>"
            }
            return "<div><b>\(CardMarkdownHTML.inline(row.first ?? ""))</b><dl>\(cells.joined())</dl></div>"
        }.joined()
        return "<div class=\"sp-table-box\"><table class=\"sp-table\"\(form.blocks ? " data-blocks=\"true\"" : "")><thead><tr>\(head)</tr></thead><tbody>\(body)</tbody></table>"
            + (form.blocks ? "<div class=\"sp-rows\"\(form.pairs ? " data-pairs=\"true\"" : "")>\(blocks)</div>" : "") + "</div>"
    }
}

/// Markdown as HTML, from the app's own Markdown reader. Text never becomes a tag.
enum CardMarkdownHTML {
    static func blocks(_ source: String) -> String {
        var html = "", list: String?
        func close() { if let tag = list { html += "</\(tag)>"; list = nil } }
        for block in ArtifactMarkdownBlock.parse(source) {
            if block.kind == .list {
                let bullet = block.text.hasPrefix("• ")
                if list != (bullet ? "ul" : "ol") {
                    close()
                    list = bullet ? "ul" : "ol"
                    let start = block.text.prefix { $0.isNumber }
                    html += bullet ? "<ul>" : start == "1" ? "<ol>" : "<ol start=\"\(start)\">"
                }
                let words = bullet ? String(block.text.dropFirst(2)) : String(block.text.drop { $0.isNumber }.dropFirst().drop { $0 == " " })
                html += "<li>\(inline(words))</li>"
                continue
            }
            close()
            switch block.kind {
            case .heading(let level): html += "<h\(level)>\(inline(block.text))</h\(level)>"
            case .quote:
                let parts = block.quoteParts.map { part in
                    part.isCode ? code(part.text) : part.text.components(separatedBy: "\n\n").map { "<p>\(inline($0))</p>" }.joined()
                }
                html += "<blockquote>\(parts.joined())</blockquote>"
            case .code: html += code(block.text)
            case .rule: html += "<hr>"
            case .paragraph, .list:
                guard let rows = block.tableRows else { html += "<p>\(inline(block.text))</p>"; continue }
                func row(_ cells: [String], _ tag: String) -> String { "<tr>\(cells.map { "<\(tag)>\(inline($0))</\(tag)>" }.joined())</tr>" }
                html += "<table><thead>\(row(rows[0], "th"))</thead><tbody>\(rows.dropFirst().map { row($0, "td") }.joined())</tbody></table>"
            }
        }
        close()
        return html
    }

    private static func code(_ text: String) -> String { "<pre><code>\(escapedHTML(text))</code></pre>" }

    static func inline(_ source: String) -> String {
        InlineMarkdown.render(source, baseURL: nil).runsHTML
    }

    /// The address of each link, spelled as `inline` spells it.
    static func links(_ source: String) -> [String] {
        ArtifactMarkdownBlock.parse(source).filter { $0.kind != .code }.flatMap { block in
            block.inlineText(baseURL: nil).runs.compactMap { $0.link?.relativeString }
        }
    }
}

private extension AttributedString {
    var runsHTML: String {
        runs.map { run in
            var html = escapedHTML(String(self[run.range].characters))
            let intent = run.inlinePresentationIntent ?? []
            if intent.contains(.code) { html = "<code>\(html)</code>" }
            if intent.contains(.strikethrough) { html = "<del>\(html)</del>" }
            if intent.contains(.emphasized) { html = "<em>\(html)</em>" }
            if intent.contains(.stronglyEmphasized) { html = "<strong>\(html)</strong>" }
            if let link = run.link { html = "<a href=\"\(escapedHTML(link.relativeString))\">\(html)</a>" }
            return html
        }.joined()
    }
}
