import Foundation

/// Only the exact `device_removed` refusal, from the home the app has saved, can start the erase.
enum DeviceRemoval {
    static let code = "device_removed"
    static let liveCloseCode = 4004
    static let message = "This iPhone was removed from your Regular Staff."
    static let notification = Notification.Name("RegularStaffDeviceRemoved")
    private static let lock = NSLock()
    nonisolated(unsafe) private static var removedFrom = Set<String>()
    nonisolated(unsafe) private static var announcer: @Sendable (URL) -> Void = { home in
        NotificationCenter.default.post(name: notification, object: home)
    }

    /// Tests replace the announcement, so that a test never erases the app that hosts it.
    static var announce: @Sendable (URL) -> Void {
        get { lock.withLock { announcer } }
        set { lock.withLock { announcer = newValue } }
    }

    /// HTTP 410 with the `device_removed` code. Any other answer is not a removal.
    static func isRefusal(_ response: URLResponse, data: Data) -> Bool {
        struct Envelope: Decodable { struct Failure: Decodable { let code: String? }; let error: Failure }
        guard (response as? HTTPURLResponse)?.statusCode == 410 else { return false }
        return (try? JSONDecoder().decode(Envelope.self, from: data))?.error.code == code
    }

    /// After a redirect another server answered, and its answer never erases this iPhone. The
    /// browser and the Mac app follow the same rule.
    static func isRefusal(_ response: URLResponse, data: Data, from home: URL) -> Bool {
        answered(by: home, response: response.url) && isRefusal(response, data: data)
    }

    /// The answer came from `home`'s host and port, not from where a redirect led. No answer
    /// address is no proof, so it does not count. `wss` and `ws` are `https` and `http` here.
    static func answered(by home: URL, response: URL?) -> Bool {
        guard let response else { return false }
        func place(_ url: URL) -> String {
            let secure = ["https", "wss"].contains(url.scheme?.lowercased() ?? "https")
            return "\(secure):\(url.host?.lowercased() ?? ""):\(url.port ?? (secure ? 443 : 80))"
        }
        return place(home) == place(response)
    }

    /// Send nothing more to a home that refused this iPhone: a request after the erase would
    /// carry a new id and add this iPhone again. A late answer about an ID that this iPhone no
    /// longer has is not a removal, and neither is an ID that cannot be read.
    static func refused(by home: URL, deviceID: String?) {
        // One lock for the comparison and the note. `adopt` clears the notes after it changes the
        // ID, so a refusal of the old ID never stays.
        let counts = lock.withLock {
            guard let deviceID, deviceID == NativeClientIdentity.current() else { return false }
            removedFrom.insert(origin(home))
            return true
        }
        if counts { announce(home) }
    }

    /// An ID that some caller makes during the erase does not end the removed state.
    static func isRemoved(from home: URL) -> Bool { lock.withLock { removedFrom.contains(origin(home)) } }

    /// Only the saved home's refusal erases. A late answer from a home the app left does not.
    static func concernsSavedHome(_ home: URL, saved: URL?) -> Bool {
        guard let saved else { return false }
        return origin(home) == origin(saved)
    }

    static func startAgain() { lock.withLock { removedFrom = [] } }

    private static func origin(_ url: URL) -> String {
        let scheme = url.scheme?.lowercased() ?? "https"
        return "\(scheme)://\(url.host?.lowercased() ?? ""):\(url.port ?? (scheme == "http" ? 80 : 443))"
    }
}
