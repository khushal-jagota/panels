import Foundation
import SwiftUI

struct ArtifactMarkdownBlock: Identifiable, Equatable {
    enum Kind: Equatable { case heading(Int), paragraph, list, quote, code, rule }
    let id: Int
    let kind: Kind
    let text: String
    var chart: ArtifactChart? = nil
    /// The block is a line with only this picture, film or page, so it has no text.
    var shown: ShownMedia? = nil

    static func parse(_ source: String) -> [Self] {
        var blocks: [Self] = []
        var paragraph: [String] = []
        var quote: [String] = []
        var code: [String] = []
        var fence: Fence?
        func add(_ kind: Kind, _ text: String, chart: ArtifactChart? = nil) {
            blocks.append(Self(id: blocks.count, kind: kind, text: text, chart: chart))
        }
        func flush() {
            if !paragraph.isEmpty { add(.paragraph, paragraph.joined(separator: "\n")); paragraph = [] }
            if !quote.isEmpty {
                let text = quote.joined(separator: "\n").trimmingCharacters(in: .newlines)
                if !text.isEmpty { add(.quote, text) }
                quote = []
            }
        }
        for line in source.components(separatedBy: .newlines) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                if open.closes(trimmed) {
                    let text = code.joined(separator: "\n")
                    add(.code, text, chart: ["regular-staff-chart", "panels-chart"].contains(open.info) ? ArtifactChart(source: text) : nil)
                    code = []; fence = nil
                } else { code.append(line) }
                continue
            }
            if let open = Fence(opening: trimmed) { flush(); fence = open; continue }
            if trimmed.isEmpty { flush(); continue }
            let hashes = trimmed.prefix { $0 == "#" }.count
            if (1...6).contains(hashes), trimmed.dropFirst(hashes).first == " " {
                flush(); add(.heading(hashes), String(trimmed.dropFirst(hashes + 1))); continue
            }
            if ["---", "***", "___"].contains(trimmed) { flush(); add(.rule, ""); continue }
            if trimmed == ">" || trimmed.hasPrefix("> ") {
                if quote.isEmpty { flush() }
                quote.append(String(trimmed.dropFirst(2))); continue
            }
            if trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ") {
                flush(); add(.list, "• " + trimmed.dropFirst(2)); continue
            }
            if trimmed.range(of: #"^\d+\.\s"#, options: .regularExpression) != nil {
                flush(); add(.list, trimmed); continue
            }
            if !quote.isEmpty { flush() }
            paragraph.append(line)
        }
        flush()
        if fence != nil { add(.code, code.joined(separator: "\n")) }
        return blocks
    }

    private struct Fence {
        let run: Substring, info: Substring

        init?(opening line: String) {
            guard let mark = line.first, mark == "`" || mark == "~" else { return nil }
            run = line.prefix { $0 == mark }
            info = line.dropFirst(run.count)
            guard run.count >= 3, mark == "~" || !info.contains("`") else { return nil }
        }
        /// As in CommonMark, only a run of the same mark, at least as long, closes a fence.
        func closes(_ line: String) -> Bool { line.count >= run.count && line.allSatisfy { $0 == run.first } }
    }

    var quoteParts: [(text: String, isCode: Bool)] {
        var parts: [(text: String, isCode: Bool)] = []
        var lines: [String] = []
        var fence: Fence?
        func flush() {
            var part = lines.joined(separator: "\n")
            if fence == nil {
                part = part.trimmingCharacters(in: .newlines)
                    .replacingOccurrences(of: "\n{3,}", with: "\n\n", options: .regularExpression)
            }
            if !part.isEmpty { parts.append((part, fence != nil)) }
            lines = []
        }
        for line in text.components(separatedBy: "\n") {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if let open = fence {
                if open.closes(trimmed) { flush(); fence = nil } else { lines.append(line) }
            } else if let open = Fence(opening: trimmed) {
                flush(); fence = open
            } else { lines.append(line) }
        }
        flush()
        return parts
    }

    func inlineText(baseURL: URL?) -> AttributedString {
        guard kind == .quote else { return InlineMarkdown.render(text, baseURL: baseURL) }
        var result = AttributedString()
        for part in quoteParts {
            if !result.characters.isEmpty { result += AttributedString("\n\n") }
            guard part.isCode else { result += InlineMarkdown.render(part.text, baseURL: baseURL); continue }
            // The inline parser puts the lines of a code span on one line.
            var code = AttributedString(part.text)
            code.inlinePresentationIntent = .code
            result += code
        }
        return result
    }

    var tableRows: [[String]]? {
        guard kind == .paragraph else { return nil }
        let lines = text.components(separatedBy: .newlines)
        guard lines.count > 1, lines[0].contains("|"),
              lines[1].range(of: #"^\s*\|?\s*:?-{3,}"#, options: .regularExpression) != nil else { return nil }
        return ([lines[0]] + Array(lines.dropFirst(2))).map { line in
            var cells = line.replacingOccurrences(of: "\\|", with: "\0").components(separatedBy: "|")
                .map { $0.trimmingCharacters(in: .whitespaces).replacingOccurrences(of: "\0", with: "|") }
            if cells.first == "" { cells.removeFirst() }; if cells.last == "" { cells.removeLast() }
            return cells
        }
    }
}

