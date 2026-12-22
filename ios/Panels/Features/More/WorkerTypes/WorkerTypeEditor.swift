import Foundation
import Observation

/// The edits of one Worker type, from the first letter until the home has them. It sends one
/// save at a time, and each save starts from the record that the home holds.
@MainActor @Observable final class WorkerTypeEditor {
    /// How a record is read and saved. The home refuses a save with 409 if it holds another record.
    struct Home {
        var read: @MainActor () async throws -> WorkerTypeRecord
        var save: @MainActor (_ next: WorkerTypeRecord, _ editedFrom: WorkerTypeRecord) async throws -> WorkerTypeRecord
        var saved: @MainActor (WorkerTypeRecord) -> Void = { _ in }
    }
    enum Problem: Equatable {
        case failed(String)
        /// The home has another text than the one that the person opened.
        case changed
        case removed

        var words: String {
            switch self {
            case .failed(let words): words
            case .changed: "Not saved · The saved text is different now."
            case .removed: "Not saved · This stage was removed."
            }
        }
    }
    /// A choice that did not save goes back, and this says why.
    struct Notice: Equatable { let stage: String?, words: String }
    struct Removed: Equatable {
        let id: String, name: String, after: String?
        /// Puts the stage back. `isNew` is a stage that the home did not have for sure.
        fileprivate let back: Edit, isNew: Bool
        /// The edits of the stage that the home did not have.
        fileprivate let kept: [Edit]
    }

    fileprivate struct Edit: Equatable {
        let part: WorkerTypePart
        var value: PageJSON
        /// What this edit can replace: the value from when the person opened it, and each own save.
        var bases: [PageJSON]
        var after: String?
        var isTyping = false
        var problem: Problem?
        /// The person looks at the text of the home, and can still save this one.
        var isAside = false
        /// A removed stage: its edits that the home does not have, for when it comes back.
        var kept: [Edit] = []
        /// A stage that this edit puts there: each version that went out, and the order before a move.
        var sent: [PageJSON] = []
        var movedFrom: PageJSON?

        /// A text stays when it does not save. A choice goes back.
        var isKept: Bool {
            switch part {
            case .guidance, .questions: true
            case .stage: !value.isNull
            case .name, .ownership, .order: false
            }
        }
    }

    static let undoSeconds = 8.0
    /// The name of a new stage if a person goes on to its text first.
    static let newName = "New stage"
    private static let changedElsewhere = "Not saved · This changed somewhere else."
    private static let unknown = "The server did not answer. The change can still be saved."

    private let home: Home
    private(set) var stored: WorkerTypeRecord?
    private var edits: [Edit] = []
    /// Stages that went away at the home while a text for them is not saved.
    private var lost: [Edit] = []
    private(set) var notices: [Notice] = []
    private(set) var removed: Removed?
    private var sending: WorkerTypePart?
    private struct Sent { let part: WorkerTypePart, from: WorkerTypeRecord, next: WorkerTypeRecord }
    private var outgoing: Sent?
    /// Saves that went out with no clear answer. The home holds one of them, or can still store
    /// one, until a later save has its answer.
    private var unsure: [Sent] = []
    /// `stored` can be old, so the next step is a read.
    private var mustRead = false
    @ObservationIgnored private var task: Task<Void, Never>?
    @ObservationIgnored private var isClosed = false

    init(home: Home) { self.home = home }

    // MARK: What a page shows

    /// The record of the home with each edit on it.
    var shown: WorkerTypeRecord? {
        guard var record = stored else { return nil }
        for edit in lost + edits where !edit.isAside { record.set(edit.part, to: edit.value, after: edit.after) }
        return record
    }
    func problem(_ part: WorkerTypePart) -> Problem? { edits.first { $0.part == part }?.problem }
    /// `nil` as the stage is the text across the workflow.
    func hasProblem(stage: String?) -> Bool { edits.contains { $0.problem != nil && $0.part.stageID == stage && $0.part != .order } }
    var hasProblem: Bool { edits.contains { $0.problem != nil } }
    /// A new stage is not saved before it has a name.
    func isUnnamed(_ id: String) -> Bool { index(.stage(id)).map { edits[$0].isTyping } ?? false }

