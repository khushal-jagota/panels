import Foundation

/// Which part stands where on a card, and in what form. The rules are the ones of
/// `web/src/lib/proposalCard/layout.ts`.
struct DrawnPart: Equatable {
    let part: ProposalPart
    let value: PageJSON
    var form = Form.plain
    /// Nil when the part stands without one.
    var label: String?
    /// The first part, which the reader sees first.
    var lead = false

    enum Form: String { case plain = "", single, strip, grid, stack, cover }
}

enum CardRow: Equatable {
    case part(DrawnPart)
    case facts([DrawnPart])
    case columns([[DrawnPart]])
    case fold(title: String, parts: [DrawnPart])

    /// Parts stand in the order of the layout. The ones that it does not name follow, and a part
    /// without a value takes no place.
    static func rows(_ card: ProposalCard) -> [CardRow] {
        let parts = Dictionary(card.structure.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first })
        let order = card.design?["layout"].array ?? []
        let named = Set(order.flatMap(namedParts))
        let items = order + card.structure.filter { !named.contains($0.id) }.map { .string($0.id) }
        let onlyImages = card.structure.filter { $0.kind == .images }.count == 1
        var first = true, afterChoice = false

        func draw(_ place: PageJSON, inside: Bool) -> DrawnPart? {
            guard let part = parts[partID(place)], let value = card.values[part.id] else { return nil }
            // The text after a leading choice says why, so it leads with it.
            let lead = !inside && ((first && [.text, .choice, .items].contains(part.kind)) || (afterChoice && part.kind == .text))
            afterChoice = first && !inside && part.kind == .choice
            first = false
            let given = place["label"].string.flatMap { $0.isEmpty ? nil : $0 }
            let alone = given == nil && (card.structure.count == 1 || (part.kind == .images && onlyImages && value.array.count == 1))
            let hidden = place["label"].bool == false || lead || alone || part.kind == .file
            let form = place["as"].string.flatMap(DrawnPart.Form.init) ?? standardForm(part, value)
            return DrawnPart(part: part, value: value, form: form, label: hidden ? nil : given ?? part.label, lead: lead)
        }

        var rows: [CardRow] = []
        for item in items {
            if !item["columns"].isNull {
                let columns = item["columns"].array
                    .map { column in listed(column).compactMap { draw($0, inside: true) } }.filter { !$0.isEmpty }
                if !columns.isEmpty { rows.append(.columns(columns)) }
            } else if let title = item["fold"].string {
                let folded = item["parts"].array.compactMap { draw($0, inside: true) }
                if !folded.isEmpty { rows.append(.fold(title: title, parts: folded)) }
            } else {
                let part = parts[partID(item)]
                let isFact = part.map { $0.isFact && !(first && $0.kind == .choice) } ?? false
                guard let drawn = draw(item, inside: isFact) else { continue }
                rows.add(drawn, isFact: isFact)
            }
        }
        return rows
    }

    static func standardForm(_ part: ProposalPart, _ value: PageJSON) -> DrawnPart.Form {
        switch part.kind {
        case .images: value.array.count == 1 ? .single : .strip
        case .items: part.parts?.contains { $0.kind == .images } == true ? .strip : .stack
        default: .plain
        }
    }

    private static func partID(_ place: PageJSON) -> String { place.string ?? place["part"].text }
    private static func listed(_ value: PageJSON) -> [PageJSON] { if case .array(let items) = value { items } else { [value] } }
    private static func namedParts(_ item: PageJSON) -> [String] {
        if !item["columns"].isNull { return item["columns"].array.flatMap(listed).map(partID) }
        if !item["fold"].isNull { return item["parts"].array.map(partID) }
        return [partID(item)]
    }
}

private extension [CardRow] {
    /// Neighboring facts share one row.
    mutating func add(_ drawn: DrawnPart, isFact: Bool) {
        if !isFact { append(.part(drawn)) }
        else if case .facts(let facts)? = last { self[count - 1] = .facts(facts + [drawn]) }
        else { append(.facts([drawn])) }
    }
}

extension ProposalPart {
    /// A number or a choice.
    var isFact: Bool { kind == .number || kind == .choice }
}

/// One of several things of the same sort: its picture, then its first text as the title.
struct DrawnItem: Equatable {
    let images: DrawnPart?
    let title: DrawnPart?
    let rows: [CardRow]

    init(_ parts: [ProposalPart], _ values: [String: PageJSON]) {
        let drawn = parts.compactMap { part in
            values[part.id].map {
                DrawnPart(part: part, value: $0, form: part.kind == .images ? .cover : .plain, label: part.kind == .file ? nil : part.label)
            }
        }
        let images = drawn.first { $0.part.kind == .images }, title = drawn.first { $0.part.kind == .text }
        self.images = images
        self.title = title
        rows = drawn.filter { $0 != images && $0 != title }.reduce(into: []) { $0.add($1, isFact: $1.part.isFact) }
    }
}

/// "1250.5" with the unit "$" is "$1,250.5". A unit that is a word stands beside the number.
struct CardNumber: Equatable {
    let text: String
    let unit: String

    init(_ part: ProposalPart, _ value: String) {
        let unit = part.kind == .number ? part.unit ?? "" : ""
        guard let match = value.wholeMatch(of: /([+−-]?)([0-9]+)(\.[0-9]+)?/) else { text = value; self.unit = unit; return }
        let sign = ["$", "€", "£", "¥"].contains(unit) ? unit : ""
        let digits = Array(match.2)
        let grouped = digits.indices.map { ($0 > 0 && (digits.count - $0) % 3 == 0 ? "," : "") + String(digits[$0]) }.joined()
        let number = match.1.replacing("-", with: "−") + sign + grouped + (match.3 ?? "")
        text = unit == "%" ? number + "%" : number
        self.unit = unit == "%" || !sign.isEmpty ? "" : unit
    }
}

struct CardTableForm: Equatable {
    /// Columns of numbers stand at the right.
    let numeric: [Bool]
    /// On a narrow card, each row becomes a small block.
    let blocks: Bool
    /// In a block, short values stand two beside each other.
    let pairs: Bool

    init(columns: [String], rows: [[String]]) {
        func cell(_ row: [String], _ at: Int) -> String { at < row.count ? row[at] : "" }
        let widths = columns.indices.map { at in max(columns[at].utf16.count, rows.map { cell($0, at).utf16.count }.max() ?? 0) }
        let blocks = columns.count > 2 && widths.reduce(0) { $0 + $1 + 2 } > 46
        let number = /[\s$€£¥+−–~-]*[0-9.,]+\s*\S{0,4}/
        numeric = columns.indices.map { at in at > 0 && rows.allSatisfy { cell($0, at).isEmpty || cell($0, at).wholeMatch(of: number) != nil } }
        self.blocks = blocks
        pairs = blocks && columns.count > 4 && columns.dropFirst().allSatisfy { $0.utf16.count <= 9 }
            && rows.allSatisfy { $0.dropFirst().allSatisfy { $0.utf16.count <= 14 } }
    }
}

/// "692 B", "1.7 KB", "262 MB", as the web writes a size.
func cardByteSize(_ bytes: Double) -> String {
    let (unit, name) = [(1e12, "TB"), (1e9, "GB"), (1e6, "MB"), (1e3, "KB")].first { bytes >= $0.0 } ?? (1, "B")
    let amount = bytes / unit
    return unit == 1 || amount >= 100 ? "\(Int(amount)) \(name)" : String(format: "%.1f \(name)", (bytes * 10 / unit).rounded(.down) / 10)
}
