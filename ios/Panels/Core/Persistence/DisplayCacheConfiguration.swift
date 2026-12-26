import Foundation

enum DisplayCacheConfiguration {
    static let checkpointInterval: TimeInterval = 30
    static let maximumAge: TimeInterval = 7 * 24 * 60 * 60
    static let pendingAskMaximumAge: TimeInterval = 60 * 60
}
