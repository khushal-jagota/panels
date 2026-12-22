import Foundation

/// Fills the HTML that an author wrote for a card, as `web/src/lib/proposalCard/design.ts` does.
/// Its marks are the names of the parts: `{{reason}}`, `{{#risk}}…{{/risk}}`, `{{^risk}}…{{/risk}}`
/// and `<part name="demo"></part>`.
struct CardDesign {
    /// The picture at an address, in a form that a sealed page can show.
    let picture: (String) -> String
    /// A part in its standard look, as HTML.
    let part: (ProposalPart, PageJSON) -> String

    func fill(_ html: String, card: ProposalCard) -> String {
        fill(html, Scope(parts: card.structure, values: card.values, names: [:]))
    }

    private struct Scope {
        let parts: [ProposalPart]
        let values: [String: PageJSON]
        var names: [String: String]
        func part(_ id: String) -> ProposalPart? { parts.first { $0.id == id } }
    }
    private struct Mark { let start: Int, end: Int, sign: String, id: String }

    private static let mark = try! NSRegularExpression(pattern: #"\{\{\s*([#^/]?)\s*([^{}]+?)\s*\}\}"#)
    private static let place = try! NSRegularExpression(pattern: #"<part\s+name=["']?([\w-]+)["']?\s*(?:/>|>\s*</part>)"#)
    private static let anyPlace = try! NSRegularExpression(pattern: #"<part\s[^>]*>(?:\s*</part>)?"#)

    private static func marks(_ text: NSString) -> [Mark] {
        mark.matches(in: text as String, range: NSRange(location: 0, length: text.length)).map {
            Mark(start: $0.range.location, end: $0.range.upperBound, sign: text.substring(with: $0.range(at: 1)), id: text.substring(with: $0.range(at: 2)))
        }
    }
    private static func piece(_ text: NSString, _ start: Int, _ end: Int) -> String {
        text.substring(with: NSRange(location: start, length: end - start))
    }

    private func fill(_ html: String, _ scope: Scope) -> String {
        let text = html as NSString, marks = Self.marks(text)
        var done = "", at = 0
        for (index, open) in marks.enumerated() where open.start >= at && (open.sign == "#" || open.sign == "^") {
            var depth = 1
            let close = marks[(index + 1)...].first { inner in
                if inner.id == open.id, !inner.sign.isEmpty { depth += inner.sign == "/" ? -1 : 1 }
                return depth == 0
            }
            guard let close else { continue }
            done += fillLeaf(Self.piece(text, at, open.start), scope)
            done += section(Self.piece(text, open.end, close.start), open.id, filled: open.sign == "#", scope)
            at = close.end
        }
        return done + fillLeaf(Self.piece(text, at, text.length), scope)
    }

    private func section(_ inside: String, _ id: String, filled: Bool, _ scope: Scope) -> String {
        let value = scope.values[id]
        guard filled == (value != nil || scope.names[id]?.isEmpty == false) else { return "" }
        guard filled, let part = scope.part(id), let value, case .array(let entries) = value else { return fill(inside, scope) }
        func each(_ names: [String: String], _ at: Int) -> String {
            var inner = scope
            inner.names.merge(names) { _, new in new }
            inner.names["number"] = String(at + 1)
            return fill(inside, inner)
        }
        return entries.enumerated().map { at, entry in
            switch part.kind {
            case .images: each(["file": picture(entry["address"].text), "caption": entry["caption"].text], at)
            case .table:
                each(Dictionary((part.columns ?? []).enumerated().map { cell, name in
                    (name, cell < entry.array.count ? entry.array[cell].text : "")
                }, uniquingKeysWith: { _, last in last }), at)
            default:
                fill(inside, Scope(parts: part.parts ?? [], values: value.cardItems[at], names: ["number": String(at + 1)]))
            }
        }.joined()
    }

    private func fillLeaf(_ html: String, _ scope: Scope) -> String {
        let text = html as NSString
        var done = "", at = 0
        for match in Self.anyPlace.matches(in: html, range: NSRange(location: 0, length: text.length)) {
            done += fillMarks(Self.piece(text, at, match.range.location), scope)
            let tag = text.substring(with: match.range)
            if let name = Self.place.firstMatch(in: tag, range: NSRange(location: 0, length: match.range.length)) {
                let id = (tag as NSString).substring(with: name.range(at: 1))
                if let found = scope.part(id), let value = scope.values[id] { done += part(found, value) }
            } else { done += fillMarks(tag, scope) }
            at = match.range.upperBound
        }
        return done + fillMarks(Self.piece(text, at, text.length), scope)
    }

    private func fillMarks(_ html: String, _ scope: Scope) -> String {
        let text = html as NSString
        var done = "", at = 0
        for mark in Self.marks(text) {
            done += Self.piece(text, at, mark.start)
            if let name = scope.names[mark.id] { done += escapedHTML(name) }
            else if let part = scope.part(mark.id), let value = scope.values[mark.id] { done += escapedHTML(Self.plain(part, value)) }
            at = mark.end
        }
        return done + Self.piece(text, at, text.length)
    }

    private static func plain(_ part: ProposalPart, _ value: PageJSON) -> String {
        if let text = value.string {
            let number = CardNumber(part, text)
            return part.kind == .number ? [number.text, number.unit].filter { !$0.isEmpty }.joined(separator: " ") : text
        }
        return part.kind == .images ? value.cardImages.map(\.caption).joined(separator: ", ") : value["name"].text
    }
}

func escapedHTML(_ text: String) -> String {
    text.replacing("&", with: "&amp;").replacing("<", with: "&lt;").replacing(">", with: "&gt;")
        .replacing("\"", with: "&quot;").replacing("'", with: "&#39;")
}
