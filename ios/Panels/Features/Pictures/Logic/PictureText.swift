import Foundation

/// Takes the pictures and films out of a Markdown text, as `web/src/lib/pictureText.ts` does. Where one
/// stood between words, the words keep a link to it: on its name if the words just before say it, and in
/// its place if they do not.
struct PictureText {
    struct Written: Equatable { let start: Int, end: Int, alt: String, address: String, isLinked: Bool }
    typealias Span = Range<Int>
    private struct Lifted { let at: Written, name: String, label: String }

    static func hasPicture(_ source: String) -> Bool { source.contains("![") }

    /// `picture` gives the item for an address, or nil for an address that is no picture.
    static func lift<Item>(_ source: String, wordsBefore: Bool = false, wordsAfter: Bool = false, firstPlace: Int = 0,
                           picture: (_ address: String, _ alt: String) -> Item?, unnamed: (Item, Int) -> String) -> (text: String, items: [Item]) {
        guard hasPicture(source) else { return (source, []) }
        let text = Array(source.replacingOccurrences(of: "\r\n", with: "\n"))
        var scan = Scan(text)
        scan.run()

        var items: [Item] = [], lifted: [Lifted] = []
        for each in scan.written {
            guard let found = picture(each.address, each.alt) else { continue }
            items.append(found)
            let name = each.alt.trimmingCharacters(in: .whitespacesAndNewlines)
            let label = name.replacing(/[\\\[\]]/) { "\\" + $0.output }
            lifted.append(.init(at: each, name: name, label: label.isEmpty ? unnamed(found, firstPlace + items.count) : label))
        }
        guard !items.isEmpty else { return (source, []) }

        func link(_ label: String, _ address: String) -> String { "[\(label)](<\(address)>)" }
        func isBlank(_ span: Span) -> Bool { text[span].allSatisfy(\.isWhitespace) }
        var edits: [(span: Span, text: String)] = []
        var own: [(line: Span, pictures: [Lifted])] = []
        for each in lifted {
            let from = (text[..<each.at.start].lastIndex(of: "\n") ?? -1) + 1
            let line = from..<(text[each.at.end...].firstIndex(of: "\n") ?? text.count)
            if let same = own.firstIndex(where: { each.at.start >= $0.line.lowerBound && each.at.end <= $0.line.upperBound }) {
                own[same].pictures.append(each)
                continue
            }
            var at = line.lowerBound, onlyPictures = true
            for other in lifted where other.at.start >= line.lowerBound && other.at.end <= line.upperBound {
                onlyPictures = onlyPictures && isBlank(at..<other.at.start)
                at = other.at.end
            }
            onlyPictures = onlyPictures && isBlank(at..<line.upperBound)
            if onlyPictures, let before = own.last, isBlank(before.line.upperBound..<line.lowerBound) {
                own[own.count - 1] = (before.line.lowerBound..<line.upperBound, before.pictures + [each])
            } else if onlyPictures { own.append((line, [each])) }
            else { edits.append((each.at.start..<each.at.end, each.at.isLinked ? each.label : link(each.label, each.at.address))) }
        }
        // A line inside a sentence, a list or a table took its link above. Each of these holds pictures only.
        func hasWords(_ span: Span) -> Bool {
            span.contains { at in !text[at].isWhitespace && !own.contains { $0.line.contains(at) } }
        }
        for (line, pictures) in own {
            let end = (text[..<line.lowerBound].lastIndex { !$0.isWhitespace } ?? -1) + 1
            var paragraph = end
            while paragraph > 0, !(text[paragraph - 1] == "\n" && paragraph > 1 && text[paragraph - 2] == "\n") { paragraph -= 1 }
            let between = (wordsBefore || hasWords(0..<line.lowerBound)) && (wordsAfter || hasWords(line.upperBound..<text.count))
            var links: [String] = []
            for each in pictures {
                if let named = lastName(text, scan.plain, each.name, paragraph..<end), !edits.contains(where: { $0.span.overlaps(named) }) {
                    edits.append((named, link(String(text[named]), each.at.address)))
                } else if between { links.append(link(each.label, each.at.address)) }
            }
            var after = line.upperBound, at = after
            while at < text.count, text[at].isWhitespace { at += 1; if text[at - 1] == "\n" { after = at } }
            edits.append((end..<after, links.isEmpty ? "\n\n" : "\n\n" + links.joined(separator: " · ") + "\n\n"))
        }
        var result = text
        for edit in edits.sorted(by: { $0.span.lowerBound > $1.span.lowerBound }) { result.replaceSubrange(edit.span, with: Array(edit.text)) }
        guard result.contains(where: { !$0.isWhitespace }) else { return ("", items) }
        return (String(result).replacing(/^(?:[ \t]*\n)+/, with: "").replacing(/(?:\n[ \t]*)+$/, with: ""), items)
    }

    /// Where the words name the picture last, as whole words.
    private static func lastName(_ text: [Character], _ plain: [Span], _ name: String, _ inside: Span) -> Span? {
        let name = Array(name.lowercased())
        guard !name.isEmpty else { return nil }
        func isWord(_ at: Int, _ span: Span) -> Bool { span.contains(at) && (text[at].isLetter || text[at].isNumber) }
        for span in plain.reversed() where span.lowerBound >= inside.lowerBound && span.upperBound <= inside.upperBound && span.count >= name.count {
            for at in stride(from: span.upperBound - name.count, through: span.lowerBound, by: -1) {
                let end = at + name.count
                guard zip(name, text[at..<end]).allSatisfy({ String($0) == $1.lowercased() }) else { continue }
                if !isWord(at - 1, span), !isWord(end, span) { return at..<end }
            }
        }
        return nil
    }

