import Foundation

extension NSAttributedString.Key {
    static let formattedMarks = Self("panels.formatted.marks")
    static let formattedBlock = Self("panels.formatted.block")
}

/// The rules of an edit. The text view changes the letters. Text that a person types, pastes
/// or dictates arrives there without marks, so this gives it the marks and the block around it.
@MainActor final class FormattedTextDocument {
    enum Change: Equatable { case allow, refuse, leaveList, replace(String) }

    private let text: FormattedTextSource.Text
    private struct Arrival { let marks: FormattedMarks, block: FormattedBlock?, end: Int; var split: Int? }
    private var arrival: Arrival?
    /// Bold, pressed with no text selected. It holds for the next text only.
    private var typing: FormattedMarks?
    /// An empty last paragraph has no letter that can hold its block.
    var lastBlock: FormattedBlock?

    init(_ source: String) { text = FormattedTextSource.read(source) }

    func shown() -> NSMutableAttributedString {
        let out = NSMutableAttributedString()
        if let last = text.blocks.last, last.runs.isEmpty { lastBlock = last }
        for (index, block) in text.blocks.enumerated() {
            for run in block.runs { out.append(.init(string: run.text, attributes: attributes(run.marks, block))) }
            if index + 1 < text.blocks.count { out.append(.init(string: "\n", attributes: attributes(.init(), block))) }
        }
        return out
    }

    func source(of shown: NSAttributedString) -> String {
        var parts: [FormattedTextSource.Shown] = []
        for range in paragraphs(in: .init(location: 0, length: shown.length), of: shown) {
            var runs: [FormattedRun] = []
            shown.enumerateAttribute(.formattedMarks, in: contents(range, shown)) { marks, piece, _ in
                FormattedTextSource.append(.init(text: (shown.string as NSString).substring(with: piece),
                                                 marks: marks as? FormattedMarks ?? .init()), to: &runs)
            }
            parts.append(.init(runs: runs, block: block(of: range, in: shown)))
        }
        return FormattedTextSource.write(parts, as: text)
    }

    // MARK: Typing

    /// Before the text view puts `new` in place of `range`.
    func willChange(_ range: NSRange, to new: String, in shown: NSAttributedString) -> Change {
        arrival = nil
        let first = paragraph(at: range.location, in: shown), firstBlock = block(of: first, in: shown)
        var next = firstBlock
        for item in paragraphs(in: range, of: shown) where block(of: item, in: shown)?.kind == .fixed {
            let inside = contents(item, shown)
            if range.length > 0, range.location <= inside.location, NSMaxRange(range) >= NSMaxRange(inside) { if item == first { next = nil }; continue }
            if range.length == 0, new == "\n", range.location == NSMaxRange(inside) { continue }
            // The text before it goes away in full, and it stays as it is.
            if range.length > 0, new.isEmpty, NSMaxRange(range) == item.location, range.location == first.location { continue }
            return .refuse
        }
        if firstBlock?.kind == .code {
            let lines = new.split(omittingEmptySubsequences: false, whereSeparator: \.isNewline).joined(separator: FormattedTextSource.lineBreak)
            if lines != new { return .replace(lines) }
        }
        if new == "\n", range.length == 0, firstBlock?.isRow == true, contents(first, shown).length == 0 { return .leaveList }
        arrival = .init(marks: marks(at: range, in: shown), block: next, end: range.location + (new as NSString).length)
        // The paragraphs after a heading or a table are normal ones. Lines before a heading that stays are headings too.
        let headingStays = range.location == first.location && (range.length == 0 || NSMaxRange(range) < NSMaxRange(contents(first, shown)))
        if let line = new.firstIndex(where: \.isNewline), let kind = firstBlock?.kind, kind == .fixed || kind == .heading && !headingStays {
            arrival?.split = range.location + new[...line].utf16.count
        }
        return .allow
    }

