import Foundation

/// One part of a Worker type that a person can change. `nil` as the stage of the guidance is
/// the text across the workflow.
enum WorkerTypePart: Hashable, Sendable {
    case guidance(String?), questions(String), name(String), ownership(String)
    /// The stage itself, with its result field: a stage that a person adds, removes or puts back.
    case stage(String)
    case order

    var stageID: String? {
        switch self {
        case .guidance(let id): id
        case .questions(let id), .name(let id), .ownership(let id), .stage(let id): id
        case .order: nil
        }
    }
}

/// One Worker type as the home sent it. The home wants the full record back, so this keeps the
/// parts that the app does not know.
struct WorkerTypeRecord: Codable, Equatable, Sendable {
    private(set) var raw: PageJSON

    init(raw: PageJSON) { self.raw = raw }
    init(from decoder: Decoder) throws { raw = try PageJSON(from: decoder) }
    func encode(to encoder: Encoder) throws { try raw.encode(to: encoder) }

    struct Stage: Identifiable, Equatable, Sendable {
        let raw: PageJSON
        var id: String { raw["id"].text }
        var name: String { raw["label"].text }
        var guidance: String { raw["instructions"].text }
        var questions: [String] { raw["review_questions"].array.map(\.text) }
        var ownership: String { raw["ownership_mode"].text }
        var isPaired: Bool { ownership == "user" || ownership == "paired" }
        var isCommand: Bool { ownership == "command" }
        var isDone: Bool { raw["is_terminal"].bool == true }
        /// Brief stays first and Done stays last.
        var canMove: Bool { !isDone && id != "needs_brief" }
        fileprivate var field: String { raw["gating_field"].text }
        /// The value of a part of this stage.
        subscript(part: WorkerTypePart) -> PageJSON? {
            switch part {
            case .guidance: .string(guidance)
            case .questions: .array(questions.map(PageJSON.string))
            case .name: .string(name)
            case .ownership: .string(ownership)
            case .stage, .order: nil
            }
        }
    }

    var label: String { raw["label"].text }
    var skillName: String { raw["profile"]["specialist_skill"].text }
    var guidance: String { raw["guidance"].text }
    var stages: [Stage] { raw["stages"].array.map(Stage.init) }
    func stage(_ id: String) -> Stage? { stages.first { $0.id == id } }

    /// The value of a part. Nil if its stage is not here. A stage that is not here has the value null.
    subscript(part: WorkerTypePart) -> PageJSON? {
        switch part {
        case .order: return .array(stages.map { .string($0.id) })
        case .guidance(nil): return .string(guidance)
        case .stage(let id):
            guard let stage = stage(id) else { return .null }
            return .object(["stage": stage.raw, "field": raw["fields"].array.first { $0.id == stage.field } ?? .null])
        case .guidance(let id?), .questions(let id), .name(let id), .ownership(let id): return stage(id)?[part]
        }
    }

    /// `after` is the stage above a new one.
    mutating func set(_ part: WorkerTypePart, to value: PageJSON, after: String? = nil) {
        switch part {
        case .guidance(nil): raw["guidance"] = value
        case .guidance(let id?): change(id) { $0["instructions"] = value }
        case .questions(let id): change(id) { $0 = $0.without("review_questions"); if !value.array.isEmpty { $0["review_questions"] = value } }
        case .ownership(let id): change(id) { $0["ownership_mode"] = value }
        case .name(let id):
            // The result of a stage has the name of the stage. The IDs never change.
            guard let field = stage(id)?.field else { return }
            change(id) { $0["label"] = value }
            raw["fields"] = .array(raw["fields"].array.map { $0.id == field ? $0.setting("label", value) : $0 })
        case .order:
            // Stages that the order does not name keep their places.
            let here = stages, ids = value.array.map(\.text).filter { id in here.contains { $0.id == id } }
            var next = ids.makeIterator()
            setStages(here.map { ids.contains($0.id) ? stage(next.next()!)!.raw : $0.raw })
        case .stage(let id):
            var all = raw["stages"].array
            let old = all.firstIndex { $0.id == id }
            if let old { let field = Stage(raw: all[old]).field; raw["fields"] = .array(raw["fields"].array.filter { $0.id != field }) }
            if value.isNull { if let old { all.remove(at: old) } }
            else {
                if !value["field"].isNull { raw["fields"] = .array(raw["fields"].array + [value["field"]]) }
                let done = all.firstIndex { Stage(raw: $0).isDone } ?? all.count
                if let old { all[old] = value["stage"] }
                else { all.insert(value["stage"], at: min(done, after.flatMap { id in all.firstIndex { $0.id == id } }.map { $0 + 1 } ?? done)) }
            }
            setStages(all)
        }
    }

    private mutating func change(_ id: String, _ body: (inout PageJSON) -> Void) {
        raw["stages"] = .array(raw["stages"].array.map { var stage = $0; if stage.id == id { body(&stage) }; return stage })
    }

    /// The result fields follow the order of the stages.
    private mutating func setStages(_ next: [PageJSON]) {
        raw["stages"] = .array(next)
        let fields = raw["fields"].array, used = stages.map(\.field)
        raw["fields"] = .array(used.compactMap { id in fields.first { $0.id == id } } + fields.filter { !used.contains($0.id) })
    }
}

private extension PageJSON {
    func without(_ key: String) -> PageJSON {
        guard case .object(var all) = self else { return self }
        all[key] = nil
        return .object(all)
    }
}
