import Foundation

struct ScheduleGroup: Decodable, Sendable, Identifiable {
    var id: String { managerId }
    let manager: String
    let managerId: String
    let schedules: [SavedSchedule]
}

struct SavedSchedule: Decodable, Sendable, Identifiable {
    struct Timing: Decodable, Sendable {
        enum Repeat: Sendable, Equatable { case once, daily, weekly([String]) }
        let zone: String
        let times: [String]
        let `repeat`: Repeat
    }
    var id: String { name }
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
        else { self = values.contains(.once) ? .once : .daily }
    }
}

/// The words of `server/schedules/logic/display.ts`, in the time zone of the schedule.
extension SavedSchedule {
    var failed: Bool { result == "failed" }

    var line: String {
        let place = timing.zone.split(separator: "/").last.map { $0.replacingOccurrences(of: "_", with: " ") } ?? timing.zone
        return [kind == "wake" ? "Manager wake" : "Worker", cadence, place].joined(separator: ", ")
    }
    var next: String { nextAt.map { "Next on " + when($0, day: "EEE, MMM d") } ?? "No further runs" }
    var last: String? {
        lastAt.map { [when($0, day: "MMM d"), outcome].filter { !$0.isEmpty }.joined(separator: ". ") }
    }

    private var cadence: String {
        let days: String
        switch timing.repeat {
        case .once: return "Once"
        case .daily: days = "Daily"
        case .weekly(let names): days = Self.list(names.map { $0.prefix(1).uppercased() + $0.dropFirst() + "s" })
        }
        return days + " at " + Self.list(timing.times)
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
    private func when(_ at: Double, day: String) -> String {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(identifier: timing.zone)
        format.dateFormat = day + "' at 'HH:mm"
        return format.string(from: Date(timeIntervalSince1970: at))
    }
    static func list(_ names: [String]) -> String {
        names.count < 2 ? names.first ?? "" : names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1]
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
        guard on else {
            if let offAt, let offBy { parts.append("Off since \(moment(offAt)), by \(offBy == "owner" ? "you" : agent).") }
            else { parts.append("Not on yet.") }
            return parts.joined(separator: " ")
        }
        if let waitsUntil, waitsUntil > now.timeIntervalSince1970 {
            parts.append("Waits until \(moment(waitsUntil)), because the service asked for it.")
        }
        if broken != nil { parts.append(lastGoodAt.map { "Last good look \(moment($0))." } ?? "No good look yet.") }
        else if let lastGoodAt {
            if newsAt != lastGoodAt { parts.append("Last look \(moment(lastGoodAt)), nothing new.") }
        } else { parts.append("First look comes soon.") }
        if let newsAt {
            let time = moment(newsAt)
            let at = time.contains(" at ") ? time : "at " + time
            switch news {
            case "ticket": parts.append("Started a task \(at).")
            case "held": parts.append("Told \(agent) \(at), because the last task is still open.")
            default: parts.append("Woke \(agent) \(at).")
            }
        }
        return parts.joined(separator: " ")
    }
    func problem(now: Date = .now, zone: TimeZone = .current) -> String? {
        guard on, let broken else { return nil }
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

    static func all(_ schedules: [ScheduleGroup], _ watches: [WatchList.Group]) -> [Self] {
        var groups = schedules.map { Self(manager: $0.manager, managerId: $0.managerId, schedules: $0.schedules) }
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

extension APIClient {
    func deleteWatch(_ id: String) async throws {
        var request = try self.request(try url("/api/watches").appending(component: id))
        request.httpMethod = "DELETE"
        request.timeoutInterval = RequestLimits.standard
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }

    func switchWatch(_ id: String, on: Bool) async throws {
        struct Body: Encodable { let on: Bool }
        var request = try self.request(try url("/api/watches").appending(component: id).appending(component: "switch"))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(Body(on: on))
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

@MainActor @Observable final class WatchSwitchEditor {
    private struct Change {
        let id: String
        let on: Bool
    }
    private var saving: Change?
    private var failed: Change?
    private(set) var error: String?
    var isSaving: Bool { saving != nil }

    func save(_ id: String, on: Bool, using client: APIClient, resources: ResourceOwner) async {
        guard saving == nil else { return }
        let change = Change(id: id, on: on)
        saving = change
        error = nil
        failed = nil
        let generation = resources.admissionGeneration
        defer { saving = nil }
        do {
            try await client.switchWatch(id, on: on)
            guard generation == resources.admissionGeneration else { return }
            await resources.handle(WatchResources.all).refreshNow()
        } catch {
            guard generation == resources.admissionGeneration else { return }
            self.error = ServerActionFailure.message(error)
            failed = change
        }
    }

    func retry(using client: APIClient, resources: ResourceOwner) async {
        guard let failed else { return }
        await save(failed.id, on: failed.on, using: client, resources: resources)
    }

    /// The switch keeps its new place while the save runs.
    func isOn(_ script: WatchScript) -> Bool { saving.flatMap { $0.id == script.id ? $0.on : nil } ?? script.on }
    func failure(_ id: String) -> String? { failed?.id == id ? error : nil }
    func resetError() { error = nil; failed = nil }
}