    // MARK: Edits

    /// The record of the home, from a read of the page.
    func received(_ record: WorkerTypeRecord) {
        guard task == nil, !isClosed, record != stored || mustRead else { return }
        mustRead = false
        adopt(record)
        save()
    }

    /// A text while a person writes it. It saves at `commit`.
    func type(_ part: WorkerTypePart, _ value: PageJSON) { change(part, to: value, typing: true) }

    /// The person left the text.
    func commit(_ part: WorkerTypePart) {
        if let id = part.stageID, index(part) == nil, let at = foldingStage(part) {
            if part == .name(id) {
                let name = Self.tidyName(shown?.stage(id)?.name ?? "")
                guard !name.isEmpty else { return }
                change(part, to: .string(name), typing: true)
                edits[at].isTyping = false
            } else if case .questions = part, let questions = shown?[part] { change(part, to: Self.tidy(questions), typing: true) }
            if !edits[at].isTyping, case .failed = edits[at].problem { edits[at].problem = nil }
        } else if let at = index(part), edits[at].isTyping {
            edits[at].isTyping = false
            if case .questions = part { edits[at].value = Self.tidy(edits[at].value) }
            // The person typed and went back to the start. This asks nothing of the home.
            if edits[at].bases == [edits[at].value], edits[at].problem == nil { edits.remove(at: at); return save() }
            if case .name = part {
                let name = Self.tidyName(edits[at].value.text)
                if name.isEmpty { edits.remove(at: at); return save() }
                edits[at].value = .string(name)
            }
            if case .failed = edits[at].problem { edits[at].problem = nil }
        }
        save()
    }

    /// Before the app goes to the background.
    func commitAll() {
        for edit in edits where edit.isTyping {
            // A new stage waits for its name.
            if case .stage(let id) = edit.part { commit(.name(id)) } else { commit(edit.part) }
        }
    }

    func choose(ownership: String, of id: String) { change(.ownership(id), to: .string(ownership), typing: false); save() }

    /// `place` counts in the stages as they are now, as a list does for a drop.
    func move(_ id: String, to place: Int) {
        guard let all = shown?.stages, let from = all.firstIndex(where: { $0.id == id }), all[from].canMove else { return }
        var rest = all
        rest.remove(at: from)
        let first = rest.firstIndex { $0.canMove } ?? 1, last = rest.firstIndex(where: \.isDone) ?? rest.count
        let to = min(max(place > from ? place - 1 : place, min(first, last)), last)
        guard to != from else { return }
        rest.insert(all[from], at: to)
        if index(.order) == nil, let at = foldingStage(.name(id)) {
            edits[at].movedFrom = edits[at].movedFrom ?? shown?[.order]
            edits[at].after = to > 0 ? rest[to - 1].id : nil
        }
        else { change(.order, to: .array(rest.map { .string($0.id) }), typing: false) }
        save()
    }

    /// A new stage goes in last, above Done. It saves when it has a name.
    func add() -> String? {
        guard let record = shown else { return nil }
        // With the next free number, two people who add a stage at once give both the same ID.
        let field = "step_" + String((0..<5).map { _ in "abcdefghijklmnopqrstuvwxyz0123456789".randomElement()! }), id = "needs_" + field
        let stage: PageJSON = .object(["id": .string(id), "label": .string(""), "gating_field": .string(field), "is_terminal": .bool(false),
                                       "ownership_mode": .string("worker"), "instructions": .string("")])
        let value: PageJSON = .object(["stage": stage, "field": .object(["id": .string(field), "label": .string("")])])
        notices = []
        edits.append(.init(part: .stage(id), value: value, bases: [.null], after: record.stages.last { !$0.isDone }?.id, isTyping: true))
        return id
    }

