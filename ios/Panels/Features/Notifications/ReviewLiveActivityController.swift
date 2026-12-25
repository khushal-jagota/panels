import ActivityKit
import Foundation

/// ActivityKit can retain ended and stale cards, so enumerate activities before handling token
/// callbacks.
@MainActor final class ReviewLiveActivityController {
    static let shared = ReviewLiveActivityController()
    private var pushToStart: String?
    private var tokens: [String: String] = [:]
    private var followed = Set<String>()
    private var ending = Set<String>()
    /// ActivityKit can still list a card for some time after its end.
    private var leftCards = Set<String>()
    private var watching = false
    private var highestGeneration = 0
    private var changed: (LiveActivityTokens) -> Void = { _ in }

    func watch(changed: @escaping (LiveActivityTokens) -> Void) {
        self.changed = changed
        if let token = Activity<ReviewActivityAttributes>.pushToStartToken { pushToStart = Self.hex(token) }
        refreshInventory()
        guard !watching else { return }
        watching = true
        Task { [weak self] in
            for await data in Activity<ReviewActivityAttributes>.pushToStartTokenUpdates {
                self?.pushToStart = Self.hex(data)
                self?.refreshInventory()
            }
        }
        Task { [weak self] in
            for await activity in Activity<ReviewActivityAttributes>.activityUpdates {
                self?.follow(activity)
                self?.refreshInventory()
            }
        }
    }

    func refreshInventory(minimumGeneration: Int = 0) {
        highestGeneration = max(highestGeneration, minimumGeneration)
        let activities = Activity<ReviewActivityAttributes>.activities
        for activity in activities { follow(activity) }
        let snapshot = ReviewActivityInventory.snapshot(activities: activities.filter { !leftCards.contains($0.id) }.map { Self.card($0) },
                                                      tokens: tokens, pushToStart: pushToStart,
                                                      minimumGeneration: highestGeneration, hasPass: Self.hasPass)
        changed(snapshot)
        for activity in activities where activity.id != snapshot.selectedActivityID && !ending.contains(activity.id) {
            let activityID = activity.id
            ending.insert(activityID)
            Task { [weak self] in
                await Self.dismissActivity(id: activityID)
                self?.refreshInventory()
            }
        }
    }

    /// The cards of one home and their generations say nothing about the next home.
    func leaveCards() {
        highestGeneration = 0
        leftCards.formUnion(Activity<ReviewActivityAttributes>.activities.map(\.id))
        endAll()
    }

    func endAll() {
        for activity in Activity<ReviewActivityAttributes>.activities {
            let id = activity.id
            Task { await Self.dismissActivity(id: id) }
        }
    }

    private func follow(_ activity: Activity<ReviewActivityAttributes>) {
        // Keep the generation after ActivityKit removes an activity from its inventory.
        let card = Self.card(activity)
        if !leftCards.contains(card.id), ReviewActivityInventory.counts(card, hasPass: Self.hasPass) { highestGeneration = max(highestGeneration, card.generation ?? 0) }
        guard followed.insert(activity.id).inserted else { return }
        if let token = activity.pushToken { tokens[activity.id] = Self.hex(token) }
        Task { [weak self] in
            for await data in activity.pushTokenUpdates {
                self?.tokens[activity.id] = Self.hex(data)
                self?.refreshInventory()
            }
        }
        Task { [weak self] in
            for await _ in activity.activityStateUpdates { self?.refreshInventory() }
        }
    }

    private static func card(_ activity: Activity<ReviewActivityAttributes>) -> LiveActivityTokens.Activity {
        .init(id: activity.id, generation: activity.attributes.generation.map(Int.init), state: state(activity.activityState),
              pass: activity.attributes.pass)
    }

    /// Before the first unlock the passes cannot be read, and the card stays.
    nonisolated private static func hasPass(_ id: String) -> Bool {
        (try? PushPassStorage.shared.read())?.passes.contains { $0.id == id } ?? true
    }

    /// Reacquire the non-Sendable Activity outside the main actor. Only its ID crosses actors.
    nonisolated private static func dismissActivity(id: String) async {
        guard let activity = Activity<ReviewActivityAttributes>.activities.first(where: { $0.id == id }) else { return }
        await activity.end(nil, dismissalPolicy: .immediate)
    }

    private static func state(_ state: ActivityState) -> String {
        if state == .active { return "active" }
        if state == .stale { return "stale" }
        if state == .ended { return "ended" }
        if state == .dismissed { return "dismissed" }
        if #available(iOS 26.0, *), state == .pending { return "pending" }
        // An unknown ActivityKit activity state cannot establish that the activity is absent.
        return "stale"
    }
    private static func hex(_ data: Data) -> String { data.map { String(format: "%02x", $0) }.joined() }
}
