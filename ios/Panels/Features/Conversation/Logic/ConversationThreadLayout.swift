import CoreGraphics

final class ConversationThreadLayout: RandomAccessCollection {
    var startIndex: Int { shown.startIndex }
    var endIndex: Int { shown.endIndex }
    subscript(index: Int) -> ConversationRow { shown[index] }

    private(set) var replySources: Set<String> = []
    private(set) var shown: [ConversationRow] = []
    private(set) var steps: [String: [ConversationRow]] = [:]
    private(set) var gapAbove: [String: CGFloat] = [:]

    private(set) var bubbleTurn: [String: String] = [:]

    static let dividerHeight: CGFloat = 16
    static let contentSpacing: CGFloat = 6

    private enum Beat { case own, head, work, prose, live, other }

    init(rows: [ConversationRow], lens: ConversationLens, openedTurns: [Int: String] = [:], backgroundKey: String? = nil) {
        // Keep a child row in the list until its parent page arrives.
        let parents = Set(rows.compactMap { $0.item?.rowKind == "background_task_started" ? $0.id : nil })
        let rows = rows.filter { row in
            guard let key = row.item?.parentTaskKey, parents.contains(key) else { return true }
            steps[key, default: []].append(row)
            return false
        }
        if lens == .focus {
            focus(rows, backgroundKey: backgroundKey)
            for row in shown where !row.own && (row.presentation == .message || row.presentation == .narration) {
                let sources = row.pieces.isEmpty ? [row.text] : row.pieces.compactMap(\.text)
                for text in sources where !text.isEmpty {
                    replySources.insert(text)
                }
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
        var previous: Beat?
        var previousTurn: String?
        for row in shown {
            let beat = Self.beat(row)
            let turn = Self.turn(of: row, openedTurns: openedTurns, previous: previousTurn)
            let gap: CGFloat
            if previous == nil { gap = 0 }
            // The agent's text still arriving stands where the finished answer stands, so nothing moves when it ends.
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

    private static func beat(_ row: ConversationRow) -> Beat {
        if row.own { return .own }
        if row.item == nil { return .live }
        let kind = row.body?.kind ?? row.item?.rowKind ?? ""
        if row.body == nil, kind.hasPrefix("prompt") { return .own }
        switch row.presentation {
        case .turn: return .head
        case .workGroup, .tool, .credential, .ticket: return .work
        case .narration: return .prose
        case .message: return kind == "agent_message" ? .prose : .work
        case .system:
            return ["background_task_started", "background_task_ended", "safety_check_refused", "system_notice", "command_reply",
                    "permission_ask", "user_input", "agent_turn_started", "proposal_filed", "proposal_decided"].contains(kind) ? .work : .other
        }
    }
}

extension ConversationRow {
    var isTurnFailure: Bool { body?.kind == "turn_ended" && body?.ending == "failed" }
    /// The note drawn under a row: a step's, or a failure or longer wait of the User's message.
    /// A brief delivery update that clears on its own, "Delivery unconfirmed", draws no line and
    /// no gap, and is not new output for Latest (the User's rule, 21 Dec).
    var drawnNote: String? {
        guard let note, note != ConversationDelivery.unconfirmedNote, own || body?.workerStep != nil else { return nil }
        return note
    }
}