/// What a text shows between its words.
enum ShownMedia: Equatable {
    /// HTML that the home keeps for the proposal.
    case page(address: String, name: String)
    case picture(StripPicture)
    case messagePage(MessagePageLink)

    private static let pagePath = #"^/files/tickets/[^/\s()?]+/filed/[^/\s()?]+/[^/\s()?]+\.html?$"#

    /// The home sends the image line of a page as a link with a mark (`server/ios_compatibility/shown_pages.ts`).
    /// Without the mark, a link stays a link.
    static func page(_ url: URL, isImage: Bool, name: String, baseURL: URL, path: String = pagePath) -> Self? {
        guard ArtifactLink.sameServer(url, baseURL), let parts = URLComponents(url: url, resolvingAgainstBaseURL: true),
              isImage ? parts.query == nil : ["shown=named", "shown=unnamed"].contains(parts.query),
              parts.percentEncodedPath.range(of: path, options: [.regularExpression, .caseInsensitive]) != nil else { return nil }
        return .page(address: parts.percentEncodedPath, name: parts.query == "shown=unnamed" ? "" : name)
    }

    private static let holderPagePath = #"^/files/(?:chief|managers/[^/\s()?]+)/filed/[^/\s()?]+/[^/\s()?]+\.html?$"#

    /// The home sends an HTML block of a page as a text block with only this link (`server/ios_compatibility/page_html_blocks.ts`).
    static func holderPage(_ text: String, baseURL: URL) -> (address: String, name: String)? {
        guard let (isImage, label, url) = onlyLink(text, baseURL: baseURL), !isImage,
              // The home puts the title in the link as plain text with these three marks escaped.
              case .page(let address, let name)? = page(url, isImage: false, name: label.replacing(/\\([\\\[\]])/) { $0.1 }, baseURL: baseURL, path: holderPagePath)
        else { return nil }
        return (address, name)
    }

    private static func onlyLink(_ line: String, baseURL: URL) -> (isImage: Bool, label: String, url: URL)? {
        guard let match = line.wholeMatch(of: /\s*(!?)\[((?:\\.|[^\\\]]|\](?!\())*)\]\(([^()\s]+)\)\s*/),
              let url = URL(string: String(match.3), relativeTo: baseURL)?.absoluteURL else { return nil }
        return (!match.1.isEmpty, String(match.2), url)
    }

    /// The live page of a message, which stands alone in its paragraph.
    static func messagePage(_ paragraph: String, baseURL: URL) -> Self? {
        guard let (isImage, label, url) = onlyLink(paragraph, baseURL: baseURL), !isImage,
              let file = ConversationFileLink(url, baseURL: baseURL, label: String(InlineMarkdown.render(label, baseURL: nil).characters)) else { return nil }
        return MessagePageLink(file).map { .messagePage($0) }
    }

    /// The picture, film or page of a line that holds nothing else. Only a proposal runs pages.
    init?(line: String, baseURL: URL, pages: Bool) {
        guard let (isImage, label, url) = Self.onlyLink(line, baseURL: baseURL) else { return nil }
        let name = String(InlineMarkdown.render(label, baseURL: nil).characters)
        if pages, let page = Self.page(url, isImage: isImage, name: name, baseURL: baseURL) { self = page }
        else if isImage, let picture = StripPicture(address: url.absoluteString, alt: name, baseURL: baseURL) { self = .picture(picture) }
        else { return nil }
    }
}

