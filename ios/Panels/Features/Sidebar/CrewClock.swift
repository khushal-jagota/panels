import Foundation
import Observation

/// One shared 6-second clock for the whole sidebar. Each beat picks one occupied figure on a
/// currently visible card to nod once. Stops when the app leaves the active state, when Reduce
/// Motion is on, or when the sidebar closes.
@MainActor @Observable final class SidebarCrewClock {
    struct Nod: Equatable, Sendable {
        let cardId: String
        let seat: Int
        let token: Int
    }

    private(set) var activeNod: Nod?
    @ObservationIgnored private var visibleCards = Set<String>()
    @ObservationIgnored private var occupiedSeats: [String: [Int]] = [:]
    @ObservationIgnored private var token = 0
    @ObservationIgnored private var loop: Task<Void, Never>?
    @ObservationIgnored private var running = false

    func setCardVisible(_ cardId: String, visible: Bool) {
        if visible {
            visibleCards.insert(cardId)
        } else {
            visibleCards.remove(cardId)
            if activeNod?.cardId == cardId { activeNod = nil }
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
        if activeNod?.cardId == cardId { activeNod = nil }
    }

    func setActive(_ active: Bool) {
        guard active != running else { return }
        running = active
        loop?.cancel()
        loop = nil
        if !active {
            activeNod = nil
            return
        }
        loop = Task { [weak self] in
            do {
                try await Task.sleep(for: .seconds(CrewConfig.firstBeatDelay))
                while !Task.isCancelled {
                    self?.beat()
                    try await Task.sleep(for: .seconds(CrewConfig.beatInterval))
                }
            } catch {
                // Cancelled when backgrounded, Reduce Motion enabled, or sidebar closed.
            }
        }
    }

    func stop() {
        setActive(false)
        visibleCards.removeAll()
        occupiedSeats.removeAll()
    }

    private func beat() {
        var candidates: [(String, Int)] = []
        for cardId in visibleCards {
            guard let seats = occupiedSeats[cardId] else { continue }
            for seat in seats {
                candidates.append((cardId, seat))
            }
        }
        guard let pick = candidates.randomElement() else { return }
        token &+= 1
        activeNod = Nod(cardId: pick.0, seat: pick.1, token: token)
    }
}
