import Foundation
import Observation
import os

struct SettingsWorkers: Decodable, Sendable {
    let workers: [SettingsWorker]
    let chiefOfStaff: ChiefDetail
}
struct SettingsWorker: Decodable, Sendable, Identifiable {
    var id: String { workerType }
    let workerType: String
    let label: String
    let specialistSkillName: String
    let launchDefaults: EmployeeConfiguration
}
struct SettingsSkills: Decodable, Sendable { let skills: [ManagedSkill] }
struct SettingsWorkerTypes: Decodable, Sendable {
    struct Manifest: Decodable, Sendable {
        struct Stage: Decodable, Sendable {}
        let workerType: String
        let stages: [Stage]
    }
    let workerTypes: [Manifest]
}
struct SettingsModelWords: Equatable {
    let model: String
    let effort: String?
    /// Said after the reasoning, in a quieter tone.
    var account: String? = nil

    init(_ configuration: EmployeeConfiguration, in backend: TicketBackend?, backendLabel: String) {
        func set(_ value: String?) -> String? { value.flatMap { $0.isEmpty ? nil : $0 } }
        let id = set(configuration.employeeLaunchModel)
        model = ModelName.display(id, in: backend) ?? backendLabel
        let hasLevels = backend.map { !$0.efforts(for: id ?? $0.defaultModelId ?? "").isEmpty } ?? true
        effort = hasLevels ? set(configuration.employeeLaunchReasoningEffort) : nil
    }

    var text: String { [model, effort, account].compactMap { $0 }.joined(separator: " ") }

    /// The web's search: each word must be in the name, the model or the level.
    static func matches(_ search: String, in values: [String]) -> Bool {
        let text = values.joined(separator: " ").lowercased()
        return search.lowercased().split(whereSeparator: \.isWhitespace).allSatisfy { text.contains($0) }
    }
}
struct SettingsNotifications: Codable, Sendable {
    struct Subject: Codable, Sendable {
        struct Preference: Codable, Sendable, Identifiable {
            let id: String
            let label: String
            let description: String
            let enabled: Bool
        }
        let key: String
        let label: String
        let types: [Preference]
    }
    let subjects: [Subject]
    /// See `HomePushWay`.
    var iphonePush: String?
}
struct SettingsDangerousMode: Codable, Sendable { let enabled: Bool }
extension APIClient {
    func settingsWorkers() async throws -> SettingsWorkers { try await get("/api/workers") }
    func setNotificationPreference(subjectKey: String, type: String, enabled: Bool) async throws -> SettingsNotifications {
        struct Body: Encodable { let enabled: Bool }
        let endpoint = try url("/api/notifications/preferences").appending(component: subjectKey).appending(component: type)
        var request = try self.request(endpoint)
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(enabled: enabled))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(SettingsNotifications.self, from: data)
    }
    func managerLaunchDefaults() async throws -> EmployeeConfiguration { try await get("/api/managers/launch-defaults") }
    /// `editedFrom` is the setup that the person saw. The home refuses the save if it holds another one.
    func saveLaunchModel(_ next: EmployeeConfiguration, editedFrom: EmployeeConfiguration, for owner: LaunchModelOwner) async throws {
        /// The home wants every key, so a value that is not set goes as null.
        struct Setup: Encodable {
            let value: EmployeeConfiguration
            var editedFrom: EmployeeConfiguration?
            enum CodingKeys: String, CodingKey {
                case backend = "employee_backend", model = "employee_launch_model", effort = "employee_launch_reasoning_effort", account = "employee_account_id", editedFrom = "edited_from"
            }
            func encode(to encoder: Encoder) throws {
                var out = encoder.container(keyedBy: CodingKeys.self)
                try out.encode(value.employeeBackend, forKey: .backend)
                try out.encode(value.employeeLaunchModel, forKey: .model)
                try out.encode(value.employeeLaunchReasoningEffort, forKey: .effort)
                // An older home refuses a key that it does not know, and a home that knows it keeps the saved account.
                try out.encodeIfPresent(value.employeeAccountId, forKey: .account)
                if let editedFrom { try out.encode(Setup(value: editedFrom), forKey: .editedFrom) }
            }
        }
        var endpoint = try url("/api")
        for part in owner.path { endpoint.append(component: part) }
        var request = try self.request(endpoint)
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Setup(value: next, editedFrom: editedFrom))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
    func workerType(_ type: String) async throws -> WorkerTypeRecord {
        let (data, _) = try await responseData(SettingsResources.workerType(type).key)
        return try Self.decoder().decode(WorkerTypeRecord.self, from: data)
    }
    /// The home refuses the save if it holds another record than `editedFrom`.
    func saveWorkerType(_ next: WorkerTypeRecord, editedFrom: WorkerTypeRecord) async throws -> WorkerTypeRecord {
        guard case .object(var body) = next.raw else { throw URLError(.cannotParseResponse) }
        body["edited_from"] = editedFrom.raw
        var request = try self.request(try url("/api/worker-types"))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(PageJSON.object(body))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(WorkerTypeRecord.self, from: data)
    }
    func setDangerousMode(enabled: Bool) async throws -> SettingsDangerousMode {
        struct Body: Encodable { let enabled: Bool }
        var request = try self.request(try url("/api/dangerous-mode"))
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(enabled: enabled))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(SettingsDangerousMode.self, from: data)
    }
}
enum SettingsServerAddress {
    private static let key = "regularstaff.baseURL"