enum MarkdownTableColumns {
    static func widths(minimum: [Double], natural: [Double], available: Double) -> [Double] {
        let natural = zip(minimum, natural).map { max($0, $1) }
        let least = minimum.reduce(0, +), most = natural.reduce(0, +)
        if available <= least { return minimum }
        if available >= most { return natural }
        let share = (available - least) / (most - least)
        return zip(minimum, natural).map { $0 + ($1 - $0) * share }
    }
}

struct ArtifactMarkdownDocument {
    let blocks: [ArtifactMarkdownBlock]
    let inline: [Int: AttributedString]
    let tables: [Int: [[AttributedString]]]
    let files: [ConversationFileLink]
    /// What stands between the words of a block shows under the block.
    let under: [Int: [ShownMedia]]

    /// `livePages`: the text is a message of an agent, which can hold live pages.
    init(source: String, baseURL: URL, inPlace: Bool = false, livePages: Bool = false) {
        let parsed = ArtifactMarkdownBlock.parse(source)
        let read = livePages && MessagePageLink.isIn(source) ? parsed.map { block in
            guard block.kind == .paragraph, let page = ShownMedia.messagePage(block.text, baseURL: baseURL) else { return block }
            return .init(id: block.id, kind: .paragraph, text: "", shown: page)
        } : parsed
        blocks = Self.withShownLines(read, baseURL: baseURL, pages: inPlace)
        var inline: [Int: AttributedString] = [:]
        var tables: [Int: [[AttributedString]]] = [:]
        var prose: [AttributedString] = []
        var under: [Int: [ShownMedia]] = [:]
        /// A page runs only in a proposal. In other text its image line opens it.
        func words(_ text: AttributedString) -> AttributedString {
            var text = text
            for run in text.runs where !inPlace && run.link == nil {
                guard let page = run.imageURL, ["html", "htm"].contains(page.pathExtension.lowercased()) else { continue }
                text[run.range].link = page
            }
            return text
        }
        for block in blocks where block.kind != .code && block.kind != .rule && block.shown == nil {
            let before = prose.count
            defer { under[block.id] = ArtifactInlineMedia.shown(in: Array(prose[before...]), baseURL: baseURL, pages: inPlace) }
            if let rows = block.tableRows {
                let cells = rows.map { $0.map { words(InlineMarkdown.render($0, baseURL: baseURL)) } }
                tables[block.id] = cells; prose += cells.joined()
            } else {
                let text = words(block.inlineText(baseURL: baseURL))
                inline[block.id] = text; prose.append(text)
            }
        }
        self.inline = inline
        self.tables = tables
        self.under = under
        files = ArtifactInlineMedia.files(in: prose, baseURL: baseURL)
    }

    /// Each line of a paragraph that is only a picture, film or page becomes its own block.
    private static func withShownLines(_ parsed: [ArtifactMarkdownBlock], baseURL: URL, pages: Bool) -> [ArtifactMarkdownBlock] {
        var blocks: [ArtifactMarkdownBlock] = []
        func add(_ kind: ArtifactMarkdownBlock.Kind, _ text: String, chart: ArtifactChart? = nil, shown: ShownMedia? = nil) {
            blocks.append(.init(id: blocks.count, kind: kind, text: text, chart: chart, shown: shown))
        }
        for block in parsed {
            guard block.kind == .paragraph, block.text.contains("]("), block.tableRows == nil else {
                add(block.kind, block.text, chart: block.chart, shown: block.shown)
                continue
            }
            var words: [String] = []
            func flush() { if !words.isEmpty { add(.paragraph, words.joined(separator: "\n")); words = [] } }
            for line in block.text.components(separatedBy: "\n") {
                if let shown = ShownMedia(line: line, baseURL: baseURL, pages: pages) { flush(); add(.paragraph, "", shown: shown) }
                else { words.append(line) }
            }
            flush()
        }
        return blocks
    }
}

/// The same checks as web/src/lib/markdown/charts/validation.ts.
struct ArtifactChart: Equatable, Sendable {
    struct Series: Equatable, Sendable {
        let key: String
        let name: String
    }
    let block: PageJSON
    let series: [Series]
    let data: [PageChartDatum]

    var isLine: Bool { block.kind == "line" }
    var stacked: Bool { block["stacked"].bool == true }
    var title: String { block["title"].string ?? "Reading" }
    func reading(_ value: Double?) -> String {
        value == nil ? "No reading" : PageChartPresentation.format(block, value)
    }
    func tick(_ value: Double) -> String { PageChartPresentation.axisTick(block, value) }

