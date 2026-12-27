import CoreGraphics
import Foundation

final class ConversationThreadLayout: RandomAccessCollection {
    var startIndex: Int { shown.startIndex }
    var endIndex: Int { shown.endIndex }
    subscript(index: Int) -> ConversationRow { shown[index] }

    private var replies: [ConversationRow] = []
    private var sources: (conversationID: String?, baseURL: URL, words: Set<String>)?
    private(set) var shown: [ConversationRow] = []
    private(set) var steps: [String: [ConversationRow]] = [:]
    private(set) var gapAbove: [String: CGFloat] = [:]

    private(set) var bubbleTurn: [String: String] = [:]

    static let dividerHeight: CGFloat = 16
    static let contentSpacing: CGFloat = 6

    private enum Beat { case own, head, end, work, prose, live, other }

    init(rows: [ConversationRow], lens: ConversationLens, openedTurns: [Int: String] = [:], backgroundWork: ConversationStatus.BackgroundWork? = nil,
         backgroundKey: String? = nil, foldedTurns: [String: FoldedTurns] = [:]) {
        // Keep a child row in the list until its parent page arrives.
        let parents = Set(rows.compactMap { $0.item?.rowKind == "background_task_started" ? $0.id : nil })
        let rows = rows.filter { row in
            guard let key = row.item?.parentTaskKey, parents.contains(key) else { return true }
            steps[key, default: []].append(row)
            return false
        }
        if lens == .focus {
            focus(rows, backgroundKey: backgroundKey)
            shareLines(backgroundWork: backgroundWork, backgroundKey: backgroundKey, foldedTurns: foldedTurns)
            focusGaps()
            for row in shown where !row.own && (row.presentation == .message || row.presentation == .narration) {
                replies.append(row)
            }
            return
        }
        var groups: [String: String] = [:]
        for row in rows where row.presentation == .workGroup { if let key = row.item?.key { groups[key] = row.id } }
        for row in rows {
            if row.presentation == .tool, let key = row.item?.workGroupKey, let group = groups[key] {
                steps[group, default: []].append(row)
            } else { shown.append(row) }
        }
        if lens == .team {
            shown = Self.linesAfterTurns(shown)
            shareLines(backgroundWork: backgroundWork, backgroundKey: backgroundKey, foldedTurns: foldedTurns)
        }
        var previous: Beat?
        var previousTurn: String?
        for row in shown {
            let beat = Self.beat(row, lens: lens)
            let turn = Self.turn(of: row, openedTurns: openedTurns, previous: previousTurn)
            let gap: CGFloat
            if previous == nil { gap = 0 }
            // The agent's text still arriving stands where the finished answer stands, so nothing moves when it ends.
            else if previous == .end { gap = 32 }
            else if previous == .head, beat == .live { gap = 8 }
            else if beat == .live { gap = previous == .own || previous == .prose ? 32 : 16 }
            else if previous == .prose, beat == .prose, turn == previousTurn { gap = 16 }
            else if beat == .own || previous == .own || previous == .prose || turn != previousTurn { gap = 32 }
            else if previous == .head { gap = 8 }
            else if previous == .work, beat == .work { gap = 0 }
            else { gap = 16 }
            gapAbove[row.id] = gap
            previous = beat
            previousTurn = turn
        }
    }

    /// The words of the replies, without their pictures, as each row draws them.
    func replySources(_ conversationID: String?, baseURL: URL) -> Set<String> {
        if let sources, sources.conversationID == conversationID, sources.baseURL == baseURL { return sources.words }
        var words = Set<String>()
        for row in replies {
            for case .words(let text) in row.pictures(conversationID, baseURL: baseURL).parts { words.insert(text) }
        }
        sources = (conversationID, baseURL, words)
        return words
    }

