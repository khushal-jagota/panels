import Foundation

// The browser has no Live Activities. An empty inventory prevents push registration.
public protocol ActivityAttributes {
    associatedtype ContentState
}
public enum ActivityState { case active, stale, ended, dismissed, pending }
public enum ActivityUIDismissalPolicy { case immediate }
public struct Activity<A: ActivityAttributes> {
    public let attributes: A
    public let id: String
    public static var activities: [Self] { [] }
    public static var pushToStartToken: Data? { nil }
    public static var pushToStartTokenUpdates: AsyncStream<Data> { AsyncStream { $0.finish() } }
    public static var activityUpdates: AsyncStream<Self> { AsyncStream { $0.finish() } }
    public var activityState: ActivityState { .dismissed }
    public var activityStateUpdates: AsyncStream<ActivityState> { AsyncStream { $0.finish() } }
    public var pushToken: Data? { nil }
    public var pushTokenUpdates: AsyncStream<Data> { AsyncStream { $0.finish() } }
    public func end(_ state: A.ContentState?, dismissalPolicy: ActivityUIDismissalPolicy) async {}
}
