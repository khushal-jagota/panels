import Foundation
import Observation

/// The Ticket, Manager or The Boss that a move takes to another machine. The Boss has no id.
struct WorkMoveOwner: Codable, Hashable, Sendable {
    let kind: String
    let id: String?
    init(_ target: Principal) { kind = target.kind; id = target.kind == "chief" ? nil : target.id }

    var idleTitle: String { kind == "chief" ? "Move the Boss" : "Move this \(noun)" }
    fileprivate var noun: String {
        switch kind {
        case "chief": "the Boss"
        case "manager": RoleName.manager
        default: "Ticket"
        }
    }
}

/// The server keeps each move's record, so a move shows after a relaunch and on every device.
struct WorkMoveOperation: Codable, Equatable, Sendable {
    struct Phase: Codable, Equatable, Sendable {
        let phase: String
        let startedAtMs: Double
        let finishedAtMs: Double?
    }
    struct Result: Codable, Equatable, Sendable {
        let moved: Bool
        let error: String?
    }
    struct Item: Codable, Equatable, Sendable {
        let conversationId: String?
        let owner: WorkMoveOwner
        var title: String? = nil
        let phase: String
        let phases: [Phase]
        let result: Result?
    }
    let operationId: String
    let machineId: String
    var everything: Bool? = nil
    let startedAtMs: Double
    let finishedAtMs: Double?
    let items: [Item]
}
struct WorkMoveOperations: Codable, Sendable { let operations: [WorkMoveOperation] }

/// One owner's newest move. The steps, limits and words match web/src/lib/machines/workMoves.ts.
struct WorkMoveProgress: Equatable, Sendable {
    enum StepState: Equatable, Sendable { case pending, active, done, failed, skipped }
    struct Step: Identifiable, Equatable, Sendable {
        let id: Int
        let state: StepState
        let ms: Double?
        let slow: Bool
    }
    static let slowAfterMs: [Double] = [5_000, 15_000, 3_000, 30_000, 15_000]
    static func label(step: Int, destination: String) -> String {
        ["Stop the turn", "Check work is pushed", "Switch to \(destination)", "Prepare the workspace", "Start the conversation"][step]
    }

    let operation: WorkMoveOperation
    let item: WorkMoveOperation.Item

    /// A bulk move from the web also carries the progress of each owner in it.
    init?(_ operations: [WorkMoveOperation], owner: WorkMoveOwner) {
        let own = operations.filter { $0.items.contains { $0.owner == owner } }
        guard let operation = own.max(by: { $0.startedAtMs < $1.startedAtMs }),
              let item = operation.items.first(where: { $0.owner == owner }) else { return nil }
        self.operation = operation; self.item = item
    }

    var active: Bool { operation.finishedAtMs == nil && item.result == nil }
    var error: String? { item.result?.error }
    /// The work stayed where it was, so the same move can run again.
    var canRetry: Bool { error != nil && item.result?.moved == false }

    /// A bulk move runs one item after another. An item that did not start waits its turn.
    private var waiting: Bool {
        item.result == nil && item.phase == "queued" && item.conversationId == nil
            && operation.items.first { $0.result == nil }?.owner != item.owner
    }

    private static let steps = ["stopping": 0, "verifying": 1, "recording": 2, "recovering": 3, "starting": 4]
    /// The first queued phase is the first step. A later one is the prompt that waits at the
    /// destination, which is the last step.
    private func step(ofPhaseAt index: Int) -> Int? {
        let phase = item.phases[index].phase
        return phase == "queued" ? (index == 0 ? 0 : 4) : Self.steps[phase]
    }
    private var currentStep: Int? {
        guard item.result == nil, !waiting else { return nil }
        return item.phase == "queued" ? (item.conversationId == nil ? 0 : 4) : Self.steps[item.phase]
    }
    /// The step that ran when the move failed. Nil when it failed before a step ran.
    private var failedStep: Int? {
        guard error != nil else { return nil }
        let last = item.phases.count - (item.phases.last?.phase == "failed" ? 1 : 0) - 1
        guard last >= 0, !(last == 0 && item.phases[0].phase == "queued") else { return nil }
        return step(ofPhaseAt: last)
    }

    /// `now` is nil until the home confirms the move. A phase that runs then has no time.
    func steps(now: Double?) -> [Step] {
        var ms = [Double?](repeating: nil, count: Self.slowAfterMs.count)
        if !waiting {
            for (index, phase) in item.phases.enumerated() {
                guard let step = step(ofPhaseAt: index), let end = phase.finishedAtMs ?? now else { continue }
                ms[step] = (ms[step] ?? 0) + max(0, end - phase.startedAtMs)
            }
        }
        let current = currentStep, failed = failedStep
        return Self.slowAfterMs.indices.map { index in
            let state: StepState = if let result = item.result {
                if result.error != nil {
                    if let failed { index < failed ? .done : index == failed ? .failed : .skipped } else { .skipped }
                } else { result.moved ? .done : .skipped }
            } else if let current { index < current ? .done : index == current ? .active : .pending } else { .pending }
            let shown = state == .pending || state == .skipped ? nil : ms[index]
            return Step(id: index, state: state, ms: shown, slow: state == .active && (shown ?? 0) > Self.slowAfterMs[index])
        }
    }

