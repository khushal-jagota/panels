import Foundation

/// The link that "Add iPhone" on the Mac shows as a code: `https://regularstaff.com/connect#<home host>`.
///
/// The Camera opens it in the app through the associated domain, and the app's own scanner
/// reads the same text. Both doors use this one parser.
enum ConnectLink {
    static let page = URL(string: "https://regularstaff.com/connect")!

    /// The home's HTTPS origin in a connect link, or nil for any other link or text.
    static func homeAddress(from url: URL) -> URL? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == "https", components.host == page.host,
              components.path == page.path, components.query == nil,
              let host = components.fragment, !host.isEmpty,
              !host.contains("/"), !host.contains("@") else { return nil }
        return SettingsServerAddress.validated("https://" + host)
    }

    static func homeAddress(fromScanned text: String) -> URL? {
        URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap(homeAddress(from:))
    }

    enum Decision: Equatable {
        /// The link names the home that the app uses or is waiting for.
        case alreadyThere
        /// Ask "Connect to <host>?" before using it, naming the home it would replace.
        case ask(replacing: URL?)
    }

    /// What a scanned code or an opened link does. Every new home asks first, because anyone's
    /// link can reach the app.
    static func decide(_ home: URL, saved: URL?, pending: URL?) -> Decision {
        guard let current = saved ?? pending else { return .ask(replacing: nil) }
        let same = NotificationRouting.origin(current.absoluteString) == NotificationRouting.origin(home.absoluteString)
        return same ? .alreadyThere : .ask(replacing: current)
    }
}

/// Where a scanned code and an opened link go: one door, so both ask the same question.
@MainActor struct ConnectRoute {
    /// The saved home, or nil before the first connection. Read again at Connect, because the
    /// first home can answer while the question is open.
    let saved: () -> URL?
    let firstConnection: FirstConnection
    /// Shows "Connect to <host>?" and calls the closure on Connect. False when it could not ask.
    let ask: (_ home: URL, _ replacing: URL?, _ connect: @escaping () -> Void) -> Bool
    /// Switches the saved home.
    let switchHome: (URL) -> Void

    /// True when the person is asked about this home. A link for the current home, or one that
    /// arrives while a question is open, does nothing.
    @discardableResult func open(_ home: URL) -> Bool {
        guard case .ask(let current) = ConnectLink.decide(home, saved: saved(), pending: firstConnection.pendingHome) else { return false }
        return ask(home, current) { [saved, firstConnection, switchHome] in
            guard let open = saved() else { firstConnection.connect(to: home); return }
            if case .ask = ConnectLink.decide(home, saved: open, pending: nil) { switchHome(home) }
        }
    }
}
