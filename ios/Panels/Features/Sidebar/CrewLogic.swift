import CoreGraphics
import Foundation

/// Constants shared by the iPhone crew layout, painter and clock, matching the desktop bar.
enum CrewConfig {
    static let mostFigures = 20
    /// Six eye styles assigned in turn across places.
    static let eyes = ["deadpan", "round", "skeptic", "joy", "pips", "spark"]

    /// Row sizing by free height below the card name: each entry holds figure size and height above the ground.
    struct RowSpec: Equatable, Sendable { let size: CGFloat; let up: CGFloat }
    static let rows: [(free: CGFloat, rows: [RowSpec])] = [
        (32, [RowSpec(size: 24, up: 0), RowSpec(size: 19, up: 8), RowSpec(size: 15, up: 14)]),
        (22, [RowSpec(size: 18, up: 0), RowSpec(size: 14, up: 7)]),
        (-.infinity, [RowSpec(size: 14, up: 0)]),
    ]

    /// Full-color OKLab lightness bounds (desktop's lit/selected range).
    static let darkTone: (low: Double, high: Double) = (0.16, 0.95)
    static let lightTone: (low: Double, high: Double) = (0.34, 0.93)

    /// Motion timings in seconds, matching web/src/lib/motion/crewTimings.ts.
    static let staggerApart: TimeInterval = 0.14
    static let staggerInAll: TimeInterval = 1.2
    static let beatInterval: TimeInterval = 6.0
    static let firstBeatDelay: TimeInterval = 1.2
    static let nodDuration: TimeInterval = 1.2
}

struct CrewPlacement: Equatable, Sendable {
    let width: CGFloat
    let height: CGFloat
    let nameHeight: CGFloat
    let stacked: Bool
    let narrow: Bool
}

struct CrewPlace: Equatable, Sendable {
    let left: CGFloat
    let bottom: CGFloat
    let size: CGFloat
    let depth: Int
}

/// `clip` is the height below the ground of the portrait where the crew never shows.
struct CrewPlaces: Equatable, Sendable {
    let places: [CrewPlace]
    let clip: CGFloat
}

enum CrewLayout {
    /// Stable per-card serial from its ID so shifts and eyes stay consistent across reloads.
    static func serial(for id: String) -> Int {
        var value: UInt32 = 0
        for unit in id.utf16 {
            value = value &* 31 &+ UInt32(unit)
        }
        return Int(value % 30)
    }

    /// Whole-pixel coordinates for up to 20 figures standing below the name.
    static func places(for placement: CrewPlacement, serial: Int) -> CrewPlaces {
        let clip: CGFloat = placement.stacked ? max(0, placement.height - 84) : 0
        let edge: CGFloat = placement.stacked ? 90 : (placement.narrow ? 94 : 112)
        let room = max(0, placement.width - edge - 14)
        let free: CGFloat = placement.stacked ? 34 : (placement.height - placement.nameHeight) / 2
        // Never touch the name: if not even one 14 pt row fits below it, show no crew.
        if !placement.stacked && free < 14 {
            return CrewPlaces(places: [], clip: clip)
        }
        let chosenRows = CrewConfig.rows.first { free >= $0.free }?.rows ?? CrewConfig.rows.last!.rows

        var result: [CrewPlace] = []
        result.reserveCapacity(CrewConfig.mostFigures)
        var remaining = CrewConfig.mostFigures

        for (rowIndex, spec) in chosenRows.enumerated() {
            let last = rowIndex == chosenRows.count - 1
            let step = max(8, min(spec.size * 1.22, room / 7))
            let fit = step > 0 ? Int(floor(room / step)) : 0
            let rowCap = rowIndex > 0 ? Int(ceil(Double(remaining) / 2.0)) : 11
            let count = last ? remaining : max(0, min(rowCap, min(fit, remaining)))
            remaining -= count
            let pitch = min(
                step * (last && rowIndex > 0 ? 1.25 : 1),
                (room - spec.size * 0.6) / max(1, CGFloat(count) - 0.5)
            )
            for i in 0..<count {
                let placeIndex = result.count
                let shift = CGFloat((placeIndex * 37 + serial * 11) % 10) / 10.0 - 0.5
                let rawLeft = edge + 6 + (CGFloat(i) + CGFloat(rowIndex % 2) * 0.5) * pitch
                    + (pitch > 12 ? shift * 4 : 0) - spec.size / 2
                let rawBottom = clip + spec.up - spec.size * 0.16 + abs(shift) * 2
                result.append(CrewPlace(
                    left: floor(rawLeft + 0.5),
                    bottom: floor(rawBottom + 0.5),
                    size: spec.size,
                    depth: 3 - rowIndex
                ))
            }
        }
        return CrewPlaces(places: result, clip: clip)
    }

