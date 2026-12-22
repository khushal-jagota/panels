import Foundation
import Observation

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
/// The Worker types that this home can start, for the number of stages of each.
struct SettingsWorkerTypes: Decodable, Sendable {
    struct Manifest: Decodable, Sendable {
        struct Stage: Decodable, Sendable {}
        let workerType: String
        let stages: [Stage]
    }
    let workerTypes: [Manifest]
}
/// What a launch uses, in words: the model, or its backend when none is set, and the reasoning
/// level. Nothing stands in for a level that is not set, or that the model does not have.
struct SettingsModelWords: Equatable {
    let model: String
    let effort: String?

    init(_ configuration: EmployeeConfiguration, in backend: TicketBackend?, backendLabel: String) {
        func set(_ value: String?) -> String? { value.flatMap { $0.isEmpty ? nil : $0 } }
        let id = set(configuration.employeeLaunchModel)
        model = ModelName.display(id, in: backend) ?? backendLabel
        let hasLevels = backend.map { !$0.efforts(for: id ?? $0.defaultModelId ?? "").isEmpty } ?? true
        effort = hasLevels ? set(configuration.employeeLaunchReasoningEffort) : nil
    }

    var text: String { [model, effort].compactMap { $0 }.joined(separator: " ") }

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
}
/// The owner's Dangerous mode switch. Only the owner can change it.
struct SettingsDangerousMode: Codable, Sendable { let enabled: Bool }
extension APIClient {
    func settingsWorkers() async throws -> SettingsWorkers { try await get("/api/workers") }
    func settingsSkills() async throws -> SettingsSkills { try await get("/api/skills") }
    func settingsNotifications() async throws -> SettingsNotifications { try await get("/api/notifications/settings") }
    func settingsDangerousMode() async throws -> SettingsDangerousMode { try await get("/api/dangerous-mode") }
    func setNotificationPreference(subjectKey: String, type: String, enabled: Bool) async throws -> SettingsNotifications {
        struct Body: Encodable { let enabled: Bool }
        let endpoint = try url("/api/notifications/preferences").appending(component: subjectKey).appending(component: type)
        var request = try self.request(endpoint)
        request.httpMethod = "PUT"
        request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(enabled: enabled))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(SettingsNotifications.self, from: data)
    }
    func setDangerousMode(enabled: Bool) async throws -> SettingsDangerousMode {
        struct Body: Encodable { let enabled: Bool }
        var request = try self.request(try url("/api/dangerous-mode"))
        request.httpMethod = "PUT"
        request.timeoutInterval = 25
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(enabled: enabled))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(SettingsDangerousMode.self, from: data)
    }
}
enum SettingsServerAddress {
    private static let key = "panels.baseURL"

    static func saved(in defaults: UserDefaults = .standard) -> URL? {
        guard let address = defaults.string(forKey: key) else { return nil }
#if DEBUG
        return validated(address) ?? fixtureOrigin(address)
#else
        return validated(address)
#endif
    }

    static func save(_ url: URL, in defaults: UserDefaults = .standard) {
        defaults.set(url.absoluteString, forKey: key)
    }

    /// After Remove: the app opens at first launch.
    static func forget(in defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key)
    }

    /// What a person typed, pasted or scanned. A bare name means HTTPS, as a Tailscale address
    /// is. The saved server keeps its saved spelling, and a new one gets one spelling.
    static func typed(_ text: String, in defaults: UserDefaults = .standard) -> URL? {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = validated(text.contains("://") ? text : "https://" + text) else { return nil }
        let server = LocalStore.server(url)
        if let saved = saved(in: defaults), LocalStore.server(saved) == server { return saved }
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
    static let managerDefaults = ResourceRegistration<EmployeeConfiguration>(key: "/api/managers/launch-defaults", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let skills = ResourceRegistration<SettingsSkills>(key: "/api/skills")
    static let notifications = ResourceRegistration<SettingsNotifications>(key: "/api/notifications/settings", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
    static let dangerousMode = ResourceRegistration<SettingsDangerousMode>(key: "/api/dangerous-mode", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

/// The Dangerous mode switch keeps the confirmed value until the server accepts a change.
/// `error` is the reason the last change failed; the switch's row shows it.
@MainActor @Observable final class DangerousModeEditor {
    private(set) var isSaving = false
    private(set) var error: String?
    private var failedChange: Bool?

    func save(enabled: Bool, using client: APIClient, resources: ResourceOwner) async {
        guard !isSaving else { return }
        isSaving = true
        error = nil
        failedChange = nil
        let generation = resources.admissionGeneration
        defer { isSaving = false }
        do {
            let result = try await client.setDangerousMode(enabled: enabled)
            guard generation == resources.admissionGeneration else { return }
            resources.handle(SettingsResources.dangerousMode).accept(result)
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

/// Preference writes retain the confirmed catalogue until the server accepts a change.
/// `error` is the reason the last change failed; `failure(subjectKey:type:)` gives it to that switch's row.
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
