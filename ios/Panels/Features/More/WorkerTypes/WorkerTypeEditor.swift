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
    struct Removed: Equatable { let id: String, name: String, value: PageJSON, after: String? }

    private struct Edit {
        let part: WorkerTypePart
        var value: PageJSON
        /// What this edit can replace: the value from when the person opened it, and each own save.
        var bases: [PageJSON]
        var after: String?
        var isTyping = false
        var problem: Problem?
        /// The person looks at the text of the home, and can still save this one.
        var isAside = false
        /// What a removed stage held, so that its text comes back if the home refuses.
        var before: PageJSON?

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

    private let home: Home
    private(set) var stored: WorkerTypeRecord?
    private var edits: [Edit] = []
    /// Stages that went away at the home while a text for them is not saved.
    private var lost: [Edit] = []
    private(set) var notice: Notice?
    private(set) var removed: Removed?
    private var sending: WorkerTypePart?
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
        guard sending == nil, !isClosed, record != stored else { return }
        adopt(record)
        save()
    }

    /// A text while a person writes it. It saves at `commit`.
    func type(_ part: WorkerTypePart, _ value: PageJSON) { change(part, to: value, typing: true) }

    /// The person left the text.
    func commit(_ part: WorkerTypePart) {
        if let id = part.stageID, let at = foldingStage(part) {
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
            if case .name = part {
                let name = Self.tidyName(edits[at].value.text)
                if name.isEmpty { edits.remove(at: at); return }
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
        if let at = foldingStage(.name(id)) { edits[at].after = to > 0 ? rest[to - 1].id : nil }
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
        notice = nil
        edits.append(.init(part: .stage(id), value: value, bases: [.null], after: record.stages.last { !$0.isDone }?.id, isTyping: true))
        return id
    }

    /// The person left a new stage without a name.
    func dropUnnamed(_ id: String) { if isUnnamed(id) { edits.removeAll { $0.part.stageID == id } } }

    func remove(_ id: String) {
        guard let record = shown, let stored, let at = record.stages.firstIndex(where: { $0.id == id }), record.stages[at].canMove,
              let value = record[.stage(id)] else { return }
        let after = at > 0 ? record.stages[at - 1].id : nil
        var bases = [stored[.stage(id)] ?? .null]
        if let sending, let edit = edits.first(where: { $0.part == sending }), sending.stageID == id {
            // The save that is on its way is an own one.
            var next = stored
            next.set(edit.part, to: edit.value, after: edit.after)
            bases.append(next[.stage(id)] ?? .null)
            bases += edit.part == .stage(id) ? edit.bases : []
        }
        edits.removeAll { $0.part.stageID == id }
        lost.removeAll { $0.part.stageID == id }
        edits.append(.init(part: .stage(id), value: .null, bases: bases, before: value))
        notice = nil
        let item = Removed(id: id, name: record.stages[at].name, value: value, after: after)
        removed = item
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(Self.undoSeconds))
            if self?.removed == item { self?.removed = nil }
        }
        save()
    }

    func undoRemove() {
        guard let item = removed else { return }
        removed = nil
        change(.stage(item.id), to: item.value, typing: false)
        if let at = index(.stage(item.id)) { edits[at].after = item.after; edits[at].before = nil }
        save()
    }

    // MARK: After a failed save

    func tryAgain(_ part: WorkerTypePart) {
        guard let at = index(part) else { return }
        edits[at].problem = nil
        save()
    }
    /// The text of the home shows. The typed one stays for "Save mine" until the person writes
    /// here or leaves the stage. A stage that is gone has no other text, so its text goes away.
    func showSaved(_ part: WorkerTypePart) {
        guard let at = index(part) else { return }
        if edits[at].problem == .changed { edits[at].isAside = true } else { edits.remove(at: at); save() }
    }
    func showsSaved(_ part: WorkerTypePart) -> Bool { index(part).map { edits[$0].isAside } ?? false }
    /// The person left the page of a stage.
    func leave(stage: String?) { edits.removeAll { $0.isAside && $0.part.stageID == stage } }
    /// The typed text replaces the one that the home holds now.
    func saveMine(_ part: WorkerTypePart) {
        guard let at = index(part), let now = stored?[part] else { return }
        edits[at].bases.append(now)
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
        edits = []; lost = []; removed = nil; notice = nil
    }

    // MARK: Parts

    private func index(_ part: WorkerTypePart) -> Int? { edits.firstIndex { $0.part == part } }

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
        if let at = foldingStage(part) {
            var next = record
            next.set(part, to: value)
            if let id = part.stageID, let whole = next[.stage(id)], whole != edits[at].value { edits[at].value = whole; notice = nil }
        } else if let at = index(part) {
            guard edits[at].value != value else { return }
            edits[at].value = value
            edits[at].isTyping = typing
            notice = nil
        } else if let base = record[part], base != value {
            edits.append(.init(part: part, value: value, bases: [base], isTyping: typing))
            notice = nil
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
        var left: [Edit] = [], addsFirst = false
        for var edit in edits {
            defer { if case .stage = edit.part, edit.problem == nil, !edit.isTyping { addsFirst = true } }
            if edit.isTyping || edit.isAside || edit.part == .order && addsFirst { left.append(edit); continue }
            guard let now = stored[edit.part] else {
                let isNew = edit.part.stageID.flatMap { index(.stage($0)) } != nil
                if !isNew, edit.isKept { edit.problem = .removed }
                if isNew || edit.isKept { left.append(edit) } else { notice = .init(stage: nil, words: Problem.removed.words) }
                continue
            }
            if Self.same(now, edit.value, edit.part) { continue }
            if edit.bases.contains(where: { Self.same(now, $0, edit.part) }) {
                if edit.problem == .changed || edit.problem == .removed { edit.problem = nil }
            } else if edit.isKept { edit.problem = .changed } else if let kept = goBack(edit, Self.changedElsewhere) { edit = kept } else { continue }
            left.append(edit)
        }
        edits = left
        lost.removeAll { edit in !left.contains { $0.part.stageID == edit.part.stageID } }
    }

    /// The edit that stays after a choice went back: a removed stage comes back with its typed text.
    private func goBack(_ edit: Edit, _ words: String) -> Edit? {
        notice = .init(stage: edit.part == .order ? nil : edit.part.stageID, words: words)
        guard case .stage(let id) = edit.part else { return nil }
        if removed?.id == id { removed = nil }
        // Only a text that the home never had is worth a new save.
        guard let before = edit.before, before != edit.bases[0], let now = stored?[edit.part], !now.isNull, now != before else { return nil }
        return .init(part: edit.part, value: before, bases: edit.bases, problem: edit.bases.contains(now) ? .failed(words) : .changed)
    }

    /// The places of the stages that both orders have.
    private static func same(_ a: PageJSON, _ b: PageJSON, _ part: WorkerTypePart) -> Bool {
        guard part == .order else { return a == b }
        return a.array.filter { b.array.contains($0) } == b.array.filter { a.array.contains($0) }
    }

    private func save() {
        guard !isClosed, sending == nil else { return }
        settle()
        guard let stored, let at = edits.firstIndex(where: { edit in
            guard !edit.isTyping, edit.problem == nil else { return false }
            // The stage of this edit goes first.
            return stored[edit.part] != nil
        }) else { return }
        edits[at].bases.append(edits[at].value)
        let edit = edits[at]
        var next = stored
        next.set(edit.part, to: edit.value, after: edit.after)
        sending = edit.part
        task = Task { await send(edit, next, from: stored) }
    }

    private func send(_ edit: Edit, _ next: WorkerTypeRecord, from old: WorkerTypeRecord) async {
        var reason: String?
        do { adopt(try await home.save(next, old)) }
        catch {
            reason = "Not saved"
            let isRefused = (error as? APIError)?.status == 409
            if isRefused || ServerActionFailure.mayBeDone(error) {
                // The home refuses the repeat of a save that worked too, so its record decides.
                if let now = try? await home.read() {
                    if isRefused, now != old { reason = nil }
                    if !isClosed { adopt(now) }
                } else if !isRefused { reason = ServerActionFailure.notConfirmed }
            } else { reason = ServerActionFailure.unsaved(ServerActionFailure.message(error)) }
        }
        guard !isClosed else { return }
        if let stored { home.saved(stored) }
        sending = nil
        task = nil
        if let reason, let at = index(edit.part), stored?[edit.part] != edits[at].value {
            if edits[at].isKept { edits[at].problem = .failed(reason) }
            else if let kept = goBack(edits[at], reason) { edits[at] = kept } else { edits.remove(at: at) }
        }
        save()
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