    /// From the first phase to the last, or to now while the move runs.
    func totalMs(now: Double) -> Double {
        let end = item.result == nil ? now : item.phases.last.map { $0.finishedAtMs ?? $0.startedAtMs } ?? now
        return max(0, end - (item.phases.first?.startedAtMs ?? now))
    }

    func title(destination: String) -> String {
        guard let result = item.result else { return "Moving to \(destination)" }
        if result.error != nil { return result.moved ? "Moved, but \(destination) did not start" : "Not moved" }
        return result.moved ? "Moved to \(destination)" : "Already on \(destination)"
    }

    /// What the User does after a failure. It says that the turn stopped only if it did.
    func nextStep(source: String?) -> String? {
        guard let result = item.result, result.error != nil else { return nil }
        if result.moved { return "Nothing was lost. Fix the problem above, then choose “New conversation” on this \(item.owner.noun)." }
        let stopped = item.phases.contains { $0.phase == "stopping" } ? " The turn on \(source ?? "the source machine") is stopped." : ""
        return "Nothing was lost.\(stopped) Fix the problem above, then try again."
    }

    /// Tenths from the start: `12.3s`, then `1m 04.3s`.
    static func duration(_ ms: Double) -> String {
        let tenths = max(0, Int(ms / 100))
        if tenths < 600 { return "\(tenths / 10).\(tenths % 10)s" }
        let rest = tenths % 600
        return "\(tenths / 600)m \(rest < 100 ? "0" : "")\(rest / 10).\(rest % 10)s"
    }
}

/// The moves that this phone started or saw run, each with the machine it left. The server does
/// not record that machine. A finished move stays here until its sheet closes, so a failure
/// still shows if it came while the app was closed. A running move never depends on this.
@MainActor @Observable final class WorkMoveMemory {
    static let shared = WorkMoveMemory()
    private static let key = "workMoves.watched"
    @ObservationIgnored private let defaults: UserDefaults
    private var sources: [String: String]
    /// The moves that the home confirmed since the app opened. Before that, a saved copy can be old.
    private(set) var confirmed: Set<String> = []
    func confirm(_ operationID: String) { confirmed.insert(operationID) }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        sources = defaults.dictionary(forKey: Self.key) as? [String: String] ?? [:]
    }
    func watches(_ operationID: String) -> Bool { sources[operationID] != nil }
    func source(_ operationID: String) -> String? { sources[operationID].flatMap { $0.isEmpty ? nil : $0 } }
    /// The first sight counts. A later one can come after the work changed its machine.
    func watch(_ operation: WorkMoveOperation, currentMachineID: String?) {
        guard sources[operation.operationId] == nil else { return }
        sources[operation.operationId] = currentMachineID == operation.machineId ? "" : currentMachineID ?? ""
        defaults.set(sources, forKey: Self.key)
    }
    func forget(_ operationID: String) {
        guard sources.removeValue(forKey: operationID) != nil else { return }
        defaults.set(sources, forKey: Self.key)
    }
}

enum WorkMoveResources {
    static let operations = ResourceRegistration<WorkMoveOperations>(key: "/api/work-moves/operations")
}

struct WorkMoveEverything: Equatable, Sendable {
    let operation: WorkMoveOperation

    init?(_ operations: [WorkMoveOperation], machineID: String) {
        guard let newest = operations.filter({ $0.everything == true && $0.machineId == machineID })
            .max(by: { $0.startedAtMs < $1.startedAtMs }) else { return nil }
        operation = newest
    }

    var active: Bool { operation.finishedAtMs == nil && operation.items.contains { $0.result == nil } }
    var attention: Int { operation.items.filter { $0.result?.error != nil }.count }
    var activeIndex: Int? { active ? operation.items.firstIndex { $0.result == nil } : nil }
    var count: String { "\(min(operation.items.filter { $0.result != nil }.count + 1, operation.items.count)) of \(operation.items.count)" }
    func totalMs(now: Double) -> Double { max(0, (operation.finishedAtMs ?? now) - operation.startedAtMs) }

    func title(destination: String) -> String {
        if active { return "Moving everything" }
        let moved = operation.items.filter { $0.result != nil }.count - attention
        return attention == 0 ? "Moved \(moved) to \(destination)" : "\(moved) moved, \(attention) need attention"
    }
    func progress(_ item: WorkMoveOperation.Item) -> WorkMoveProgress? { WorkMoveProgress([operation], owner: item.owner) }
}

extension APIClient {
    func moveEverything(to machineID: String) async throws -> WorkMoveOperation {
        struct Body: Encodable { let machineId: String }
        let data = try await reviewWrite("/api/work-moves/operations", body: Body(machineId: machineID))
        return try Self.decoder().decode(WorkMoveOperation.self, from: data)
    }
    /// The server accepts the move and runs it on its own. Its record then carries the progress.
    func moveWork(_ owner: WorkMoveOwner, to machineID: String) async throws -> WorkMoveOperation {
        struct Body: Encodable { let owner: WorkMoveOwner; let machineId: String }
        let data = try await reviewWrite("/api/work-moves/operations", body: Body(owner: owner, machineId: machineID))
        return try Self.decoder().decode(WorkMoveOperation.self, from: data)
    }
}
