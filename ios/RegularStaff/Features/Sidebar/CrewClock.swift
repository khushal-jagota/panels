import Foundation
import Observation

@MainActor @Observable final class CrewSeatNod {
    private(set) var token = 0

    func trigger() {
        token &+= 1
    }
}

@MainActor final class SidebarCrewClock {
    private struct SeatKey: Hashable {
        let cardId: String
        let seat: Int
    }

    private var visibleCards = Set<String>()
    private var occupiedSeats: [String: [Int]] = [:]
    private var seatNods: [SeatKey: CrewSeatNod] = [:]
    private var loop: Task<Void, Never>?
    private var running = false

    func nodState(cardId: String, seat: Int) -> CrewSeatNod {
        let key = SeatKey(cardId: cardId, seat: seat)
        if let existing = seatNods[key] { return existing }
        let created = CrewSeatNod()
        seatNods[key] = created
        return created
    }

    func setCardVisible(_ cardId: String, visible: Bool) {
        if visible {
            visibleCards.insert(cardId)
        } else {
            visibleCards.remove(cardId)
        }
    }

    func updateSeats(_ seats: [String?], for cardId: String) {
        let occupied = seats.enumerated().compactMap { $0.element != nil ? $0.offset : nil }
        if occupied.isEmpty {
            occupiedSeats.removeValue(forKey: cardId)
        } else {
            occupiedSeats[cardId] = occupied
        }
    }

    func removeCard(_ cardId: String) {
        visibleCards.remove(cardId)
        occupiedSeats.removeValue(forKey: cardId)
    }

    func setActive(_ active: Bool) {
        guard active != running else { return }
        running = active
        loop?.cancel()
        loop = nil
        guard active else { return }
        loop = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(CrewConfig.firstBeatDelay))
                while !Task.isCancelled {
                    self?.beat()
                    try await Task.sleep(for: .seconds(CrewConfig.beatInterval))
                }
            } catch {
            }
        }
    }

    func stop() {
        setActive(false)
        visibleCards.removeAll()
        occupiedSeats.removeAll()
    }

    func beat() {
        var candidates: [SeatKey] = []
        for cardId in visibleCards {
            guard let seats = occupiedSeats[cardId] else { continue }
            for seat in seats {
                candidates.append(SeatKey(cardId: cardId, seat: seat))
            }
        }
        guard let pick = candidates.randomElement() else { return }
        seatNods[pick]?.trigger()
    }
}
