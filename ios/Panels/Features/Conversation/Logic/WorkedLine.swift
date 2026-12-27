import Foundation

/// The Swift copy of server/shared/workedLine.ts. Both must draw workedLine.cases.json.
struct WorkedLine: Equatable, Sendable {
    var turns = 0
    var seconds = 0

    static func sentence(seconds: Int, turns: Int = 1) -> String {
        let worked = turns == 1 ? "Worked" : "Worked \(turns) times"
        return seconds > 0 ? worked + " for " + duration(seconds) : worked
    }

    static func duration(_ seconds: Int) -> String {
        if seconds >= 3600 { return "\(seconds / 3600)h \((seconds % 3600) / 60)m" }
        if seconds >= 60 { return seconds % 60 == 0 ? "\(seconds / 60)m" : "\(seconds / 60)m \(seconds % 60)s" }
        return "\(seconds)s"
    }

    struct FinishedTurn { let key: String; let line: WorkedLine }

    /// One line for each run of finished turns, by the key of the run's last turn. `drawn` is the
    /// thread in order: a finished turn, or nil for anything else that is drawn.
    static func lines(_ drawn: [FinishedTurn?]) -> [String: WorkedLine] {
        var lines: [String: WorkedLine] = [:]
        var last: FinishedTurn?
        for turn in drawn {
            if let turn {
                let line = last.flatMap { lines.removeValue(forKey: $0.key) } ?? WorkedLine()
                lines[turn.key] = line + turn.line
            }
            last = turn
        }
        return lines
    }

    static func + (one: Self, other: Self) -> Self { .init(turns: one.turns + other.turns, seconds: one.seconds + other.seconds) }
}

/// The older quiet turns that a held turn stands for. Their records leave memory.
struct FoldedTurns: Codable, Equatable, Sendable {
    var turns: Int
    var seconds: Int
    let first: ConversationCursor.Order

    /// The newest records stay whole, because home sends its newest page again and changes turns in it.
    static let wholeRecords = 100

    static func fold(_ items: [ConversationItem], held: [String: FoldedTurns], backgroundKey: String?) -> (items: [ConversationItem], held: [String: FoldedTurns]) {
        let end = items.count - wholeRecords
        guard end > 1 else { return (items, held) }
        let withRows = Set(items.compactMap { $0.kind == "turn" ? nil : $0.turnKey })
        func quiet(_ item: ConversationItem) -> Bool {
            item.kind == "turn" && item.settled == true && item.stopped != true && item.ending == "completed"
                && item.order != nil && item.key != backgroundKey && !withRows.contains(item.key)
        }
        var kept: [ConversationItem] = [], folded = held
        for (index, item) in items.enumerated() {
            if index < end, let older = kept.last, quiet(older), quiet(item), let order = older.order {
                let before = folded.removeValue(forKey: older.key)
                let own = folded[item.key]
                folded[item.key] = FoldedTurns(turns: (before?.turns ?? 0) + 1 + (own?.turns ?? 0),
                    seconds: (before?.seconds ?? 0) + older.workedSeconds + (own?.seconds ?? 0), first: before?.first ?? order)
                kept.removeLast()
            }
            kept.append(item)
        }
        return (kept, folded)
    }
}

extension ConversationItem {
    var workedSeconds: Int { max(0, Int(durationSeconds ?? 0)) }
}
