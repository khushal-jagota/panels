import Foundation

/// HTML of a Worker loads behind the text: small pages first, and never during a scroll. A proposal loads one
/// page at a time. A chat loads more, because each page waits about two seconds for its web process to start.
@MainActor final class LiveHTMLQueue {
    static let shared = LiveHTMLQueue()
    /// The page that holds it has the turn, so a page that leaves the screen gives its turn back.
    final class Turn {}

    private struct Held { weak var turn: Turn? }
    private var held: [Held] = []
    private var waiting: [Int: Int] = [:]
    private var last = 0

    func turn(size: Int, atOnce: Int = 1) async throws -> Turn {
        last += 1
        let place = last
        waiting[place] = size
        defer { waiting[place] = nil }
        repeat { try await Task.sleep(for: .milliseconds(50)) }
        while running >= atOnce || waiting.min(by: { ($0.value, $0.key) < ($1.value, $1.key) })?.key != place
        let turn = Turn()
        held.append(Held(turn: turn))
        return turn
    }

    private var running: Int { held.removeAll { $0.turn == nil }; return held.count }

    static func scrollEnds() async throws {
        while RunLoop.main.currentMode?.rawValue == "UITrackingRunLoopMode" { try await Task.sleep(for: .milliseconds(100)) }
    }
}

/// The height that each HTML had on this phone the last time, so that its place has the right size at once.
enum LiveHTMLHeights {
    private static let key = "regularstaff.html-heights", kept = 300

    static func last(_ address: String) -> Double? {
        read().first { $0.first as? String == address }?.last as? Double
    }
    static func keep(_ address: String, _ height: Double) {
        guard last(address) != height else { return }
        UserDefaults.standard.set(Array((read().filter { $0.first as? String != address } + [[address, height]]).suffix(kept)), forKey: key)
    }
    private static func read() -> [[Any]] { UserDefaults.standard.array(forKey: key) as? [[Any]] ?? [] }
}
