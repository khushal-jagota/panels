import Foundation

/// `GET /api/schedules`: each Manager's saved schedules, The Boss first with the id "chief".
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
    /// `wake` or `ticket`.
    let kind: String
    let timing: Timing
    /// Unix seconds, as `lastAt`. Nil: no further run.
    let nextAt: Double?
    let lastAt: Double?
    /// `created`, `sent`, `skipped` or `failed`.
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
        return [kind == "wake" ? "Manager wake" : "Ticket", cadence, place].joined(separator: " · ")
    }
    var next: String { nextAt.map { "Next · " + when($0, day: "EEE, MMM d") } ?? "No further runs" }
    var last: String? {
        lastAt.map { [when($0, day: "MMM d"), outcome].filter { !$0.isEmpty }.joined(separator: " · ") }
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
        case "created": "Ticket created"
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