    /// A home keeps its first storage address. Its current network address can change.
    private struct Book: Codable, Sendable {
        struct Binding: Codable, Sendable {
            let storage: URL
            let proof: HomeLocation
            /// The move number of each address that the person left without a move of the home. An
            /// address that announced a move is not here.
            var left: [String: Int]?
        }
        var selected: SavedHome
        var homes: [String: Binding] = [:]
        var origins: [String: String] = [:]
        var connection: UUID?
    }

    // Draft edits and view updates ask for a storage key. Read the selection each time,
    // but decode it only when the saved bytes change, including after a background reply.
    private static let decoded = OSAllocatedUnfairLock(initialState: Optional<(Data, Book)>.none)

    private static func book(in defaults: UserDefaults) -> Book? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return decoded.withLock { cached in
            if let cached, cached.0 == data { return cached.1 }
            guard let book = try? JSONDecoder().decode(Book.self, from: data) else { return nil }
            cached = (data, book)
            return book
        }
    }

    /// A copied push registration belongs to the home at its latest verified address.
    static func latest(_ address: URL, in defaults: UserDefaults = .standard) -> URL {
        guard let book = book(in: defaults), let id = book.origins[LocalStore.origin(address)] else { return address }
        return book.homes[id]?.proof.address ?? address
    }

    /// It names one connection to one home, and each push pass belongs to one. It holds through a
    /// move that the home announced. Each other change of home makes a new one, also when the next
    /// home states the same ID or none.
    @MainActor static func connection(to address: URL, in defaults: UserDefaults = .standard) -> UUID? {
        guard var book = book(in: defaults), book.selected.address == address else { return nil }
        if let connection = book.connection { return connection }
        let connection = UUID()
        book.connection = connection
        guard let data = try? JSONEncoder().encode(book) else { return nil }
        defaults.set(data, forKey: key)
        return connection
    }

    static func storage(_ url: URL, in defaults: UserDefaults = .standard) -> URL {
        guard let book = book(in: defaults), let id = book.origins[LocalStore.origin(url)] else { return url }
        return book.homes[id]?.storage ?? url
    }

    static func saved(in defaults: UserDefaults = .standard) -> URL? { selection(in: defaults)?.address }

    static func selection(in defaults: UserDefaults = .standard) -> SavedHome? {
        if let book = book(in: defaults) { return book.selected }
        return legacyAddress(in: defaults).map { SavedHome(address: $0, revision: nil) }
    }

    private static func legacyAddress(in defaults: UserDefaults) -> URL? {
        guard let address = defaults.string(forKey: key) else { return nil }
#if DEBUG
        return validated(address) ?? fixtureOrigin(address)
#else
        return validated(address)
#endif
    }

    static func save(_ url: URL, in defaults: UserDefaults = .standard) {
        guard saved(in: defaults) != url else { return }
        defaults.set(url.absoluteString, forKey: key)
    }

    @MainActor static func select(_ home: SavedHome, newDeviceID: String? = nil, originalAddress: URL? = nil, announced: Bool = false, in defaults: UserDefaults = .standard) throws {
        var next = book(in: defaults) ?? Book(selected: home)
        if let proof = home.location {
            let prior = next.homes[proof.id]
            let origin = LocalStore.origin(home.address)
            var left = prior?.left ?? [:]
            // The person can always go back to an address that they left themselves.
            guard proof.address == home.address, proof.number >= (left.removeValue(forKey: origin) ?? prior?.proof.number ?? 0) else {
                throw URLError(.badServerResponse)
            }
            if let prior, !announced, originalAddress == nil, LocalStore.origin(prior.proof.address) != origin {
                left[LocalStore.origin(prior.proof.address)] = prior.proof.number
            }
            let first = originalAddress ?? home.address
            let occupied = next.homes.values.contains { LocalStore.origin($0.storage) == LocalStore.origin(first) }
            let storage = prior?.storage ?? (occupied ? URL(string: "https://\(UUID().uuidString).invalid")! : first)
            if let originalAddress { next.origins[LocalStore.origin(originalAddress)] = proof.id }
            next.origins[origin] = proof.id
            next.homes[proof.id] = .init(storage: storage, proof: proof, left: left.isEmpty ? nil : left)
        } else if next.homes.values.contains(where: { LocalStore.origin($0.storage) == LocalStore.origin(home.address) }) {
            throw URLError(.badServerResponse)
        }
        let same = next.selected.address == home.address && next.selected.location?.id == home.location?.id
        if !announced, originalAddress == nil, !same { next.connection = UUID() }
        next.selected = home
        let data = try JSONEncoder().encode(next)
#if os(iOS)
        if defaults === UserDefaults.standard { try SharedServerAddress.publish(home) }
#endif
        if let newDeviceID {
            do { try NativeClientIdentity.adopt(newDeviceID) }
            catch {
#if os(iOS)
                if let old = selection(in: defaults) { try SharedServerAddress.publish(old) }
                else { try SharedServerAddress.forget() }
#endif
                throw error
            }
        }
        if home.location?.needsUpdate == true { NativeBuildGate.requireUpdate(home.address) }
        defaults.set(data, forKey: key)
    }

    /// A late check cannot bring back a home that the person left, even after A → B → A.
    @MainActor static func confirm(_ proof: HomeLocation, replacing saved: SavedHome,
                                   in defaults: UserDefaults = .standard) throws {
        try Task.checkCancellation()
        guard saved.location == nil ? saved.address == proof.address : saved.accepts(proof) else {
            throw URLError(.cannotConnectToHost)
        }
        let current = selection(in: defaults)
        if current != saved {
            // Parallel reads can all have started before the first one learned the identity.
            guard saved.address == proof.address, let known = current?.location,
                  known.address == proof.address, known.id == proof.id, known.number >= proof.number else {
                throw CancellationError()
            }
            return
        }
        if saved.location != proof {
            try select(SavedHome(address: proof.address, location: proof), announced: true, in: defaults)
        }
    }

    @MainActor static func resolve(_ saved: SavedHome, session: URLSession = HomeLocation.anonymous) async throws -> URL {
        guard let location = saved.location else { return saved.address }
        if location.needsUpdate { return saved.address }
        let proof = try await location.resolve(session: session)
        try confirm(proof, replacing: saved)
        return proof.address
    }

    static func forget(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key)
    }

    /// A bare name means HTTPS, as a Tailscale address is. The saved server keeps its saved
    /// spelling, and a new one gets one spelling.
    static func typed(_ text: String, in defaults: UserDefaults = .standard) -> URL? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = validated(text.contains("://") ? text : "https://" + text) else { return nil }
        let server = LocalStore.origin(url)
        if let saved = saved(in: defaults), LocalStore.origin(saved) == server { return saved }
        return URL(string: server)
    }

    static func validated(_ text: String) -> URL? {
        guard let components = originComponents(text), components.scheme == "https" else { return nil }
        return components.url
    }

