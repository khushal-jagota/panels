import Foundation
import Observation

/// One agent program with its own modes, in the program's own words.
struct AgentProgram: Codable, Equatable, Identifiable, Sendable {
    struct Mode: Codable, Equatable, Identifiable, Sendable {
        let id: String
        let label: String
        /// When it asks.
        let detail: String
        var needsSandbox: Bool? = nil
    }
    /// A computer where the sandbox of the program cannot start.
    struct MissingSandbox: Codable, Equatable, Sendable {
        let computer: String
        /// Empty: the tools are there, and the system stops them.
        let tools: [String]
        let installCommand: String?
    }
    let program: String
    let label: String
    /// Empty: the program has no modes, and `detail` says what it does.
    let modes: [Mode]
    /// Nil: no modes, or a mode that the home does not know.
    let mode: String?
    let detail: String?
    let installed: Bool
    /// Its agents that work now.
    let working: Int
    let takesChange: String
    let missingSandbox: [MissingSandbox]
    var id: String { program }

    var chosen: Mode? { modes.first { $0.id == mode } }
    /// The computers to name under the row, in the mode that needs the sandbox.
    var sandboxNotes: [MissingSandbox] { chosen?.needsSandbox == true ? missingSandbox : [] }

    /// The row while a choice is on its way.
    func with(mode id: String?) -> AgentProgram {
        guard let next = modes.first(where: { $0.id == id }) else { return self }
        return .init(program: program, label: label, modes: modes, mode: next.id, detail: next.detail, installed: installed,
                     working: working, takesChange: takesChange, missingSandbox: missingSandbox)
    }

    /// What a change does to the agents that work now. `late` of them could not take it at once.
    func afterTheChange(late: Int) -> String? {
        guard working > 0 else { return nil }
        let agents = working == 1 ? "1 agent is at work." : "\(working) agents are at work."
        let waits = takesChange == "now" ? min(late, working) : working
        if waits == 0 { return "\(agents) The new mode counts now." }
        // A message that steers a running turn does not bring the new mode.
        let end = waits == 1 ? "it finishes what it does now" : "they finish what they do now"
        if waits == working { return "\(agents) \(waits == 1 ? "It takes" : "They take") the new mode after \(end)." }
        return "\(agents) \(waits) \(waits == 1 ? "takes" : "take") the new mode after \(end)."
    }
}

extension AgentProgram.MissingSandbox {
    /// The words of the web (`missingSandboxText`).
    func words(for program: String) -> String {
        "\(program)'s own sandbox \(tools.isEmpty ? "cannot start" : "is not set up") on \(computer), so it asks before almost everything there."
    }
}

struct AgentPrograms: Codable, Equatable, Sendable {
    let programs: [AgentProgram]
    /// After a change: the agents that take it after they finish what they do now.
    var waitsForNextMessage: [String: Int]? = nil
}

extension SettingsResources {
    /// A home from before the modes of the agent programs answers 404.
    static let agentPrograms = ResourceRegistration<AgentPrograms>(key: "/api/agent-access", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

extension APIClient {
    func setAgentProgramMode(_ program: String, mode: String) async throws -> AgentPrograms {
        struct Body: Encodable { let programs: [String: String] }
        var request = try self.request(try url("/api/agent-access"))
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(programs: [program: mode]))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(AgentPrograms.self, from: data)
    }
}

@MainActor @Observable final class AgentProgramsEditor {
    typealias Send = @MainActor (APIClient, String, String) async throws -> AgentPrograms
    /// The choice of a program that the home did not confirm yet.
    private(set) var chosen: [String: String] = [:]
    private(set) var notes: [String: String] = [:]
    private(set) var errors: [String: String] = [:]
    @ObservationIgnored private var latest: [String: Int] = [:]
    @ObservationIgnored private var attempts = 0
    @ObservationIgnored private let send: Send

    init(send: @escaping Send = { try await $0.setAgentProgramMode($1, mode: $2) }) { self.send = send }

    func choose(_ program: String, mode: String, using client: APIClient, resources: ResourceOwner) async {
        attempts += 1
        // Only the latest press of a program may move its row.
        let attempt = attempts, generation = resources.admissionGeneration
        latest[program] = attempt
        chosen[program] = mode
        errors[program] = nil
        notes = [:]
        do {
            let saved = try await send(client, program, mode)
            guard generation == resources.admissionGeneration else { return }
            resources.handle(SettingsResources.agentPrograms).accept(saved)
            guard latest[program] == attempt else { return }
            chosen[program] = nil
            notes[program] = saved.programs.first { $0.program == program }?.afterTheChange(late: saved.waitsForNextMessage?[program] ?? 0)
        } catch {
            guard generation == resources.admissionGeneration, latest[program] == attempt else { return }
            chosen[program] = nil
            errors[program] = ServerActionFailure.unsaved(ServerActionFailure.message(error))
        }
    }

    func reset() { chosen = [:]; notes = [:]; errors = [:]; latest = [:] }
}
