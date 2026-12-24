import Foundation

/// HTML of a Worker loads behind the text: small pages first, one at a time, and never during a scroll.
@MainActor final class LiveHTMLQueue {
    static let shared = LiveHTMLQueue()
    /// The page that holds it has the turn, so a page that leaves the screen gives its turn back.
    final class Turn {}

    private weak var current: Turn?
    private var waiting: [Int: Int] = [:]
    private var last = 0

    func turn(size: Int) async throws -> Turn {
        last += 1
        let place = last
        waiting[place] = size
        defer { waiting[place] = nil }
        repeat { try await Task.sleep(for: .milliseconds(50)) }
        while current != nil || waiting.min(by: { ($0.value, $0.key) < ($1.value, $1.key) })?.key != place
        let turn = Turn()
        current = turn
        return turn
    }

    static func scrollEnds() async throws {
        while RunLoop.main.currentMode?.rawValue == "UITrackingRunLoopMode" { try await Task.sleep(for: .milliseconds(100)) }
    }
}

/// The height that each HTML had on this phone the last time, so that its place has the right size at once.
enum LiveHTMLHeights {
    private static let key = "panels.html-heights", kept = 300

    static func last(_ address: String) -> Double? {
        read().first { $0.first as? String == address }?.last as? Double
    }
    static func keep(_ address: String, _ height: Double) {
        guard last(address) != height else { return }
        UserDefaults.standard.set(Array((read().filter { $0.first as? String != address } + [[address, height]]).suffix(kept)), forKey: key)
    }
    private static func read() -> [[Any]] { UserDefaults.standard.array(forKey: key) as? [[Any]] ?? [] }
}