#if DEBUG
    static func fixtureOrigin(_ text: String) -> URL? {
        guard let components = originComponents(text), components.scheme == "http",
              ["localhost", "127.0.0.1"].contains(components.host) else { return nil }
        return components.url
    }
#endif

    private static func originComponents(_ text: String) -> URLComponents? {
        guard let components = URLComponents(string: text.trimmingCharacters(in: .whitespacesAndNewlines)),
              let host = components.host, !host.isEmpty,
              components.user == nil, components.password == nil,
              components.query == nil, components.fragment == nil,
              components.path.isEmpty || components.path == "/" else { return nil }
        return components
    }
}

enum SettingsResources {
    static let workers = ResourceRegistration<SettingsWorkers>(key: "/api/workers")
    static let workerTypes = ResourceRegistration<SettingsWorkerTypes>(key: "/api/worker-types?supported=true")
    static func workerType(_ type: String) -> ResourceRegistration<WorkerTypeRecord> {
        .init(key: "/api/worker-types/" + (type.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(["_", "-"])) ?? type),
              versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    }
    static let managerDefaults = ResourceRegistration<EmployeeConfiguration>(key: "/api/managers/launch-defaults", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let skills = ResourceRegistration<SettingsSkills>(key: "/api/skills")
    static let notifications = ResourceRegistration<SettingsNotifications>(key: "/api/notifications/settings", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let dangerousMode = ResourceRegistration<SettingsDangerousMode>(key: "/api/dangerous-mode", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

enum LaunchModelOwner: Hashable, Sendable {
    case boss, manager, workerType(String)

    var path: [String] {
        switch self {
        case .boss: ["managers", "chief", "launch-defaults"]
        case .manager: ["managers", "launch-defaults"]
        case .workerType(let type): ["workers", type, "launch-defaults"]
        }
    }
    func stored(_ client: APIClient) async throws -> EmployeeConfiguration? {
        switch self {
        case .boss: try await client.settingsWorkers().chiefOfStaff.launchDefaults
        case .manager: try await client.managerLaunchDefaults()
        case .workerType(let type): try await client.settingsWorkers().workers.first { $0.workerType == type }?.launchDefaults
        }
    }
    @MainActor func refresh(_ resources: ResourceOwner) async {
        if self == .manager { await resources.handle(SettingsResources.managerDefaults).refreshNow() }
        else { await resources.handle(SettingsResources.workers).refreshNow() }
    }
}

/// The save keeps the setup from when the sheet opened, so that a choice made somewhere else in
/// the meantime is not lost.
@MainActor final class LaunchModelSave {
    enum Refusal: LocalizedError {
        case changedElsewhere, refused
        var errorDescription: String? { self == .changedElsewhere ? "Not saved. This changed somewhere else." : "Not saved" }
    }
    let owner: LaunchModelOwner
    private(set) var opened: EmployeeConfiguration
    private var sent: EmployeeConfiguration?

    init(_ owner: LaunchModelOwner, opened: EmployeeConfiguration) { self.owner = owner; self.opened = opened }

    /// An edit of the level alone keeps the saved model's own ID. The home needs a named model,
    /// so one that was never set goes with its name.
    func next(_ picks: ModelChoice, on card: TicketBackend, accounts: AgentAccounts? = nil) -> EmployeeConfiguration? {
        guard let row = picks.picked(in: card) else { return nil }
        let saved = card.backendKey == opened.employeeBackend ? opened.employeeLaunchModel : nil
        let model = saved.flatMap { card.keeps($0, picked: row.id) ? $0 : nil } ?? row.id
        return .init(employeeBackend: card.backendKey, employeeLaunchModel: model, employeeLaunchReasoningEffort: picks.effort.isEmpty ? nil : picks.effort,
                     employeeAccountId: card.accountToSave(replacing: opened.employeeAccountId, of: opened.employeeBackend, in: accounts))
    }

    func isStored(_ next: EmployeeConfiguration, using client: APIClient) async throws -> Bool {
        let stored = try await owner.stored(client)
        // The answer was lost, but the save arrived. The next one starts from it.
        if let stored, stored == sent { opened = stored }
        return stored == next
    }

    func send(_ next: EmployeeConfiguration, using client: APIClient) async throws {
        sent = next
        do { try await client.saveLaunchModel(next, editedFrom: opened, for: owner) }
        catch let refusal as APIError where refusal.status == 409 {
            // The home also refuses a repeat of a save that worked, so its record decides.
            guard let stored = try await owner.stored(client) else { throw refusal }
            if stored == next { return }
            if stored == opened { throw Refusal.refused }
            opened = stored
            throw Refusal.changedElsewhere
        }
    }
}

@MainActor @Observable final class DangerousModeEditor {
    private(set) var isSaving = false
    private(set) var error: String?
    private var failedChange: Bool?
    private let resource: ResourceRegistration<SettingsDangerousMode>
    private let send: @MainActor (APIClient, Bool) async throws -> SettingsDangerousMode

    init(_ resource: ResourceRegistration<SettingsDangerousMode> = SettingsResources.dangerousMode,
         send: @escaping @MainActor (APIClient, Bool) async throws -> SettingsDangerousMode = { try await $0.setDangerousMode(enabled: $1) }) {
        self.resource = resource; self.send = send
    }
    static func connections() -> DangerousModeEditor {
        .init(ConnectionResources.dangerousMode) { try await $0.setConnectionDangerousMode(enabled: $1) }
    }

    func save(enabled: Bool, using client: APIClient, resources: ResourceOwner) async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        failedChange = nil
        let generation = resources.admissionGeneration
        defer { isSaving = false }
        do {
            let result = try await send(client, enabled)
            guard generation == resources.admissionGeneration else { return }
            resources.handle(resource).accept(result)
        } catch {
            guard generation == resources.admissionGeneration else { return }
            self.error = ServerActionFailure.message(error)
            failedChange = enabled
        }
    }

    func retry(using client: APIClient, resources: ResourceOwner) async {
        guard let enabled = failedChange else { return }
        await save(enabled: enabled, using: client, resources: resources)
    }

    func resetError() { error = nil; failedChange = nil }
}

@MainActor @Observable final class NotificationPreferenceEditor {
    private struct Change {
        let subjectKey: String
        let type: String
        let enabled: Bool
    }
    private(set) var isSaving = false
    private(set) var error: String?
    private var failedChange: Change?

    func save(subjectKey: String, type: String, enabled: Bool, using client: APIClient, resources: ResourceOwner) async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        failedChange = nil
        let change = Change(subjectKey: subjectKey, type: type, enabled: enabled)
        let generation = resources.admissionGeneration
        defer { isSaving = false }
        do {
            let result = try await client.setNotificationPreference(subjectKey: subjectKey, type: type, enabled: enabled)
            guard generation == resources.admissionGeneration else { return }
            resources.handle(SettingsResources.notifications).accept(result)
        } catch {
            guard generation == resources.admissionGeneration else { return }
            self.error = ServerActionFailure.message(error)
            failedChange = change
        }
    }

    func retry(using client: APIClient, resources: ResourceOwner) async {
        guard let change = failedChange else { return }
        await save(subjectKey: change.subjectKey, type: change.type, enabled: change.enabled, using: client, resources: resources)
    }

    func failure(subjectKey: String, type: String) -> String? {
        guard let failedChange, failedChange.subjectKey == subjectKey, failedChange.type == type else { return nil }
        return error
    }

    func resetError() { error = nil; failedChange = nil }
}

enum TaskTypeName {
    /// Agents read the saved name "New Worker type" in the `panels` command.
    static func shown(_ label: String) -> String {
        label == "New Worker type" ? "New task type" : label
    }
}
