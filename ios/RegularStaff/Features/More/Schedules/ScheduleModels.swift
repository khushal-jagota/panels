import Foundation

struct ScheduleGroup: Decodable, Sendable, Identifiable {
    var id: String { managerId }
    let manager: String
    let managerId: String
    let schedules: [SavedSchedule]
    var charts: [ChartSchedule]?
}

struct SavedSchedule: Decodable, Sendable {
    struct Timing: Decodable, Sendable {
        enum Repeat: Sendable, Equatable { case once(String), daily, weekly([String]) }
        let zone: String
        let times: [String]
        let `repeat`: Repeat
    }
    let id: String?
    var rowID: String { id ?? name }
    let paused: Bool?
    let managerState: String?
    let name: String
    let kind: String
    let timing: Timing
    let nextAt: Double?
    let lastAt: Double?
    let result: String?
    let reason: String?
}

extension SavedSchedule.Timing.Repeat: Decodable {
    private enum Key: String, CodingKey { case once, weekly }
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: Key.self)
        if let days = try values.decodeIfPresent([String].self, forKey: .weekly) { self = .weekly(days) }
        else if let date = try values.decodeIfPresent(String.self, forKey: .once) { self = .once(date) }
        else { self = .daily }
    }
}

/// The words of `server/schedules/logic/display.ts`, in the time zone of the schedule.
extension SavedSchedule {
    var failed: Bool { result == "failed" }

    private var waiting: String? {
        guard let managerState, paused == true || nextAt != nil else { return nil }
        let action = managerState == "archived" ? "Restore" : "Unsettle"
        let reason = "The Manager is \(managerState)."
        if timing.once != nil, let nextAt, nextAt <= Date().timeIntervalSince1970 {
            return reason + " This one-time run will be skipped. " + action + " the Manager and choose a new time."
        }
        return (paused == true ? "Off. " : "") + reason + " " + action + " it to resume schedules."
    }

    var line: String {
        if let waiting { return timing.line + ". " + waiting }
        return switch result {
        case "created": timing.line + ". Worker created"
        case "sent": timing.line + ". Note sent"
        case "skipped": timing.line + ". Skipped"
        case "failed": timing.line
        default: timing.line + ". No runs yet"
        }
    }

    var details: String {
        let next: String?
        if waiting != nil { next = nil }
        else if paused == true { next = "Off." }
        else if let nextAt {
            next = nextAt <= Date().timeIntervalSince1970 ? "Due." : "Next on " + Self.when(nextAt, zone: timing.zone, day: "EEE, MMM d") + "."
        } else { next = "No further runs." }
        let last = lastAt.map { "Last run on " + Self.when($0, zone: timing.zone, day: "MMM d") + "." }
        return [next, last, reason].compactMap { $0 }.joined(separator: " ")
    }

    var change: ScheduleChange? {
        guard let id, paused == true || nextAt != nil else { return nil }
        return ScheduleChange(kind: kind, id: id, times: timing.times, once: timing.once)
    }

    static func place(_ zone: String) -> String {
        zone.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? zone
    }

    static func when(_ at: Double, zone: String, day: String) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: zone)
        format.dateFormat = day + "' at 'HH:mm"
        return format.string(from: Date(timeIntervalSince1970: at))
    }
    static func list(_ names: [String]) -> String {
        names.count < 2 ? names.first ?? "" : names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1]
    }
}

extension SavedSchedule.Timing {
    var once: String? {
        if case .once(let date) = self.repeat { return date }
        return nil
    }
    var line: String { cadence + ", " + SavedSchedule.place(zone) }

    var cadence: String {
        let days: String
        switch self.repeat {
        case .once(let date): days = date
        case .daily: days = "Daily"
        case .weekly(let names): days = SavedSchedule.list(names.map { $0.prefix(1).uppercased() + $0.dropFirst() + "s" })
        }
        return days + " at " + SavedSchedule.list(times)
    }
}