    /// The person left a new stage without a name.
    func dropUnnamed(_ id: String) { if isUnnamed(id) { edits.removeAll { $0.part.stageID == id } } }

    func remove(_ id: String) {
        guard let record = shown, let stored, let at = record.stages.firstIndex(where: { $0.id == id }), record.stages[at].canMove else { return }
        let after = at > 0 ? record.stages[at - 1].id : nil, new = index(.stage(id)).map { edits[$0] }
        guard let value = new?.value ?? stored.stage(id).flatMap({ _ in stored[.stage(id)] }) ?? lost.first(where: { $0.part == .stage(id) })?.value else { return }
        let kept = edits.filter { $0.part.stageID == id && $0.part != .stage(id) }.map { edit in
            var edit = edit
            edit.isAside = false
            edit.isTyping = false
            if case .questions = edit.part { edit.value = Self.tidy(edit.value) }
            return edit
        }
        edits.removeAll { $0.part.stageID == id }
        lost.removeAll { $0.part.stageID == id }
        // A newer text there that this page covers, and that nobody saw, stops the removal.
        let bases = ([stored] + (unsure + [outgoing].compactMap { $0 }).map(\.next)).map { record in
            var seen = record
            for edit in kept where edit.problem != .changed {
                if let now = record[edit.part], !edit.bases.contains(now) { seen.set(edit.part, to: edit.bases[0]) }
            }
            return seen[.stage(id)] ?? .null
        }
        if bases.contains(where: { !$0.isNull }) {
            edits.append(.init(part: .stage(id), value: .null, bases: bases, kept: (new.map { [$0] } ?? []) + kept))
        }
        notices = []
        let item = Removed(id: id, name: record.stages[at].name, after: after,
                           back: new ?? .init(part: .stage(id), value: value, bases: [], sent: [value]), isNew: new != nil, kept: kept)
        removed = item
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.undoSeconds))
            if self?.removed == item { self?.removed = nil }
        }
        save()
    }

    func undoRemove() {
        guard let item = removed, let stored else { return }
        removed = nil
        let part = WorkerTypePart.stage(item.id)
        var back = item.back
        back.bases += [.null] + mine(part)
        back.after = item.after
        back.problem = nil
        if let at = index(part) { back.bases += edits[at].bases; edits.remove(at: at) }
        // If the removal did not go out, the stage is still there.
        if item.isNew || stored.stage(item.id) == nil || mine(part).contains(.null) { edits.append(back) }
        edits += item.kept
        save()
    }

    // MARK: After a failed save

    func tryAgain(_ part: WorkerTypePart) {
        guard let at = index(part) else { return }
        edits[at].problem = nil
        save()
    }
    /// The text of the home shows. The typed one stays for "Save mine" until the person writes
    /// here. A stage that is gone has no other text, so its text goes away.
    func showSaved(_ part: WorkerTypePart) {
        guard let at = index(part) else { return }
        if edits[at].problem == .changed { edits[at].isAside = true; return }
        edits.remove(at: at)
        lost.removeAll { stage in !edits.contains { $0.part.stageID == stage.part.stageID } }
        save()
    }
    func showsSaved(_ part: WorkerTypePart) -> Bool { index(part).map { edits[$0].isAside } ?? false }
    /// The person left the page of a stage. A text that did not save shows again when they come back.
    func leave(stage: String?) { for at in edits.indices where edits[at].part.stageID == stage { edits[at].isAside = false } }
    /// The typed text replaces the one that the home holds now.
    func saveMine(_ part: WorkerTypePart) {
        guard let at = index(part) else { return }
        if let now = stored?[part] { edits[at].bases.append(now) }
        edits[at].problem = nil
        edits[at].isAside = false
        save()
    }

    /// Ends when nothing is on its way to the home.
    func finish() async { while let task, !isClosed { await task.value } }

    /// The home of these edits is not the home of the app any more. Nothing goes out after this.
    func close() {
        isClosed = true
        task?.cancel()
        edits = []; lost = []; removed = nil; notices = []; outgoing = nil; unsure = []
    }

    // MARK: Parts

    private func index(_ part: WorkerTypePart) -> Int? { edits.firstIndex { $0.part == part } }

    /// What own saves put there, if the home can hold it and `stored` does not have it.
    /// A stage that Undo brings back can carry a text of somebody else, so `isOwn` takes only edits of this part.
    private func mine(_ part: WorkerTypePart, isOwn: Bool = false) -> [PageJSON] {
        guard let now = stored.map({ $0[part] ?? .null }) else { return [] }
        return (unsure + [outgoing].compactMap { $0 }).compactMap { sent in
            if isOwn, sent.part != part { switch part { case .stage, .order: break; default: return nil } }
            guard let value = sent.next[part], !Self.same(now, value, part), sent.from[part].map({ Self.same($0, value, part) }) != true else { return nil }
            return value
        }
    }

    /// The edit that adds the stage of `part`, if the home does not have it yet. It takes the
    /// other edits of that stage with it.
    private func foldingStage(_ part: WorkerTypePart) -> Int? {
        guard let id = part.stageID, part != .stage(id), sending != .stage(id), let at = index(.stage(id)), !edits[at].value.isNull else { return nil }
        return at
    }

    private func change(_ part: WorkerTypePart, to value: PageJSON, typing: Bool) {
        guard !isClosed, let record = shown else { return }
        if let at = index(part), edits[at].isAside {
            guard record[part] != value else { return }
            edits.remove(at: at)
        }
        if index(part) == nil, let at = foldingStage(part) {
            // Another text of this stage can have its own edit, and that one stays out of it.
            var next = record
            next.set(edits[at].part, to: edits[at].value)
            next.set(part, to: value)
            if let id = part.stageID, let whole = next[.stage(id)], whole != edits[at].value { edits[at].value = whole; notices = [] }
        } else if let at = index(part) {
            guard edits[at].value != value else { return }
            edits[at].value = value
            edits[at].isTyping = typing
            notices = []
        } else if let base = record[part], base != value {
            edits.append(.init(part: part, value: value, bases: [base] + mine(part, isOwn: true).filter { $0 != base }, isTyping: typing))
            notices = []
        }
    }

    private func adopt(_ next: WorkerTypeRecord) {
        if let old = stored {
            for id in Set(edits.compactMap(\.part.stageID)) where next.stage(id) == nil && index(.stage(id)) == nil {
                guard let at = old.stages.firstIndex(where: { $0.id == id }), let value = old[.stage(id)] else { continue }
                lost.append(.init(part: .stage(id), value: value, bases: [], after: at > 0 ? old.stages[at - 1].id : nil))
            }
        }
        lost.removeAll { edit in next[edit.part]?.isNull == false }
        stored = next
    }

    /// Compares each edit with the record of the home. An edit that is there is done.
    private func settle() {
        guard let stored else { return }
        let order = shown?[.order]
        var line = edits.flatMap { unfolded($0, beside: edits, on: stored, order: order) }, left: [Edit] = []
        while !line.isEmpty {
            var edit = line.removeFirst()
            if edit.isTyping || namesNewStage(edit, in: left + line) { left.append(edit); continue }
            guard let now = stored[edit.part] else {
                if (left + line).contains(where: { $0.part == edit.part.stageID.map(WorkerTypePart.stage) }) {
                    // It waits for its stage.
                    if edit.problem == .removed { edit.problem = nil }
                    left.append(edit)
                } else if edit.isKept {
                    edit.problem = .removed
                    edit.isAside = false
                    left.append(edit)
                } else { notices.append(.init(stage: nil, words: Problem.removed.words)) }
                continue
            }
            if !edit.isAside {
                if Self.same(now, edit.value, edit.part) {
                    // A record with no clear answer can still take its place. Then this one goes out too.
                    if mine(edit.part).isEmpty { continue }
                    edit.bases.append(now)
                }
                if edit.bases.contains(where: { Self.same(now, $0, edit.part) }) {
                    if edit.problem == .changed || edit.problem == .removed { edit.problem = nil }
                } else if edit.isKept { edit.problem = .changed } else {
                    let back = goBack(edit, Self.changedElsewhere)
                    line = back.flatMap { unfolded($0, beside: edits + back, on: stored, order: order) } + line
                    continue
                }
            }
            left.append(edit)
        }
        edits = left
        lost.removeAll { edit in !left.contains { $0.part.stageID == edit.part.stageID } }
    }

    /// The home has the stage that this edit puts there. What is left are the parts that the
    /// person changed after that, without those that have an own edit already.
    private func unfolded(_ edit: Edit, beside all: [Edit], on stored: WorkerTypeRecord, order: PageJSON?) -> [Edit] {
        guard case .stage(let id) = edit.part, !edit.value.isNull, !edit.isTyping, stored.stage(id) != nil else { return [edit] }
        let next = WorkerTypeRecord.Stage(raw: edit.value["stage"]), sent = edit.sent.map { WorkerTypeRecord.Stage(raw: $0["stage"]) }
        let names: [WorkerTypePart] = [.name(id), .ownership(id), .guidance(id), .questions(id)]
        var parts: [Edit] = names.compactMap { part in
            let bases = sent.compactMap { $0[part] }
            guard let value = next[part], let now = stored[part], now != value, !all.contains(where: { $0.part == part }) else { return nil }
            // If it never changed here, somebody else changed it there.
            return bases.contains(now) || value != bases.first ? .init(part: part, value: value, bases: bases) : nil
        }
        if let from = edit.movedFrom, let order, !all.contains(where: { $0.part == .order }) { parts.append(.init(part: .order, value: order, bases: [from])) }
        if mine(edit.part).contains(.null), let now = stored[edit.part] {
            // A removal with no clear answer can still arrive after Undo, so the stage goes out again.
            parts.insert(.init(part: edit.part, value: now, bases: [.null, now], after: edit.after, problem: edit.problem, sent: [now]), at: 0)
        }
        return parts
    }

    /// A choice goes back, with a line that says why. A removed stage comes back with its edits.
    private func goBack(_ edit: Edit, _ words: String) -> [Edit] {
        notices.append(.init(stage: edit.part == .order ? nil : edit.part.stageID, words: words))
        if case .stage(let id) = edit.part, removed?.id == id { removed = nil }
        return edit.kept
    }

    /// The places of the stages that both orders have.
    private static func same(_ a: PageJSON, _ b: PageJSON, _ part: WorkerTypePart) -> Bool {
        guard part == .order else { return a == b }
        return a.array.filter { b.array.contains($0) } == b.array.filter { a.array.contains($0) }
    }

    private func save() {
        guard !isClosed, task == nil else { return }
        if mustRead {
            // An edit back to the old text looks done here, but the home can hold the other one.
            if firstWaiting != nil { task = Task { await readFirst() } }
            return
        }
        settle()
        guard let stored, let at = firstWaiting else { return }
        if case .stage = edits[at].part { edits[at].sent.append(edits[at].value) }
        edits[at].movedFrom = nil
        let edit = edits[at]
        var next = stored
        next.set(edit.part, to: edit.value, after: edit.after)
        sending = edit.part
        outgoing = .init(part: edit.part, from: stored, next: next)
        for at in edits.indices { edits[at].bases += mine(edits[at].part, isOwn: true).filter { !edits[at].bases.contains($0) } }
        task = Task { await send(edit, next, from: stored) }
    }

    /// An order waits until the home has each new stage in it.
    private func namesNewStage(_ edit: Edit, in all: [Edit]) -> Bool {
        edit.part == .order && all.contains { other in
            guard case .stage(let id) = other.part, !other.value.isNull, !other.isTyping, stored?.stage(id) == nil else { return false }
            return edit.value.array.contains(.string(id))
        }
    }

    /// The next edit that can go out. An edit of a new stage waits for that stage.
    private var firstWaiting: Int? {
        edits.firstIndex { edit in
            !edit.isTyping && !edit.isAside && edit.problem == nil && !namesNewStage(edit, in: edits)
                && (stored?[edit.part] != nil || edit.part.stageID.flatMap { index(.stage($0)) } == nil)
        }
    }

    private func send(_ sent: Edit, _ next: WorkerTypeRecord, from old: WorkerTypeRecord) async {
        var reason: String?, answer: WorkerTypeRecord?, isUnclear = false
        do { answer = try await home.save(next, old); unsure = [] }
        catch {
            let status = (error as? APIError)?.status ?? 0
            isUnclear = status >= 500 || ServerActionFailure.mayBeDone(error)
            reason = "Not saved"
            if status == 409 || isUnclear {
                // The home refuses the repeat of a save that worked too, so its record decides.
                answer = try? await home.read()
                mustRead = answer == nil
                if status == 409, let answer, answer != old { reason = nil }
            } else { reason = ServerActionFailure.unsaved(ServerActionFailure.message(error)) }
        }
        guard !isClosed else { return }
        outgoing = nil
        if isUnclear { unsure.append(.init(part: sent.part, from: old, next: next)) }
        if let answer { adopt(answer); home.saved(answer) }
        sending = nil
        task = nil
        if mustRead { failWaiting(sent) }
        else if let reason, let at = index(sent.part), edits[at].value == sent.value, !edits[at].isTyping {
            if isThere(sent), mine(sent.part).isEmpty { edits.remove(at: at) } else { fail(at, reason) }
        }
        save()
    }

    private func readFirst() async {
        let record = try? await home.read()
        guard !isClosed else { return }
        if let record { mustRead = false; adopt(record); home.saved(record) }
        task = nil
        if record == nil { failWaiting(nil) }
        save()
    }

    private func isThere(_ edit: Edit) -> Bool {
        guard let now = stored?[edit.part] else { return false }
        if case .stage = edit.part, !edit.value.isNull { return !now.isNull }
        return Self.same(now, edit.value, edit.part)
    }

    private func fail(_ at: Int, _ words: String) {
        if edits[at].isKept { edits[at].problem = .failed(words) } else { edits.replaceSubrange(at...at, with: goBack(edits[at], words)) }
    }

    /// Nobody knows what the home holds, so each edit stays or goes back with a line.
    private func failWaiting(_ sent: Edit?) {
        while let at = firstWaiting {
            let isSent = edits[at].part == sent?.part && edits[at].value == sent?.value
            fail(at, isSent && !edits[at].isKept ? Self.unknown : "Not saved")
        }
    }

    private static func tidyName(_ name: String) -> String { name.split(whereSeparator: \.isWhitespace).joined(separator: " ") }
    private static func tidy(_ questions: PageJSON) -> PageJSON {
        .array(questions.array.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }.map(PageJSON.string))
    }
}

/// The editors of one home. A text that did not save stays here when its page closes.
@MainActor final class WorkerTypeEditors {
    private var open: [String: WorkerTypeEditor] = [:]

    func editor(_ type: String, home: () -> WorkerTypeEditor.Home) -> WorkerTypeEditor {
        if let editor = open[type] { return editor }
        let editor = WorkerTypeEditor(home: home())
        open[type] = editor
        return editor
    }
    /// Before the app goes to the background.
    func saveAll() async {
        for editor in open.values { editor.commitAll() }
        for editor in open.values { await editor.finish() }
    }
    /// After a change of home, and after Remove.
    func close() {
        for editor in open.values { editor.close() }
        open = [:]
    }
}
