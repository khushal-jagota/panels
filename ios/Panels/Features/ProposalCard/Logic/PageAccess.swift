import Foundation
import Observation

/// HTML of an agent. It is closed while the agent that wrote it asks first.
struct FiledHTML: Equatable, Sendable {
    var text: String
    var isClosed = false
    var films: [String] = []
    /// The modes at the time of the read.
    var access: String? = nil

    /// On the phone, one line stands before the HTML.
    private struct Mark: Codable { let isClosed: Bool; let access: String?; let films: [String]? }
    var saved: Data {
        get throws { try JSONEncoder().encode(Mark(isClosed: isClosed, access: access, films: films.isEmpty ? nil : films)) + Data("\n".utf8) + Data(text.utf8) }
    }
    init(text: String, isClosed: Bool = false, access: String? = nil) { self.text = text; self.isClosed = isClosed; self.access = access }
    init?(saved: Data) {
        guard let end = saved.firstIndex(of: UInt8(ascii: "\n")), let mark = try? JSONDecoder().decode(Mark.self, from: saved[..<end]) else { return nil }
        self.init(text: String(decoding: saved[saved.index(after: end)...], as: UTF8.self), isClosed: mark.isClosed, access: mark.access)
        films = mark.films ?? []
    }

    func isCurrent(_ now: AgentsAskFirst?) -> Bool {
        guard let now else { return false }
        return now.asksFirst ? access == now.version : !isClosed
    }
    var closed: FiledHTML { .init(text: text, isClosed: true, access: access) }
}

/// Whether an agent program asks first. The version changes with each mode.
struct AgentsAskFirst: Codable, Equatable, Sendable {
    let asksFirst: Bool
    let version: String
    /// A home from before the modes closes no page.
    static let never = AgentsAskFirst(asksFirst: false, version: "")
    static let resource = ResourceRegistration<AgentsAskFirst>(key: "/api/agent-access/asks-first", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

/// What the home last said about the modes. A page that the phone kept is right only for these.
@MainActor @Observable final class PageAccess {
    static let shared = PageAccess()
    private var heard: [String: AgentsAskFirst] = [:]
    @ObservationIgnored private var asking: [String: Task<AgentsAskFirst?, Never>] = [:]
    @ObservationIgnored private var failed: [String: ContinuousClock.Instant] = [:]
    nonisolated private static let copyID = "agents-ask-first", copyPath = "/agents-ask-first"

    /// Nil until the home answered since the app started.
    func heard(_ server: String) -> AgentsAskFirst? { heard[server] }

    func hear(_ now: AgentsAskFirst, server: String) {
        guard heard[server] != now else { return }
        heard[server] = now
        Task.detached(priority: .utility) {
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("page-access-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: file) }
            guard let data = try? JSONEncoder().encode(now), (try? data.write(to: file)) != nil else { return }
            await ArtifactCopies.shared.save(server: server, id: Self.copyID, main: Self.copyPath, path: Self.copyPath, file: file, etag: nil)
        }
    }

    /// Each start asks the home once, because a mode can change while the app is closed.
    func now(_ api: APIClient) async -> AgentsAskFirst? {
        let server = LocalStore.server(api.baseURL)
        if let known = heard[server] { return known }
        if let task = asking[server] { return await task.value }
        if let at = failed[server], at.duration(to: .now) < .seconds(10) { return await last(server) }
        let task = Task<AgentsAskFirst?, Never> {
            do { hear(try await api.get(AgentsAskFirst.resource.key), server: server) }
            catch let error as APIError where error.status == 404 { hear(.never, server: server) }
            catch { failed[server] = .now }
            return await last(server)
        }
        asking[server] = task
        defer { asking[server] = nil }
        return await task.value
    }

    /// Without a connection, the last answer counts.
    func last(_ server: String) async -> AgentsAskFirst? {
        if let known = heard[server] { return known }
        guard await ArtifactCopies.shared.open(server: server, id: Self.copyID) != nil,
              let data = await ArtifactCopies.shared.data(server: server, id: Self.copyID, path: Self.copyPath) else { return nil }
        return try? JSONDecoder().decode(AgentsAskFirst.self, from: data)
    }
}