    static func eyesName(place: Int, serial: Int) -> String {
        CrewConfig.eyes[(place * 5 + serial) % CrewConfig.eyes.count]
    }
}

struct CrewSeatChange: Equatable, Sendable {
    let place: Int
    let ticket: String?
}

enum CrewSeats {
    static func empty() -> [String?] {
        Array(repeating: nil, count: CrewConfig.mostFigures)
    }

    /// Leaving Tickets free their exact places first so arriving Tickets can take the first free place.
    static func changes(from seats: [String?], to tickets: [String]) -> [CrewSeatChange] {
        let working = Set(tickets)
        let seated = Set(seats.compactMap { $0 })
        var leaving: [CrewSeatChange] = []
        for (place, ticket) in seats.enumerated() {
            if let ticket, !working.contains(ticket) {
                leaving.append(CrewSeatChange(place: place, ticket: nil))
            }
        }
        let after = apply(leaving, to: seats)
        let free = after.enumerated().compactMap { $0.element == nil ? $0.offset : nil }
        var arriving: [CrewSeatChange] = []
        var seen = seated
        for ticket in tickets where !seen.contains(ticket) {
            guard arriving.count < free.count else { break }
            seen.insert(ticket)
            arriving.append(CrewSeatChange(place: free[arriving.count], ticket: ticket))
        }
        return leaving + arriving
    }

    static func apply(_ changes: [CrewSeatChange], to seats: [String?]) -> [String?] {
        var next = seats
        for change in changes where next.indices.contains(change.place) {
            next[change.place] = change.ticket
        }
        return next
    }
}

enum CrewWords {
    static func staffWorking(_ count: Int) -> String {
        count > 0 ? "\(count) staff working" : "No staff working"
    }

    /// One short crew summary combined with the card's existing signal state.
    /// When `workingCount` is nil (older home without the list), nothing about the crew is spoken.
    static func cardAccessibilityValue(spokenSignal: String?, workingCount: Int?) -> String {
        var parts: [String] = []
        if let spokenSignal, !spokenSignal.isEmpty {
            parts.append(spokenSignal)
        }
        if let workingCount {
            parts.append(staffWorking(workingCount))
        }
        return parts.joined(separator: ", ")
    }
}

/// Resolves the server's `working_tickets` list into per-card Ticket IDs.
/// Excludes Tickets on remote machines that are away or unknown, and holds a card's last known
/// crew while an external machine's health read is still pending.
enum WorkingCrewsResolver {
    enum MachineHealthState: Equatable, Sendable {
        case pending
        case present
        case away
    }

    static func resolve(
        tickets: [ViewWorkingTicket]?,
        connected: Bool = true,
        machineState: (String) -> MachineHealthState,
        previous: [String: [String]?]?
    ) -> [String: [String]?]? {
        guard connected else { return previous }
        guard let tickets else { return nil }
        var next: [String: [String]?] = [:]
        var waiting = Set<String>()
        for ticket in tickets {
            if TicketMachine.isExternal(ticket.locale) {
                switch machineState(ticket.machineId) {
                case .pending:
                    waiting.insert(ticket.parentId)
                    continue
                case .away:
                    continue
                case .present:
                    break
                }
            }
            var list = (next[ticket.parentId] ?? nil) ?? []
            list.append(ticket.id)
            next[ticket.parentId] = list
        }
        for parent in waiting {
            if let previous {
                next[parent] = previous[parent] ?? []
            } else {
                next[parent] = .some(nil)
            }
        }
        return next
    }

    static func crew(for parentId: String, in crews: [String: [String]?]?) -> [String]? {
        guard let crews else { return nil }
        if let entry = crews[parentId] { return entry }
        return []
    }
}