    /// After each change. Returns the paragraphs that need their look again.
    func didChange(_ shown: NSMutableAttributedString) -> [NSRange] {
        let all = NSRange(location: 0, length: shown.length)
        var touched: [NSRange] = []
        shown.enumerateAttribute(.formattedMarks, in: all) { marks, range, _ in if marks == nil { touched.append(range) } }
        for range in touched {
            let here = arrival?.marks ?? marks(at: .init(location: range.location, length: 0), in: shown)
            let block = arrival?.block ?? (arrival == nil ? neighborBlock(of: range, in: shown) : nil)
            shown.setAttributes(attributes(here, block), range: range)
        }
        if let split = arrival?.split, split < shown.length {
            for range in paragraphs(in: .init(location: split, length: max(0, (arrival?.end ?? split) - split)), of: shown) {
                shown.removeAttribute(.formattedBlock, range: range)
                touched.append(range)
            }
        }
        // Two paragraphs that became one follow the first.
        shown.enumerateAttribute(.formattedBlock, in: all) { _, range, _ in
            let whole = paragraph(at: range.location, in: shown)
            if whole.location < range.location { touched.append(whole) }
        }
        var out: [NSRange] = []
        for range in touched.flatMap({ paragraphs(in: $0, of: shown) }).sorted(by: { $0.location < $1.location }) where out.last != range {
            out.append(range)
            guard range.length > 0 else { continue }
            set(block(of: range, in: shown), on: range, in: shown)
        }
        if !endsEmpty(shown) { lastBlock = nil }
        else if let arrival, arrival.end == shown.length { lastBlock = arrival.split == nil ? arrival.block : nil }
        arrival = nil; typing = nil
        return out
    }

    func selectionChanged() { if arrival == nil { typing = nil } }

    // MARK: Bold and List

    func isBold(_ range: NSRange, in shown: NSAttributedString) -> Bool {
        guard range.length > 0 else { return marks(at: range, in: shown).bold }
        var all = true, found = false
        eachBoldPiece(range, in: shown) { marks, _ in found = true; all = all && marks.bold }
        return found && all
    }

    func toggleBold(_ range: NSRange, in shown: NSMutableAttributedString) {
        guard range.length > 0 else { var next = marks(at: range, in: shown); next.bold.toggle(); typing = next; return }
        let bold = !isBold(range, in: shown)
        var pieces: [(FormattedMarks, NSRange)] = []
        eachBoldPiece(range, in: shown) { pieces.append(($0, $1)) }
        for (marks, piece) in pieces {
            var next = marks
            next.bold = bold
            shown.addAttribute(.formattedMarks, value: next, range: piece)
        }
    }

    func isList(_ range: NSRange, in shown: NSAttributedString) -> Bool {
        let blocks = listParagraphs(range, in: shown).map { block(of: $0, in: shown) }
        return !blocks.isEmpty && blocks.allSatisfy { $0?.isRow == true }
    }

