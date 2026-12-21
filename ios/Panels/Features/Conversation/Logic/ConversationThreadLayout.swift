import CoreGraphics

/// Where each row stands in the thread (ProjectedTranscript.svelte's rhythm): the gap above
/// it, and which rows are a run's steps, drawn inside that run's card rather than on their own.
/// The model creates a new layout for each projection. Pass that same immutable
/// collection to ForEach so a status refresh does not compare every row body.
final class ConversationThreadLayout: RandomAccessCollection {
    var startIndex: Int { shown.startIndex }
    var endIndex: Int { shown.endIndex }
    subscript(index: Int) -> ConversationRow { shown[index] }

    private(set) var replySources: Set<String> = []
    private(set) var shown: [ConversationRow] = []
    private(set) var steps: [String: [ConversationRow]] = [:]
    private(set) var gapAbove: [String: CGFloat] = [:]

    /// The clock and the final reply share a bubble during the handoff.
    private(set) var bubbleTurn: [String: String] = [:]

    static let dividerHeight: CGFloat = 16
    static let contentSpacing: CGFloat = 6

    /// An older reply can add a divider inside the former first row.
    /// Keep the text below it at the same position on screen.
    func textInset(for row: ConversationRow) -> CGFloat {
        let divider = row.breakBefore ? Self.dividerHeight + Self.contentSpacing : 0
        return (gapAbove[row.id] ?? 0) + divider
    }

    private enum Beat { case own, head, work, prose, live, other }

    /// The server's turn is the one boundary of a piece of work: "Worked for" heads it, and the
    /// turn's gap marks where it starts and where it ends. Inside one turn, rows stay together.
    /// Apart from that, only the person's own message stands a turn's gap from what is around
    /// it, and a message keeps its time-and-Copy room under it.
    ///
    /// `openedTurns` maps each turn's opening sequence to the turn, from every item held,
    /// including a turn whose head is not drawn: the server places a turn at the row that opens
    /// it, and that row belongs to it.
    init(rows: [ConversationRow], lens: ConversationLens, openedTurns: [Int: String] = [:], backgroundKey: String? = nil) {
        // Preserve the row until its parent page arrives. Each new page or live
        // update rebuilds the card from the server's exact parent row key.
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
            // The agent's text still arriving stands as the web's live output does.
            else if beat == .live { gap = previous == .own || previous == .prose ? 32 : 16 }
            // Prose straight after prose in one turn is set off by a short break, which the row draws.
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

    /// A turn arrives at its opening sequence. Focus puts its time after its last
    /// message, without moving the messages themselves or changing read coverage.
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

    /// The server's turn a row belongs to. A row the server keeps outside every turn (a line
    /// between turns, a message not recorded yet, the agent's text still arriving) stands with the
    /// rows around it: only a turn that changes sets work apart.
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
        // A message whose body has not been read yet is taken to be the person's, as on the web.
        if row.body == nil, kind.hasPrefix("prompt") { return .own }
        switch row.presentation {
        case .turn: return .head
        case .workGroup, .tool, .credential, .ticket: return .work
        case .narration: return .prose
        // A message from another agent or from Panels is one item row, like a step.
        case .message: return kind == "agent_message" ? .prose : .work
        case .system:
            return ["background_task_started", "background_task_ended", "safety_check_refused", "system_notice", "command_reply",
                    "permission_ask", "user_input", "agent_turn_started", "proposal_filed", "proposal_decided"].contains(kind) ? .work : .other
        }
    }
}

extension ConversationRow {
    var isTurnFailure: Bool { body?.kind == "turn_ended" && body?.ending == "failed" }
}

/// One layout pass in Focus. The list can measure more rows at any time.
/// Only a change to the transcript or a tap can move its bubbles.
struct FocusThreadFrame: Equatable {
    struct Row: Equatable {
        let own: Bool
        let text: String
        let note: String?
        let settled: Bool?
        let height: CGFloat
        let gap: CGFloat

        init(_ row: ConversationRow, height: CGFloat, gap: CGFloat = 0) {
            own = row.own
            text = row.text
            note = row.note
            settled = row.item?.settled
            self.height = height
            self.gap = gap
        }
    }

    struct Tap: Equatable {
        let id: String
        let sequence: Int
    }

    /// All rows establish identity, even while the lazy list measures only a few.
    var ids: [String] = []
    var measured: [String: Row] = [:]
    var viewport: CGFloat?
    var overflows = false
    var tap: Tap?

    func shift(from old: Self) -> CGFloat {
        guard let first = ids.first, first == old.ids.first else { return 0 }
        var change: CGFloat = 0
        var sent = false
        // A short thread rests against the bottom. Once the thread fills the screen,
        // the tap holds the top and only the card itself needs to move.
        let movesThread = tap != old.tap && !(overflows && old.overflows)
        for (id, row) in measured {
            if let prior = old.measured[id] {
                if row.text != prior.text || row.note != prior.note || row.settled != prior.settled
                    || (movesThread && tap?.id == id) {
                    change += row.height - prior.height
                } else {
                    // A send before a live clock can change its gap without changing the clock.
                    change += row.gap - prior.gap
                }
            } else if !old.ids.contains(id) {
                change += row.height
                sent = sent || row.own
            }
        }
        for (id, row) in old.measured where measured[id] == nil && !ids.contains(id) {
            change -= row.height
        }
        // A send also collapses the composer. The thread already gained that space.
        if sent, let viewport, let before = old.viewport {
            change -= viewport - before
        }
        return change
    }
}
