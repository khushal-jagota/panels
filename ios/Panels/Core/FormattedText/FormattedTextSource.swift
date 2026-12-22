import Foundation

/// How a piece of text looks. `html` is source that the reader passes through.
struct FormattedMarks: Hashable, Sendable {
    var bold = false, italic = false, strike = false, code = false, html = false
    /// An address, or `ownText` for an address that is written out in the text itself.
    var link: String?
    var image: String?
    static let ownText = ""
    /// Its source has signs around the text, so nothing can move out of it.
    var isSealed: Bool { code || html || link != nil || image != nil }
}

struct FormattedRun: Equatable, Sendable {
    var text: String
    var marks = FormattedMarks()
}

/// One paragraph, heading or list row of the source. Its identity follows the text while a
/// person edits, so an untouched block can give back its own source byte for byte.
final class FormattedBlock: NSObject, Sendable {
    enum Kind: Equatable, Sendable {
        case paragraph, heading, bullet, number, quote, code
        /// A table, raw HTML or another form that the editor shows and does not change.
        case fixed
    }
    let kind: Kind
    /// The signs before the text, for a block that is written again.
    let prefix: String
    let depth: Int
    let source: String
    /// The line ends up to the next block.
    let after: String
    let runs: [FormattedRun]
    let index: Int
    /// The block that List changed into this one.
    let origin: FormattedBlock?

    init(_ kind: Kind, prefix: String = "", depth: Int = 0, source: String = "", after: String = "",
         runs: [FormattedRun] = [], index: Int = -1, origin: FormattedBlock? = nil) {
        self.kind = kind; self.prefix = prefix; self.depth = depth; self.source = source
        self.after = after; self.runs = runs; self.index = index; self.origin = origin
    }
    var isRow: Bool { kind == .bullet || kind == .number }
}

/// Reads Markdown into blocks and writes edited blocks back. No screen code.
enum FormattedTextSource {
    struct Shown { var runs: [FormattedRun]; var block: FormattedBlock? }
    struct Text {
        /// The hidden header of a skill, then any empty lines before the first block.
        let header: String, lead: String
        let blocks: [FormattedBlock]
    }
    /// A line end inside one block, as the text view shows it.
    static let lineBreak = "\u{2028}"

    private static let rule = #"^\s*([-*_])(\s*\1){2,}\s*$"#

    /// The HTML that ends a paragraph. Another tag at the start of a line goes on with it.
    private static let blockTag = #"(?i)^\s*<([!?]|/?(address|article|aside|base|basefont|blockquote|body|caption|center|col|colgroup|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|frame|frameset|h[1-6]|head|header|hr|html|iframe|legend|li|link|main|menu|menuitem|nav|noframes|ol|optgroup|option|p|param|pre|script|search|section|style|summary|table|tbody|td|textarea|tfoot|th|thead|title|tr|track|ul)(\s|/?>|$))"#
    private static let address = #"(?<![A-Za-z0-9])(https?://(?=[A-Za-z0-9])|www\.)[^\s<`]+"#

    // MARK: Read

