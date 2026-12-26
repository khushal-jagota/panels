import Foundation

enum DisplayCacheConfiguration {
    static let checkpointInterval: TimeInterval = 30
    /// Each save writes the whole page, so a larger chat waits longer. The largest waits two minutes.
    static func checkpointInterval(savedBytes: Int) -> TimeInterval {
        checkpointInterval * max(1, Double(savedBytes) / Double(128 * 1024))
    }
    static let maximumAge: TimeInterval = 7 * 24 * 60 * 60
    static let pendingAskMaximumAge: TimeInterval = 60 * 60
}