    /// Finds the pictures and the plain words. It knows the parts of Markdown that can hide either:
    /// code, links and escaped marks.
    private struct Scan {
        let text: [Character]
        var written: [Written] = []
        var plain: [Span] = []
        init(_ text: [Character]) { self.text = text }

        mutating func run() {
            var at = 0, words = 0
            func closed(_ plain: inout [Span], _ end: Int) { if end > words { plain.append(words..<end) } }
            while at < text.count {
                if at == 0 || text[at - 1] == "\n" {
                    if let end = fence(at) { closed(&plain, at); at = end; words = at; continue }
                    // A blank line ends a paragraph, and a name never goes over it.
                    if text[at] == "\n" { closed(&plain, at); at += 1; words = at; continue }
                }
                switch text[at] {
                case "\\": at = min(at + 2, text.count)
                case "`":
                    guard let end = code(at) else { at = runEnd(at); continue }
                    closed(&plain, at); at = end; words = at
                case "!" where at + 1 < text.count && text[at + 1] == "[":
                    guard let end = picture(at, isLinked: false) else { at += 2; continue }
                    closed(&plain, at); at = end; words = at
                case "[":
                    guard let link = reference(at) else { at += 1; continue }
                    closed(&plain, at)
                    var inner = link.label.lowerBound
                    while inner < link.label.upperBound {
                        if text[inner] == "!", let end = picture(inner, isLinked: true) { inner = end } else { inner += 1 }
                    }
                    at = link.end; words = at
                case "h" where starts("http://", at) || starts("https://", at):
                    closed(&plain, at)
                    while at < text.count, !text[at].isWhitespace { at += 1 }
                    words = at
                default: at += 1
                }
            }
            closed(&plain, at)
        }

        private func starts(_ word: String, _ at: Int) -> Bool { text[at...].starts(with: word) }
        private func runEnd(_ at: Int) -> Int { text[at...].firstIndex { $0 != text[at] } ?? text.count }

        private func fence(_ start: Int) -> Int? {
            func open(_ line: Int) -> (mark: Character, count: Int, rest: Int)? {
                var at = line
                while at < text.count, text[at] == " " || text[at] == "\t" { at += 1 }
                guard at < text.count, text[at] == "`" || text[at] == "~" else { return nil }
                let end = runEnd(at)
                return end - at >= 3 ? (text[at], end - at, end) : nil
            }
            func lineEnd(_ at: Int) -> Int { text[at...].firstIndex(of: "\n").map { $0 + 1 } ?? text.count }
            guard let first = open(start) else { return nil }
            var line = lineEnd(start)
            if first.mark == "`", text[first.rest..<line].contains("`") { return nil }
            while line < text.count {
                let next = lineEnd(line)
                if let close = open(line), close.mark == first.mark, close.count >= first.count, text[close.rest..<next].allSatisfy(\.isWhitespace) { return next }
                line = next
            }
            return text.count
        }

        private func code(_ start: Int) -> Int? {
            let open = runEnd(start)
            var at = open
            while at < text.count {
                if text[at] == "\n", at + 1 < text.count, text[at + 1] == "\n" { return nil }
                guard text[at] == "`" else { at += 1; continue }
                let end = runEnd(at)
                if end - at == open - start { return end }
                at = end
            }
            return nil
        }

        private mutating func picture(_ at: Int, isLinked: Bool) -> Int? {
            guard at + 1 < text.count, text[at + 1] == "[", let found = reference(at + 1) else { return nil }
            let alt = String(InlineMarkdown.render(String(text[found.label]), baseURL: nil).characters)
            written.append(.init(start: at, end: found.end, alt: alt, address: found.address, isLinked: isLinked))
            return found.end
        }

        /// `[label](address "title")`
        private func reference(_ start: Int) -> (label: Span, address: String, end: Int)? {
            var at = start + 1, depth = 1
            while at < text.count {
                switch text[at] {
                case "\\": at += 1
                case "[": depth += 1
                case "]": depth -= 1
                case "\n" where at + 1 < text.count && text[at + 1] == "\n": return nil
                default: break
                }
                if depth == 0 { break }
                at += 1
            }
            guard depth == 0, at + 1 < text.count, text[at + 1] == "(" else { return nil }
            let label = start + 1..<at
            at += 2
            func skipSpace() { while at < text.count, text[at].isWhitespace { at += 1 } }
            skipSpace()
            guard at < text.count else { return nil }
            var address = ""
            if text[at] == "<" {
                guard let end = text[at...].firstIndex(of: ">") else { return nil }
                address = String(text[at + 1..<end]); at = end + 1
            } else {
                var inside = 0
                while at < text.count, !text[at].isWhitespace {
                    if text[at] == "(" { inside += 1 }
                    if text[at] == ")" { if inside == 0 { break }; inside -= 1 }
                    if text[at] == "\\", at + 1 < text.count, text[at + 1].isPunctuation { at += 1 }
                    address.append(text[at]); at += 1
                }
            }
            skipSpace()
            if at < text.count, let close: Character = ["\"": "\"", "'": "'", "(": ")"][text[at]] {
                guard let end = text[(at + 1)...].firstIndex(of: close) else { return nil }
                at = end + 1
                skipSpace()
            }
            guard at < text.count, text[at] == ")", !address.contains("\n") else { return nil }
            return (label, address, at + 1)
        }
    }
}