    func toggleList(_ range: NSRange, in shown: NSMutableAttributedString) {
        let leaves = isList(range, in: shown)
        for item in listParagraphs(range, in: shown) {
            let old = block(of: item, in: shown)
            let new: FormattedBlock?
            if leaves {
                // Two presses give the first block back, with its source.
                new = old?.origin ?? (old?.index ?? -1 >= 0 ? FormattedBlock(.paragraph, origin: old) : nil)
            } else if old?.isRow == true { continue } else if let origin = old?.origin, origin.isRow { new = origin } else {
                let before = item.location > 0 ? block(of: paragraph(at: item.location - 1, in: shown), in: shown) : nil
                let near = before?.kind == .bullet ? before : nil
                let sign = near.flatMap { FormattedTextSource.match($0.prefix, #"^[ \t]*[-*+][ \t]+"#) } ?? "- "
                new = FormattedBlock(.bullet, prefix: sign, depth: near?.depth ?? 0, origin: old)
            }
            if item.length > 0 { set(new, on: item, in: shown) } else { lastBlock = new }
        }
    }

    // MARK: Parts

    func block(of paragraph: NSRange, in shown: NSAttributedString) -> FormattedBlock? {
        guard paragraph.length > 0 else { return lastBlock }
        // The first letter is bare while an input method writes it, such as Japanese or an accent.
        if shown.attribute(.formattedMarks, at: paragraph.location, effectiveRange: nil) == nil { return neighborBlock(of: paragraph, in: shown) }
        return shown.attribute(.formattedBlock, at: paragraph.location, effectiveRange: nil) as? FormattedBlock
    }

    /// Whole paragraphs, with their line ends. The empty one at the end counts too.
    func paragraphs(in range: NSRange, of shown: NSAttributedString) -> [NSRange] {
        var out = [paragraph(at: range.location, in: shown)]
        while let last = out.last, NSMaxRange(last) <= NSMaxRange(range), NSMaxRange(last) < shown.length || last.length > 0 && endsEmpty(shown) {
            out.append(paragraph(at: NSMaxRange(last), in: shown))
        }
        return out
    }

    func contents(_ paragraph: NSRange, _ shown: NSAttributedString) -> NSRange {
        var end = 0
        (shown.string as NSString).getParagraphStart(nil, end: nil, contentsEnd: &end, for: .init(location: paragraph.location, length: 0))
        return .init(location: paragraph.location, length: end - paragraph.location)
    }

    private func paragraph(at location: Int, in shown: NSAttributedString) -> NSRange {
        (shown.string as NSString).paragraphRange(for: .init(location: min(location, shown.length), length: 0))
    }

    private func endsEmpty(_ shown: NSAttributedString) -> Bool {
        shown.length == 0 || paragraph(at: shown.length, in: shown).length == 0
    }

    private func attributes(_ marks: FormattedMarks, _ block: FormattedBlock?) -> [NSAttributedString.Key: Any] {
        var out: [NSAttributedString.Key: Any] = [.formattedMarks: marks]
        if let block { out[.formattedBlock] = block }
        return out
    }

    private func set(_ block: FormattedBlock?, on range: NSRange, in shown: NSMutableAttributedString) {
        if let block { shown.addAttribute(.formattedBlock, value: block, range: range) }
        else { shown.removeAttribute(.formattedBlock, range: range) }
    }

    /// The marks that new text takes. A link or code grows only from inside.
    private func marks(at range: NSRange, in shown: NSAttributedString) -> FormattedMarks {
        if let typing { return typing }
        let inside = contents(paragraph(at: range.location, in: shown), shown)
        func marks(_ at: Int) -> FormattedMarks? {
            NSLocationInRange(at, inside) ? shown.attribute(.formattedMarks, at: at, effectiveRange: nil) as? FormattedMarks : nil
        }
        if range.length > 0, let old = marks(range.location) { return old }
        let left = marks(range.location - 1), right = marks(range.location)
        guard var out = left ?? right else { return .init() }
        if left != right { out.link = nil; out.image = nil; out.code = false; out.html = false }
        return out
    }

    private func neighborBlock(of range: NSRange, in shown: NSAttributedString) -> FormattedBlock? {
        var found: FormattedBlock?
        shown.enumerateAttribute(.formattedBlock, in: paragraph(at: range.location, in: shown)) { value, _, stop in
            if let block = value as? FormattedBlock { found = block; stop.pointee = true }
        }
        return found ?? (NSMaxRange(range) == shown.length ? lastBlock : nil)
    }

    private func listParagraphs(_ range: NSRange, in shown: NSAttributedString) -> [NSRange] {
        paragraphs(in: selected(range), of: shown).filter { ![.fixed, .code].contains(block(of: $0, in: shown)?.kind) }
    }

    /// A selection that ends at the start of a paragraph does not hold that paragraph.
    private func selected(_ range: NSRange) -> NSRange { range.length > 0 ? .init(location: range.location, length: range.length - 1) : range }

    private func eachBoldPiece(_ range: NSRange, in shown: NSAttributedString, _ body: (FormattedMarks, NSRange) -> Void) {
        for item in paragraphs(in: selected(range), of: shown) where ![.fixed, .code, .heading].contains(block(of: item, in: shown)?.kind) {
            let piece = NSIntersectionRange(contents(item, shown), range)
            guard piece.length > 0 else { continue }
            shown.enumerateAttribute(.formattedMarks, in: piece) { marks, part, _ in body(marks as? FormattedMarks ?? .init(), part) }
        }
    }
}