    init?(source: String) {
        guard let json = try? JSONDecoder().decode(PageJSON.self, from: Data(source.utf8)),
              Self.isValid(json), case .object(var spec) = json else { return nil }
        let authored = spec["series"]?.array ?? []
        let keyed = authored.enumerated().map { index, item in item.setting("key", .string(index == 0 ? "actual" : "inline-\(index)")) }
        spec["series"] = .array(keyed)
        spec["type"] = .string("chart"); spec["id"] = .string("chat-chart"); spec["placement"] = .string("primary")
        block = .object(spec)
        series = keyed.map { Series(key: $0["key"].text, name: $0["name"].text) }
        data = PageChartPresentation.data(block, values: [], range: "all")
    }

    /// Readings stay within ±(2^53 − 1), so spans and stacked totals cannot overflow.
    private static let readingBound = 9_007_199_254_740_991.0

    private static func isValid(_ json: PageJSON) -> Bool {
        func only(_ object: [String: PageJSON], _ keys: Set<String>) -> Bool { Set(object.keys).isSubset(of: keys) }
        func optionalText(_ value: PageJSON?) -> Bool { value == nil || value?.string != nil }
        guard case .object(let spec) = json, only(spec, ["kind", "title", "unit", "format", "stacked", "series"]),
              let kind = spec["kind"]?.string, kind == "bar" || kind == "line",
              optionalText(spec["title"]), optionalText(spec["unit"]) else { return false }
        if let stacked = spec["stacked"], stacked.bool == nil || kind != "bar" { return false }
        if let format = spec["format"] {
            guard case .object(let options) = format, only(options, ["prefix", "suffix", "decimals"]),
                  optionalText(options["prefix"]), optionalText(options["suffix"]) else { return false }
            if let decimals = options["decimals"] {
                guard case .number(let places) = decimals, places.rounded() == places, (0...20).contains(places) else { return false }
            }
        }
        guard case .array(let series)? = spec["series"], !series.isEmpty else { return false }
        return series.allSatisfy { item in
            guard case .object(let line) = item, only(line, ["name", "points"]), line["name"]?.string != nil,
                  case .array(let points)? = line["points"], !points.isEmpty else { return false }
            // Labels are compared by scalars, as the web's Set compares strings, not by canonical
            // equivalence.
            var labels = Set<[Unicode.Scalar]>()
            return points.allSatisfy { item in
                guard case .object(let point) = item, only(point, ["label", "value"]),
                      let label = point["label"]?.string, labels.insert(Array(label.unicodeScalars)).inserted, let value = point["value"] else { return false }
                if case .number(let reading) = value { return reading.isFinite && abs(reading) <= readingBound }
                return value == .null
            }
        }
    }
}

enum ArtifactInlineMedia {
    static func isPhoto(_ target: ArtifactTarget) -> Bool {
        target.kind.isPicture
    }

    static func isVideo(_ target: ArtifactTarget) -> Bool {
        target.kind == .video
    }

    /// Code and charts never reach here, so literal text cannot load a photo.
    static func files(in prose: [AttributedString], baseURL: URL) -> [ConversationFileLink] {
        var seen = Set<String>()
        return prose.flatMap(links).compactMap { ConversationFileLink($0.url, baseURL: baseURL, label: $0.label) }.filter { seen.insert($0.id).inserted }
    }

    /// Only an image shows here. A link to a picture stays a link.
    static func shown(in prose: [AttributedString], baseURL: URL, pages: Bool) -> [ShownMedia] {
        var seen = Set<String>()
        return prose.flatMap(links).compactMap { link in
            if let page = ShownMedia.page(link.url, isImage: link.isImage, name: link.label, baseURL: baseURL) { return pages ? page : nil }
            guard link.isImage, var picture = StripPicture(address: link.url.absoluteString, alt: link.label, baseURL: baseURL),
                  seen.insert(picture.key).inserted else { return nil }
            // The words above it already hold its name.
            picture.caption = ""
            return .picture(picture)
        }
    }

    private static func links(_ rich: AttributedString) -> [(url: URL, isImage: Bool, label: String)] {
        var links: [(url: URL, isImage: Bool, label: String)] = []
        var last: URL?
        for run in rich.runs {
            let url = run.link ?? run.imageURL, label = String(rich[run.range].characters)
            defer { last = url }
            guard let url else { continue }
            if url == last { links[links.count - 1].label += label } else { links.append((url, run.link == nil, label)) }
        }
        return links
    }
}
