import Foundation

enum PagePresentation {
    /// PageTable.svelte treats the whole column as text if any filled value is nonnumeric.
    static func sortedRows(_ cells: [PageJSON], column: Int, ascending: Bool) -> [(Int, PageJSON)] {
        let keys = cells.map { row -> (text: String, missing: Bool, number: Double?) in
            let text = row.array.indices.contains(column) ? row.array[column].text : ""
            let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
            var value = trimmed.filter { $0 != "$" && $0 != "," }
            if value.last == "%" { value.removeLast() }
            let number = value.wholeMatch(of: /-?[0-9]+(\.[0-9]+)?/) == nil ? nil : Double(value)
            return (text, ["", "—", "–"].contains(trimmed), number)
        }
        let numeric = keys.allSatisfy { $0.missing || $0.number != nil }
        let locale = Locale(identifier: "en")
        return cells.indices.sorted { a, b in
            let left = keys[a], right = keys[b]
            if left.missing || right.missing { return !left.missing }
            if numeric, let x = left.number, let y = right.number { return ascending ? x < y : x > y }
            let order = left.text.compare(right.text, options: [.numeric, .caseInsensitive, .diacriticInsensitive], locale: locale)
            return order == (ascending ? .orderedAscending : .orderedDescending)
        }.map { ($0, cells[$0]) }
    }

    static func deadlineTone(_ deadline: String?, completed: Bool, today: String?) -> String {
        guard let deadline, !deadline.isEmpty, let today else { return "neutral" }
        if completed { return "good" }
        return deadline < today ? "bad" : deadline == today ? "attention" : "neutral"
    }
    static func date(_ value: String?) -> String {
        guard let value, !value.isEmpty else { return "No deadline" }
        guard let day = calendarDate(value) else { return value }
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US"); formatter.timeZone = TimeZone(secondsFromGMT: 0)
        formatter.dateFormat = "MMM d"
        return formatter.string(from: day)
    }
    static func calendarDate(_ value: String) -> Date? {
        let formatter = DateFormatter(); formatter.locale = Locale(identifier: "en_US_POSIX")
        formatter.timeZone = TimeZone(secondsFromGMT: 0); formatter.dateFormat = "yyyy-MM-dd"
        return formatter.date(from: value)
    }
    static func day(_ date: Date) -> String {
        let f = DateFormatter(); f.locale = Locale(identifier: "en_US_POSIX"); f.timeZone = TimeZone(secondsFromGMT: 0); f.dateFormat = "yyyy-MM-dd"
        return f.string(from: date)
    }
    private static let drawnTypes: Set = ["text", "html", "buttons", "chart", "checklist", "grid", "section", "segmented", "table", "callout", "metrics", "properties", "status", "rows"]
    /// A block that this build cannot draw takes no space.
    static func drawn(_ blocks: [PageJSON]) -> [PageJSON] {
        blocks.filter { drawnTypes.contains($0.type) && ($0.type != "grid" || !drawn($0["blocks"].array).isEmpty) }
    }
    static func standsAboveTickets(_ block: PageJSON) -> Bool { block.type == "buttons" && block["above_tickets"].bool == true }
    static func checklists(_ blocks: [PageJSON]) -> [PageJSON] {
        blocks.flatMap { block in
            if block.type == "checklist" { return [block] }
            return checklists(block["blocks"].array) + block["views"].array.flatMap { checklists($0["blocks"].array) }
        }
    }
    static func nextChecklistItem(_ block: PageJSON, after id: String) -> String? {
        let items = block["items"].array
        guard !items.isEmpty else { return nil }
        let current = items.firstIndex { $0.id == id } ?? -1
        return (1...items.count).map { items[(current + $0) % items.count] }.first { $0["state"].text != "done" }?.id
    }
    static func updateBlock(_ blocks: [PageJSON], id: String, update: (PageJSON) -> PageJSON) -> [PageJSON] {
        blocks.map { block in
            if block.id == id { return update(block) }
            var next = block
            if !block["blocks"].isNull { next["blocks"] = .array(updateBlock(block["blocks"].array, id: id, update: update)) }
            if !block["views"].isNull {
                next["views"] = .array(block["views"].array.map { $0.setting("blocks", .array(updateBlock($0["blocks"].array, id: id, update: update))) })
            }
            return next
        }
    }
}
