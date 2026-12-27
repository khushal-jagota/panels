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

    var line: String {
        let place = timing.zone.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? timing.zone
        return [kind == "wake" ? "Manager wake" : "Worker", timing.cadence, place].joined(separator: ", ")
    }
    var next: String { paused == true ? "Off" : nextAt.map { "Next on " + Self.when($0, zone: timing.zone, day: "EEE, MMM d") } ?? "No further runs" }
    var last: String? {
        lastAt.map { [Self.when($0, zone: timing.zone, day: "MMM d"), outcome].filter { !$0.isEmpty }.joined(separator: ". ") }
    }

    private var outcome: String {
        switch result {
        case "created": "Worker created"
        case "sent": "Note sent"
        case "skipped": "Skipped. " + (reason ?? "")
        case "failed": "Failed. " + (reason ?? "")
        default: ""
        }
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
        [ticketTitle, "Daily at " + localTime + ", " + zone, on ? nil : "Off"].compactMap { $0 }.joined(separator: " · ")
    }
    var last: String {
        guard let lastAt else { return "No reading yet" }
        return [SavedSchedule.when(lastAt, zone: zone, day: "MMM d"), result, "0¢"].compactMap { $0 }.joined(separator: " · ")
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

struct WatchScript: Decodable, Sendable, Identifiable {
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
        var line: String {
            guard calls > 0 else { return "No model call · 0¢" }
            let price = costUsd.map { cost in
                let cents = cost * 100
                if cents > 0 && cents < 0.001 { return "<0.001¢" }
                return "~" + cents.formatted(.number.locale(Locale(identifier: "en_US_POSIX")).precision(.fractionLength(0...3))) + "¢"
            } ?? "Price unknown"
            return [calls == 1 ? "1 call" : "\(calls) calls", models.joined(separator: ", "), account ?? "Home account", price]
                .filter { !$0.isEmpty }.joined(separator: " · ")
        }
    }
    let lastAt: Double?
    let completedAt: Double?
    let timing: SavedSchedule.Timing?
    let usage: Usage?
    var usageLine: String? { usage?.line ?? (lastAt == nil ? nil : "Price unknown") }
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
    func line(now: Date = .now, zone: TimeZone = .current) -> String {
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
        return parts.joined(separator: " ")
    }
    func problem(now: Date = .now, zone: TimeZone = .current) -> String? {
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
        if let timing { return timing.cadence + ", " + timing.zone }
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
    var everyMinutes: Int?
    enum CodingKeys: String, CodingKey { case kind, id, revision, on, times, everyMinutes = "every_minutes" }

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

    func changeSchedule(_ change: ScheduleChange) async throws {
        var request = try self.request(try url("/api/schedules/edit/control"))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(change)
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
