import Foundation

/// The owner removed this iPhone on the Devices list. The home then refuses every request and
/// live socket from it with `device_removed`, and the app erases itself.
enum DeviceRemoval {
    static let code = "device_removed"
    static let liveCloseCode = 4004
    static let message = "This iPhone was removed from your Regular Staff."
    static let notification = Notification.Name("PanelsDeviceRemoved")
    private static let lock = NSLock()
    nonisolated(unsafe) private static var removedFrom = Set<String>()

    /// Tell the app, and send nothing more to that home: a request made after the erase would
    /// carry a new id and add this iPhone again. The share extension has no listener and only
    /// shows the error.
    static func refused(by home: URL?) {
        if let home { lock.withLock { _ = removedFrom.insert(origin(home)) } }
        NotificationCenter.default.post(name: notification, object: nil)
    }

    static func isRemoved(from home: URL) -> Bool { lock.withLock { removedFrom.contains(origin(home)) } }

    /// The person chose Start again and entered a home.
    static func startAgain() { lock.withLock { removedFrom = [] } }

    private static func origin(_ url: URL) -> String {
        "\(url.scheme ?? "https")://\(url.host ?? ""):\(url.port ?? (url.scheme == "http" ? 80 : 443))"
    }
}