struct ChartSchedule: Decodable, Sendable, Identifiable {
    let id: String
    let name: String
    let localTime: String
    let zone: String
    let on: Bool
    let revision: Int
    let lastAt: Double?
    let result: String?
    let failed: Bool
    let ticketTitle: String?

    var line: String {
        let timing = "Daily at " + localTime + ", " + SavedSchedule.place(zone)
        return failed ? timing : timing + ". " + (result ?? "No reading yet")
    }
    var details: String {
        let last = lastAt.map { "Last update on " + SavedSchedule.when($0, zone: zone, day: "MMM d") }
        return [ticketTitle, last].compactMap { $0 }.joined(separator: ". ")
    }
}

enum ScheduleResources {
    static let all = ResourceRegistration<[ScheduleGroup]>(key: "/api/schedules", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

/// The scripts that watch services, from `server/watches/contracts.ts`.
struct WatchList: Decodable, Sendable {
    struct Group: Decodable, Sendable {
        let manager: String
        let managerId: String
        let scripts: [WatchScript]
    }
    struct Reads: Decodable, Sendable, Identifiable {
        var id: String { service }
        let service: String
        let name: String
        let perMinute: Int
        let perHour: Int
        var line: String { "At most \(perMinute) a minute, \(perHour) an hour" }
    }
    let groups: [Group]
    let reads: [Reads]
}

// Older homes omit timing. A null timing means the home can edit the interval.
enum ScriptTiming: Decodable, Sendable {
    case unsupported, interval, scheduled(SavedSchedule.Timing)

    init(from decoder: Decoder) throws {
        self = .scheduled(try SavedSchedule.Timing(from: decoder))
    }
}

extension KeyedDecodingContainer {
    func decode(_ type: ScriptTiming.Type, forKey key: Key) throws -> ScriptTiming {
        guard contains(key) else { return .unsupported }
        return try decodeIfPresent(type, forKey: key) ?? .interval
    }
}

struct WatchScript: Decodable, Sendable, Identifiable {
    var hired: HiredScriptState?
    struct TicketName: Decodable, Sendable { let title: String }
    struct Broken: Decodable, Sendable {
        let since: Double
        let reason: String
        let toldAt: Double?
    }
    let id: String
    let name: String
    let owner: String
    let ticket: TicketName?
    struct Usage: Decodable, Sendable {
        let calls: Int
        let models: [String]
        let costUsd: Double?
        var account: String?
        var price: String? {
            guard let costUsd, costUsd > 0 else { return nil }
            let cents = costUsd * 100
            if cents < 0.001 { return "<0.001¢" }
            return "~" + cents.formatted(.number.locale(Locale(identifier: "en_US_POSIX")).precision(.fractionLength(0...3))) + "¢"
        }
        var line: String {
            guard calls > 0 else { return "No model call." }
            return ([calls == 1 ? "1 call" : "\(calls) calls"] + models + [account ?? "Home account"]).joined(separator: ", ") + (costUsd == nil ? ". Price unknown." : ".")
        }
    }
    let lastAt: Double?
    let completedAt: Double?
    let timing: ScriptTiming
    let usage: Usage?
    let everySeconds: Int
    let services: [String]
    let on: Bool
    let offBy: String?
    let offAt: Double?
    let lastGoodAt: Double?
    let newsAt: Double?
    let news: String?
    let broken: Broken?
    let waitsUntil: Double?
}

/// The words of `server/watches/logic/display.ts`, in the time zone of this iPhone.
extension WatchScript {
    var schedule: SavedSchedule.Timing? {
        if case .scheduled(let value) = timing { return value }
        return nil
    }

    var change: ScheduleChange? {
        guard completedAt == nil else { return nil }
        var change = ScheduleChange(kind: "script", id: id, times: schedule?.times, once: schedule?.once)
        if case .interval = timing { change.everyMinutes = everySeconds / 60 }
        return change
    }

    func line(now: Date = .now, zone: TimeZone = .current) -> String {
        var parts = [(schedule?.line ?? Self.capitalized(cadence)) + "."]
        if completedAt != nil { parts.append("Done.") }
        if broken != nil { parts.append("Broken") }
        else if on, let waitsUntil, waitsUntil > now.timeIntervalSince1970 {
            parts.append("Waiting until " + Self.moment(waitsUntil, now: now, zone: zone) + ".")
        } else if lastGoodAt == nil { parts.append("No checks yet.") }
        else if newsAt != lastGoodAt { parts.append("Nothing new.") }
        else if news == "ticket" { parts.append("Started a Worker.") }
        else { parts.append((news == "held" ? "Told " : "Woke ") + agent + ".") }
        if let price = usage?.price { parts.append(price) }
        return parts.joined(separator: " ")
    }

    func details(now: Date = .now, zone: TimeZone = .current) -> String {
        func moment(_ at: Double) -> String { Self.moment(at, now: now, zone: zone) }
        let first = (services + [cadence]).joined(separator: ", ")
        var parts: [String] = []
        if let ticket { parts.append(ticket.title + ".") }
        parts.append(Self.capitalized(first) + ".")
        if completedAt != nil { parts.append("Done.") }
        else if !on {
            if let offAt, let offBy { parts.append("Off since \(moment(offAt)), by \(offBy == "owner" ? "you" : agent).") }
            else { parts.append("Not on yet.") }
        }
        if on, let waitsUntil, waitsUntil > now.timeIntervalSince1970 {
            parts.append("Waits until \(moment(waitsUntil)), because the service asked for it.")
        }
        if broken != nil { parts.append(lastGoodAt.map { "Last good look \(moment($0))." } ?? "No good look yet.") }
        else if let lastGoodAt {
            if newsAt != lastGoodAt { parts.append("Last look \(moment(lastGoodAt)), nothing new.") }
        } else if on { parts.append("First look comes soon.") }
        if let newsAt {
            let time = moment(newsAt)
            let at = time.contains(" at ") ? time : "at " + time
            switch news {
            case "ticket": parts.append("Started a Worker \(at).")
            case "held": parts.append("Told \(agent) \(at), because the last Worker is still open.")
            default: parts.append("Woke \(agent) \(at).")
            }
        }
        if let problem = problem(now: now, zone: zone) { parts.append(problem) }
        if let usage { parts.append(usage.line) }
        return parts.joined(separator: " ")
    }

    private func problem(now: Date = .now, zone: TimeZone = .current) -> String? {
        guard let broken else { return nil }
        let fault = "Broken since \(Self.moment(broken.since, now: now, zone: zone)). \(broken.reason)"
        guard let toldAt = broken.toldAt else { return fault }
        let time = Self.moment(toldAt, now: now, zone: zone).replacingOccurrences(of: " at ", with: ", ")
        return "\(fault) \(Self.capitalized(agent)) was told at \(time)."
    }

    private static func capitalized(_ text: String) -> String { text.prefix(1).uppercased() + String(text.dropFirst()) }

    private var agent: String {
        switch owner {
        case "chief": "The Boss"
        case "ticket": "the Worker"
        default: "the Manager"
        }
    }
    private var cadence: String {
        if let schedule { return schedule.cadence + ", " + schedule.zone }
        let minutes = (everySeconds + 30) / 60
        for (size, name) in [(1440, "day"), (60, "hour")] where minutes % size == 0 {
            return minutes == size ? "every \(name)" : "every \(minutes / size) \(name)s"
        }
        return minutes == 1 ? "every minute" : "every \(minutes) minutes"
    }
    /// Only the time on the same day, else also the date.
    private static func moment(_ at: Double, now: Date, zone: TimeZone) -> String {
        let date = Date(timeIntervalSince1970: at)
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = zone
        format.dateFormat = calendar.isDate(date, inSameDayAs: now) ? "HH:mm" : "MMM d' at 'HH:mm"
        return format.string(from: date)
    }
}

/// One section for each Manager, with its scripts and its schedules. The Boss comes first.
struct AutomationGroup: Identifiable {
    var id: String { managerId }
    let manager: String
    let managerId: String
    var scripts: [WatchScript] = []
    var schedules: [SavedSchedule] = []
    var charts: [ChartSchedule] = []

    static func all(_ schedules: [ScheduleGroup], _ watches: [WatchList.Group]) -> [Self] {
        var groups = schedules.map { Self(manager: $0.manager, managerId: $0.managerId, schedules: $0.schedules, charts: $0.charts ?? []) }
        for watch in watches {
            if let index = groups.firstIndex(where: { $0.managerId == watch.managerId }) { groups[index].scripts = watch.scripts }
            else { groups.append(Self(manager: watch.manager, managerId: watch.managerId, scripts: watch.scripts)) }
        }
        return groups.filter { $0.managerId == "chief" } + groups.filter { $0.managerId != "chief" }
    }
}

enum WatchResources {
    static let all = ResourceRegistration<WatchList>(key: "/api/watches", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

struct ScheduleChange: Encodable, Sendable {
    let kind: String
    let id: String
    var revision: Int?
    var on: Bool?
    var times: [String]?
    var once: String?
    var everyMinutes: Int?
    enum CodingKeys: String, CodingKey { case kind, id, revision, on, times, once, everyMinutes = "every_minutes" }

    var canEditTime: Bool { times != nil || everyMinutes != nil }
    var rowID: String { kind + ":" + id }
}

extension APIClient {
    func deleteWatch(_ id: String) async throws {
        var request = try self.request(try url("/api/watches").appending(component: id))
        request.httpMethod = "DELETE"
        request.timeoutInterval = RequestLimits.standard
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }

    func scheduleWrite(_ change: ScheduleChange) throws -> (url: URL, body: Data) {
        // Older homes already accept the script switch.
        if change.kind == "script", let on = change.on {
            let path = try url("/api/watches").appending(component: change.id).appending(component: "switch")
            return (path, try JSONEncoder().encode(["on": on]))
        }
        return (try url("/api/schedules/edit/control"), try JSONEncoder().encode(change))
    }

    func changeSchedule(_ change: ScheduleChange) async throws {
        let write = try scheduleWrite(change)
        var request = try self.request(write.url)
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = write.body
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

@MainActor @Observable final class ScheduleEditor {
    private var saving: ScheduleChange?
    private var failed: ScheduleChange?
    private(set) var error: String?
    var isSaving: Bool { saving != nil }

    @discardableResult
    func save(_ change: ScheduleChange, using client: APIClient, resources: ResourceOwner) async -> Bool {
        guard saving == nil else { return false }
        saving = change
        resetError()
        let generation = resources.admissionGeneration
        defer { saving = nil }
        do {
            try await client.changeSchedule(change)
        } catch {
            guard generation == resources.admissionGeneration else { return false }
            self.error = ServerActionFailure.message(error)
            failed = change
        }
        guard generation == resources.admissionGeneration else { return false }
        if change.kind == "script" { await resources.handle(WatchResources.all).refreshNow() }
        else { await resources.handle(ScheduleResources.all).refreshNow() }
        return error == nil && generation == resources.admissionGeneration
    }

    func retry(using client: APIClient, resources: ResourceOwner) async {
        guard let failed else { return }
        await save(failed, using: client, resources: resources)
    }

    func isOn(_ rowID: String, saved: Bool) -> Bool { saving.flatMap { $0.rowID == rowID ? $0.on : nil } ?? saved }
    func failure(_ rowID: String) -> String? { failed?.rowID == rowID ? error : nil }
    func resetError() { error = nil; failed = nil }
}

struct HiredScriptState: Decodable, Sendable {
    let description: String
    let state: String
    let missing: String?
    static let warning = "Another person wrote these programs. They run on your computer, and they can open your files and use the internet."
    var label: String {
        switch state {
        case "waiting": return "Waits for your " + (missing?.lowercased() ?? "connection")
        case "testing": return "Testing…"
        case "failed": return "The test failed"
        case "on": return "On"
        default: return ""
        }
    }
}