    static func read(_ source: String) -> Text {
        let (header, body) = splitHeader(source)
        let lines = splitLines(body)
        let labels = lines.compactMap { match($0.text, #"^ {0,3}\[(\\.|[^\]\\])+\]:"#).map { String($0.drop { $0 == " " }.dropLast()).lowercased() } }
        var lead = "", blocks: [FormattedBlock] = [], at = 0
        var columns: [Int] = [] // where the text of each open list row starts
        while at < lines.count {
            let first = lines[at]
            if first.isBlank { lead += first.whole; at += 1; continue }
            let start = at
            at += 1
            func take(while more: (Line) -> Bool) { while at < lines.count, more(lines[at]) { at += 1 } }

            let column = indent(first.text)
            var isRow = false
            let base = columns.last { $0 <= column } ?? 0
            var kind = FormattedBlock.Kind.paragraph, prefix = String(first.text.prefix { $0 == " " || $0 == "\t" })
            var runs: [FormattedRun]?, depth = columns.filter { $0 <= column }.count
            if column >= base + 4 {
                kind = .fixed // Markdown reads this as code.
                take { !$0.isBlank && indent($0.text) >= base + 4 }
            } else if let fence = match(first.text, #"^[ \t]*(`{3,}(?=[^`]*$)|~{3,})"#).map(trim) {
                kind = prefix.isEmpty ? .code : .fixed
                take { !isFence($0.text, closing: fence) }
                let closed = at < lines.count
                if closed { at += 1 }
                if kind == .code {
                    let words = lines[(start + 1)..<(closed ? at - 1 : at)].map(\.text).joined(separator: lineBreak)
                    runs = words.isEmpty ? [] : [.init(text: words)]
                }
            } else if match(first.text, #"^\s*(\||<(?![a-zA-Z0-9+.-]+[:@])[a-zA-Z/!?]|\[(\\.|[^\]\\])+\]:)"#) != nil {
                kind = .fixed
                take { !$0.isBlank }
            } else if match(first.text, rule) != nil {
                kind = .fixed
            } else {
                if let found = match(first.text, #"^ {0,3}#{1,6}([ \t]+|$)"#) { prefix = found; kind = .heading }
                else if let found = match(first.text, #"^[ \t]*[-*+]([ \t]+(\[[ xX]\][ \t]+)?|$)"#) { prefix = found; kind = .bullet }
                else if let found = match(first.text, #"^[ \t]*\d{1,9}[.)]([ \t]+(\[[ xX]\][ \t]+)?|$)"#) { prefix = found; kind = .number }
                else if let found = match(first.text, #"^ {0,3}>[ \t]?"#) { prefix = found; kind = .quote }
                isRow = kind == .bullet || kind == .number
                if kind != .heading {
                    take { !$0.isBlank && match($0.text, #"^\s*([-*+]([ \t]|$)|\d{1,9}[.)]([ \t]|$)|#{1,6}([ \t]|$)|>|`{3,}[^`]*$|~{3}|\|)"#) == nil && match($0.text, blockTag) == nil
                        && match($0.text, #"^ {0,3}(=+|-{2,})[ \t]*$"#) == nil && match($0.text, rule) == nil }
                }
                var body = lines[start..<at].map(\.text).joined(separator: "\n")
                if kind == .paragraph, at < lines.count, let line = match(lines[at].text, #"^ {0,3}(=+|-+)[ \t]*$"#) {
                    at += 1; kind = .heading; prefix = line.contains("=") ? "# " : "## " // A heading with a line under it.
                } else { body = String(body.dropFirst(prefix.count)) }
                runs = inline(body)
                let nested = kind != .paragraph && match(body, #"^\s*(#{1,6}[ \t]|>|[-*+][ \t]|\d{1,9}[.)][ \t]|`{3}|~{3}|\||<(?![a-zA-Z0-9+.-]+[:@])[a-zA-Z/!?])"#) != nil
                if nested || !canWrite(body, labels) || kind == .heading && match(body, #"[ \t]#+[ \t]*$"#) != nil { kind = .fixed }
            }
            if isRow {
                columns.removeAll { $0 > column }
                depth = columns.count
                columns.append(indent(first.text, upTo: rowStart(prefix)))
            } else if column == 0 { columns = [] }

            let whole = lines[start..<at].map(\.whole).joined(), end = lines[at - 1].end
            let own = String(String.UnicodeScalarView(whole.unicodeScalars.dropLast(end.unicodeScalars.count)))
            let gap = at
            take(while: \.isBlank)
            blocks.append(.init(kind, prefix: prefix, depth: depth, source: own,
                                after: end + lines[gap..<at].map(\.whole).joined(),
                                runs: kind == .fixed || runs == nil ? [.init(text: lines[start..<gap].map(\.text).joined(separator: lineBreak))] : runs!,
                                index: blocks.count))
        }
        return .init(header: header, lead: lead, blocks: lockQuotes(blocks))
    }

    /// Each line of a quote is its own block. A quote stays as it is if a link, bold text or
    /// code goes on in its next line, because one line alone does not show that.
    private static func lockQuotes(_ blocks: [FormattedBlock]) -> [FormattedBlock] {
        func body(_ block: FormattedBlock) -> String? { match(block.source, #"^ {0,3}>[ \t]?"#).map { String(block.source.dropFirst($0.count)) } }
        func words(_ text: String) -> [Substring] { text.split(whereSeparator: \.isWhitespace) }
        var out = blocks, start = 0
        while start < blocks.count {
            var end = start + 1
            guard body(blocks[start]) != nil else { start = end; continue }
            while end < blocks.count, body(blocks[end]) != nil, splitLines(blocks[end - 1].after).count == 1 { end += 1 }
            let bodies = blocks[start..<end].compactMap(body).map { splitLines($0).map(\.text).joined(separator: "\n") }
            if end > start + 1, bodies.contains(where: { match($0, #"^\s*(`{3}|~{3})"#) != nil })
                || words(inline(bodies.joined(separator: "\n")).map(\.text).joined()) != bodies.flatMap({ words(inline($0).map(\.text).joined()) }) {
                for index in start..<end where blocks[index].kind != .fixed {
                    let block = blocks[index]
                    out[index] = .init(.fixed, prefix: block.prefix, depth: block.depth, source: block.source, after: block.after,
                                       runs: [.init(text: splitLines(block.source).map(\.text).joined(separator: lineBreak))], index: index)
                }
            }
            start = end
        }
        return out
    }

    /// The copies of its own header at the start of a skill's text, with the empty lines
    /// around them. The rule of `web/src/lib/settings/skillFrontmatter.ts`.
    static func splitHeader(_ source: String) -> (header: String, body: String) {
        let lines = splitLines(source)
        var at = 0, found = 0
        while true {
            while at < lines.count, lines[at].isBlank { at += 1 }
            guard at < lines.count, trim(lines[at].text) == "---",
                  let key = lines[(at + 1)...].firstIndex(where: { !$0.isBlank }),
                  match(lines[key].text, #"^[A-Za-z_][\w-]*[ \t]*:"#) != nil,
                  let end = lines[(key + 1)...].firstIndex(where: { trim($0.text) == "---" }) else { break }
            at = end + 1; found = at
        }
        // Empty lines without a header stay with the text, which keeps them as its lead.
        if found > 0 { while found < lines.count, lines[found].isBlank { found += 1 } }
        return (lines[..<found].map(\.whole).joined(), lines[found...].map(\.whole).joined())
    }

    /// The text of one block, with a space for each line end that Markdown does not show.
    static func inline(_ source: String) -> [FormattedRun] {
        // Markdown does not know the line break as a space, so bold text next to one is not bold.
        // An address ends only at a normal space, so one stands before it.
        let space = ["\u{205F}", "\u{2000}", "\u{2001}"].first { !source.contains($0) } ?? lineBreak
        let text = source
            .replacingOccurrences(of: #"(\\|[ \t]{2,})\n[ \t]*"#, with: " " + space, options: .regularExpression)
            .replacingOccurrences(of: #"[ \t]*\n[ \t]*"#, with: " ", options: .regularExpression)
        guard let parsed = try? AttributedString(markdown: text, options: .init(
            allowsExtendedAttributes: false, interpretedSyntax: .inlineOnlyPreservingWhitespace)) else { return [.init(text: text.replacingOccurrences(of: " " + space, with: lineBreak))] }
        var runs: [FormattedRun] = []
        for run in parsed.runs {
            let look = run.inlinePresentationIntent ?? [], words = String(parsed[run.range].characters).replacingOccurrences(of: " " + space, with: lineBreak)
            var link = run.link?.absoluteString
            if let address = link, address == words || address.removingPercentEncoding == words || address == "mailto:" + words || address == "http://" + words { link = FormattedMarks.ownText }
            append(.init(text: words, marks: .init(
                bold: look.contains(.stronglyEmphasized), italic: look.contains(.emphasized),
                strike: look.contains(.strikethrough), code: look.contains(.code), html: look.contains(.inlineHTML),
                link: link, image: run.imageURL?.absoluteString)), to: &runs)
        }
        return runs
    }

    static func append(_ run: FormattedRun, to runs: inout [FormattedRun]) {
        guard !run.text.isEmpty else { return }
        if let last = runs.last, last.marks == run.marks { runs[runs.count - 1].text += run.text } else { runs.append(run) }
    }

    // MARK: Write

    /// A block that shows what it showed at first gives back its own source.
    static func write(_ shown: [Shown], as text: Text) -> String {
        var parts: [Shown] = []
        for part in shown {
            // An empty paragraph goes away, unless the source has it.
            if part.runs.allSatisfy({ isBlank($0.text) }) {
                guard let block = part.block, block.index >= 0, part.runs == block.runs, parts.last?.block !== block else { continue }
            }
            // Lines pasted into a block of code stay one block.
            if let last = parts.last, part.block?.kind == .code, last.block === part.block {
                parts[parts.count - 1].runs = [.init(text: (last.runs + [.init(text: lineBreak)] + part.runs).map(\.text).joined())]
            } else { parts.append(part) }
        }
        guard !parts.isEmpty else { return text.header }
        // After a split, the part that still shows the full text keeps the source.
        var keepers: [FormattedBlock: Int] = [:]
        for (index, part) in parts.enumerated() {
            guard let block = part.block else { continue }
            if let first = keepers[block], parts[first].runs == block.runs || part.runs != block.runs { continue }
            keepers[block] = index
        }
        let lineEnd = (text.header + text.lead + text.blocks.map { $0.source + $0.after }.joined()).first(where: \.isNewline).map(String.init) ?? "\n"
        var out = text.header + text.lead, number = 0
        if !out.isEmpty, out.last?.isNewline == false { out += lineEnd }
        // Where the text of each open row starts, and if its signs are new.
        var columns: [(start: Int, isNew: Bool)] = []
        for (index, part) in parts.enumerated() {
            let block = part.block, before = index > 0 ? parts[index - 1].block : nil
            if index > 0 { out += gap(before, block, lineEnd) }
            guard let block else { out += write(part.runs); columns = []; continue }
            let isKeeper = keepers[block] == index
            number = before === block ? number + 1 : Int(block.prefix.filter(\.isNumber)) ?? 0
            // A new row of a list counts on, and starts without a check mark.
            var prefix = isKeeper ? block.prefix : block.prefix
                .replacingOccurrences(of: #"\d+"#, with: "\(number)", options: .regularExpression)
                .replacingOccurrences(of: #"\[[xX]\]"#, with: "[ ]", options: .regularExpression)
            var own = isKeeper && block.index >= 0 && part.runs == block.runs ? block.source : nil
            var column = indent(prefix)
            if block.depth > 0, columns.count >= block.depth, columns[block.depth - 1].isNew, columns[block.depth - 1].start > column {
                // The row above it has a longer number now, so its rows move to the right.
                let step = String(repeating: " ", count: columns[block.depth - 1].start - column)
                prefix = step + prefix
                own = (block.kind == .fixed ? block.source : own).map { splitLines($0).map { ($0.isBlank ? "" : step) + $0.whole }.joined() }
                column += step.count
            }
            columns.removeAll { $0.start > column }
            if column >= (columns.last?.start ?? 0) + 4, block.kind != .fixed {
                // The row above it went away. With the old space, Markdown would read it as code.
                let step = String(repeating: " ", count: columns.last?.start ?? 0), spaces = prefix.prefix { $0 == " " || $0 == "\t" }.count
                prefix = step + prefix.dropFirst(spaces)
                own = own.map { step + $0.dropFirst(spaces) }
            }
            if block.isRow { columns.append((indent(prefix, upTo: rowStart(prefix)), !isKeeper || prefix != block.prefix)) } else if column == 0 { columns = [] }
            if let own { out += own; continue }
            switch block.kind {
            case .fixed: out += block.source
            case .code: out += writeCode(part.runs, block)
            case .heading:
                out += (prefix.last?.isWhitespace == false ? prefix + " " : prefix) + write(part.runs.map { .init(text: $0.text.replacingOccurrences(of: lineBreak, with: " "), marks: $0.marks) })
            default:
                let step = String(repeating: " ", count: block.isRow ? prefix.count : 0)
                out += (prefix.last?.isWhitespace == false && block.kind != .quote ? prefix + " " : prefix)
                    + write(part.runs).replacingOccurrences(of: "\n", with: lineEnd + step)
            }
        }
        return out + (text.blocks.last?.after ?? "")
    }

    /// The line ends between two blocks. Two blocks that were neighbors keep their own.
    private static func gap(_ before: FormattedBlock?, _ next: FormattedBlock?, _ lineEnd: String) -> String {
        let own = before?.after ?? ""
        if let before, let next, before.index >= 0, next.index == before.index + 1 { return own }
        if let before, let next, before.isRow, next.isRow { return next.index > before.index && !own.isEmpty ? own : lineEnd }
        return splitLines(own).count > 1 ? own : lineEnd + lineEnd
    }

    private static func writeCode(_ runs: [FormattedRun], _ block: FormattedBlock) -> String {
        let words = runs.map(\.text).joined(), first = splitLines(block.source)[0], open = first.text, end = first.end.isEmpty ? "\n" : first.end
        var fence = match(open, #"^(`+|~+)"#) ?? "```"
        let info = open.dropFirst(fence.count)
        while words.contains(fence) { fence += String(fence.prefix(1)) }
        return fence + info + end + words.replacingOccurrences(of: lineBreak, with: end) + end + fence
    }

    /// How plain text goes out. An address stays as typed, unless its signs would read as marks.
    private struct Signs { let waves: Bool; var keepsAddresses = true }

    static func write(_ runs: [FormattedRun]) -> String {
        // An address in the text itself is plain text, so that it grows with the letters that a person adds.
        var runs = runs.reduce(into: [FormattedRun]()) { out, run in
            var run = run
            if run.marks.link == FormattedMarks.ownText, match(run.text, #"^(https?://|www\.)"#) != nil { run.marks.link = nil }
            append(run, to: &out)
        }
        while let first = runs.first, !first.marks.isSealed, first.text.first.map({ isSpace($0) }) ?? true {
            if first.text.isEmpty { runs.removeFirst() } else { runs[0].text.removeFirst() }
        }
        let words = runs.map(\.text).joined().replacingOccurrences(of: "[ \\t]*\(lineBreak)[ \\t]*", with: lineBreak, options: .regularExpression)
        let waves = words.filter { $0 == "~" }.count > 1
        let keeps = Signs(waves: waves), escapes = Signs(waves: waves, keepsAddresses: false)
        for signs in [keeps, escapes] {
            let marked = lines(spans(runs, [\.bold, \.italic, \.strike], signs))
            if inline(marked).map(\.text).joined() == words { return marked }
        }
        // Some neighbors have no Markdown form, such as bold code against a letter. The words win.
        let bare = lines(leaves(plain(runs), keeps))
        return inline(bare).map(\.text).joined() == words ? bare : lines(leaves(plain(runs), escapes))
    }

    private static func plain(_ runs: [FormattedRun]) -> [FormattedRun] {
        runs.reduce(into: []) { out, run in
            var run = run
            run.marks.bold = false; run.marks.italic = false; run.marks.strike = false
            append(run, to: &out)
        }
    }

    /// Bold holds italic, italic holds strike, and each one opens and closes around its longest piece.
    private static func spans(_ runs: [FormattedRun], _ marks: [KeyPath<FormattedMarks, Bool>], _ signs: Signs) -> String {
        guard let mark = marks.first else { return leaves(runs, signs) }
        let rest = Array(marks.dropFirst())
        var groups: [[FormattedRun]] = []
        for run in runs {
            if let last = groups.last?.last, last.marks[keyPath: mark] == run.marks[keyPath: mark] { groups[groups.count - 1].append(run) } else { groups.append([run]) }
        }
        var out = ""
        for (index, group) in groups.enumerated() {
            guard group[0].marks[keyPath: mark] else { out += spans(group, rest, signs); continue }
            let left = index > 0 ? groups[index - 1].last?.text.last : nil
            let right = index + 1 < groups.count ? groups[index + 1].first?.text.first : nil
            // Markdown reads a mark only if it touches a word, so spaces go outside it.
            var head = "", core = group, tail = ""
            while let first = core.first, !first.marks.isSealed, let sign = first.text.first,
                  isSpace(sign) || isSign(sign) && (head.last ?? left).map({ isWord($0) }) ?? false {
                head.append(sign); core[0].text.removeFirst(); if core[0].text.isEmpty { core.removeFirst() }
            }
            while let last = core.last, !last.marks.isSealed, let sign = last.text.last,
                  isSpace(sign) || isSign(sign) && (tail.first ?? right).map({ isWord($0) }) ?? false {
                tail.insert(sign, at: tail.startIndex); core[core.count - 1].text.removeLast(); if core[core.count - 1].text.isEmpty { core.removeLast() }
            }
            guard !core.isEmpty else { out += leaves([.init(text: head + tail)], signs); continue }
            let inside = !((head.last ?? left).map { isWord($0) } ?? false) && !((tail.first ?? right).map { isWord($0) } ?? false)
            let sign = mark == \FormattedMarks.bold ? "**" : mark == \FormattedMarks.strike ? "~~" : inside ? "_" : "*"
            out += leaves([.init(text: head)], signs) + sign + spans(core, rest, signs) + sign + leaves([.init(text: tail)], signs)
        }
        return out
    }

    private static func leaves(_ runs: [FormattedRun], _ signs: Signs) -> String {
        runs.reduce(into: "") { out, run in
            guard !run.text.isEmpty else { return }
            var text = run.text
            if run.marks.code {
                var fence = "`"
                while text.contains(fence) { fence += "`" }
                let pad = text.hasPrefix("`") || text.hasSuffix("`") || text.hasPrefix(" ") && text.hasSuffix(" ") && !isBlank(text) ? " " : ""
                text = fence + pad + text + pad + fence
            } else if !run.marks.html, run.marks.link != FormattedMarks.ownText { text = escaped(text, signs, isInLink: run.marks.link != nil || run.marks.image != nil) }
            if let image = run.marks.image { text = "![\(text)](\(address(image)))" }
            if let link = run.marks.link, link != FormattedMarks.ownText { text = "[\(text)](\(address(link)))" }
            if out.hasSuffix("!"), text.hasPrefix("[") { out.removeLast(); out += "\\!" }
            out += text
        }
    }

    private static func address(_ text: String) -> String { match(text, #"[\s()<>]"#) == nil ? text : "<\(text)>" }

    /// Puts a backslash only where Markdown would read a sign. An address that a person typed
    /// is a link in Markdown, and a backslash there is a part of the address.
    private static func escaped(_ text: String, _ signs: Signs, isInLink: Bool) -> String {
        if !isInLink, signs.keepsAddresses, let place = text.range(of: address, options: .regularExpression) {
            return escaped(String(text[..<place.lowerBound]), signs, isInLink: true) + text[place]
                + escaped(String(text[place.upperBound...]), signs, isInLink: false)
        }
        let letters = Array(text)
        var out = ""
        for (index, sign) in letters.enumerated() {
            let next = index + 1 < letters.count ? letters[index + 1] : nil
            let reads = switch sign {
            case "_": !(index > 0 && isWord(letters[index - 1]) && next.map { isWord($0) } == true)
            case "\\", "`", "*", "[", "]": true
            case "<": next.map { $0.isLetter || "/!?".contains($0) } ?? true
            case "~": signs.waves
            case "&": match(String(letters[index...].prefix(34)), #"^&(#\d+|#[xX][0-9a-fA-F]+|[A-Za-z][A-Za-z0-9]*);"#) != nil
            default: false
            }
            if reads { out += "\\" }
            out.append(sign)
        }
        return out
    }

    /// Line ends, and a backslash where a line would start as a heading, a row or a rule.
    private static func lines(_ text: String) -> String {
        var parts = text.components(separatedBy: lineBreak)
        while parts.count > 1, isBlank(parts[parts.count - 1]) { parts.removeLast() }
        // A backslash at the end of an address is a part of it, so two spaces end that line.
        let ends = parts.map { match($0, address + "$") == nil ? "\\\n" : "  \n" }
        let written = parts.map { line in
            let line = String(line.drop { $0 == " " || $0 == "\t" })
            if let digits = match(line, #"^\d{1,9}(?=[.)](\s|$))"#) { return digits + "\\" + line.dropFirst(digits.count) }
            return match(line, #"^(#{1,6}(\s|$)|[-+](\s|$)|-[ -]*$|=+[ \t]*$|>|\|)"#) == nil ? line : "\\" + line
        }
        return zip(written, ends).map { $0 + $1 }.joined().dropLast(ends.last == "  \n" ? 3 : 2).description
    }

    // MARK: Parts

    /// False if a second writing would lose a part of the source, such as the title of a link or a table.
    private static func canWrite(_ body: String, _ labels: [String]) -> Bool {
        let shown = inline(body), small = body.lowercased()
        return match(body, #"(?<!\\)\]\([^)]*\s["'(]"#) == nil && match(body, #"\[\^[^\]]+\]"#) == nil
            && match(body, #"\n[ \t]*:?-+:?[ \t]*\|[ \t:|-]*(\n|$)"#) == nil // A table without bars at its sides.
            && !labels.contains { small.contains($0) }
            // The parser changes some addresses, such as one with "{" or a space.
            && shown.allSatisfy { run in [run.marks.link, run.marks.image].allSatisfy { $0.map { $0 == FormattedMarks.ownText || body.contains($0) } ?? true } }
            && plain(inline(write(shown))) == plain(shown)
    }

    struct Line { let text: String, end: String; var whole: String { text + end }; var isBlank: Bool { FormattedTextSource.isBlank(text) } }

    static func splitLines(_ source: String) -> [Line] {
        var out: [Line] = [], text = String.UnicodeScalarView()
        for sign in source.unicodeScalars {
            guard sign == "\n" else { text.append(sign); continue }
            let isWindows = text.last == "\r"
            if isWindows { text.removeLast() }
            out.append(.init(text: String(text), end: isWindows ? "\r\n" : "\n"))
            text = .init()
        }
        if !text.isEmpty { out.append(.init(text: String(text), end: "")) }
        return out
    }

    static func match(_ text: String, _ pattern: String) -> String? {
        text.range(of: pattern, options: .regularExpression).map { String(text[$0]) }
    }
    private static func trim(_ text: String) -> String { text.trimmingCharacters(in: .whitespaces) }
    static func isBlank(_ text: String) -> Bool { text.allSatisfy(\.isWhitespace) }
    private static func isSpace(_ sign: Character) -> Bool { sign.isWhitespace }
    private static func isSign(_ sign: Character) -> Bool { sign.isPunctuation || sign.isSymbol }
    private static func isWord(_ sign: Character) -> Bool { !isSpace(sign) && !isSign(sign) }
    private static func isFence(_ text: String, closing open: String) -> Bool {
        let line = trim(text)
        return line.count >= open.count && line.allSatisfy { $0 == open.first }
    }
    /// The sign of a row without its check box.
    private static func rowStart(_ prefix: String) -> String {
        prefix.replacingOccurrences(of: #"\[[ xX]\][ \t]+$"#, with: "", options: .regularExpression)
    }
    /// The column of the first letter, or of the end of `upTo`. A tab goes to the next multiple of four.
    private static func indent(_ text: String, upTo prefix: String? = nil) -> Int {
        (prefix ?? String(text.prefix { $0 == " " || $0 == "\t" })).reduce(0) { $1 == "\t" ? ($0 / 4 + 1) * 4 : $0 + 1 }
    }
}