    private func focus(_ rows: [ConversationRow], backgroundKey: String?) {
        var last: [String: Int] = [:]
        var failed = Set<String>()
        var replies: [String: String] = [:]
        for (index, row) in rows.enumerated() {
            guard let key = row.item?.turnKey else { continue }
            last[key] = index
            if row.body?.kind == "agent_message" { replies[key] = row.id }
            if row.isTurnFailure { failed.insert(key) }
        }
        var endings: [Int: ConversationRow] = [:]
        var active: [ConversationRow] = []
        for (index, row) in rows.enumerated() where row.presentation == .turn {
            guard let item = row.item, !failed.contains(item.key) else { continue }
            if item.settled != true || item.key == backgroundKey {
                active.append(row)
                bubbleTurn[row.id] = item.key
            } else {
                if let reply = replies[item.key] { bubbleTurn[reply] = item.key }
                endings[Swift.max(index, last[item.key] ?? index)] = row
            }
        }
        for (index, row) in rows.enumerated() {
            if row.presentation != .turn { shown.append(row) }
            if let end = endings[index] { shown.append(end) }
        }
        shown += active
    }

    /// The line of a turn ends the turn, as on the web.
    private static func linesAfterTurns(_ rows: [ConversationRow]) -> [ConversationRow] {
        var last: [String: Int] = [:]
        for (index, row) in rows.enumerated() { if let key = row.item?.turnKey { last[key] = index } }
        var after: [Int: [ConversationRow]] = [:]
        var result: [ConversationRow] = []
        for (index, row) in rows.enumerated() {
            if row.presentation == .turn, let key = row.item?.key, let end = last[key], end > index { after[end, default: []].append(row) }
            else { result.append(row) }
            result += after[index] ?? []
        }
        return result
    }

    private func shareLines(backgroundWork: ConversationStatus.BackgroundWork?, backgroundKey: String?, foldedTurns: [String: FoldedTurns]) {
        func finished(_ row: ConversationRow) -> WorkedLine? {
            guard row.presentation == .turn, let item = row.item, item.settled == true, item.key != backgroundKey else { return nil }
            let folded = foldedTurns[item.key]
            let own = backgroundWork?.key == item.key ? backgroundWork?.durationSeconds.map { Swift.max(0, Int($0)) } : nil
            return WorkedLine(turns: 1 + (folded?.turns ?? 0), seconds: (own ?? item.workedSeconds) + (folded?.seconds ?? 0))
        }
        // Team draws a failed turn's own line after its failure.
        let lines = WorkedLine.lines(shown.map { row in
            row.item?.ending == "failed" ? nil : finished(row).map { .init(key: row.id, line: $0) }
        })
        shown = shown.compactMap { row in
            guard let own = finished(row) else { return row }
            guard row.item?.ending == "failed" || lines[row.id] != nil else { return nil }
            var row = row
            row.worked = lines[row.id] ?? own
            return row
        }
    }

    private func focusGaps() {
        var previous: ConversationRow?
        for row in shown {
            let centered = row.isTurnFailure || (row.presentation == .turn && bubbleTurn[row.id] == nil)
            if let prior = previous {
                gapAbove[row.id] = centered || prior.isTurnFailure || (prior.presentation == .turn && bubbleTurn[prior.id] == nil)
                    ? 16 : (prior.own == row.own ? 3 : 12)
            } else { gapAbove[row.id] = 0 }
            previous = row
        }
    }

    private static func turn(of row: ConversationRow, openedTurns: [Int: String], previous: String?) -> String? {
        guard let item = row.item else { return previous }
        if row.presentation == .turn { return item.key }
        if item.kind == "row", let sequence = item.order?.sequence ?? item.sourceSequence, let opened = openedTurns[sequence] { return opened }
        return item.turnKey ?? previous
    }

    private static func beat(_ row: ConversationRow, lens: ConversationLens) -> Beat {
        if row.own { return .own }
        if row.item == nil { return .live }
        let kind = row.body?.kind ?? row.item?.rowKind ?? ""
        if row.body == nil, kind.hasPrefix("prompt") { return .own }
        switch row.presentation {
        case .turn: return lens == .full ? .head : .end
        case .workGroup, .tool, .credential, .ticket: return .work
        case .narration: return .prose
        case .message: return kind == "agent_message" ? .prose : .work
        case .system:
            return ["background_task_started", "background_task_ended", "safety_check_refused", "system_notice", "command_reply",
                    "permission_ask", "user_input", "connection_card", "agent_turn_started", "proposal_filed", "proposal_decided"].contains(kind) ? .work : .other
        }
    }
}

extension ConversationRow {
    var isTurnFailure: Bool { body?.kind == "turn_ended" && body?.ending == "failed" }
    var drawnNote: String? { own || body?.workerStep != nil ? note : nil }
}
