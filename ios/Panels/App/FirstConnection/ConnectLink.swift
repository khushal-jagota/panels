import Foundation

/// The link that "Add iPhone" on the Mac shows as a code: `https://regularstaff.com/connect#<home
/// host>`.
enum ConnectLink {
    static let page = URL(string: "https://regularstaff.com/connect")!

    static func homeAddress(from url: URL) -> URL? {
        guard let components = URLComponents(url: url, resolvingAgainstBaseURL: false),
              components.scheme == "https", components.host == page.host,
              components.path == page.path, components.query == nil,
              let host = components.fragment, !host.isEmpty,
              !host.contains("/"), !host.contains("@") else { return nil }
        return SettingsServerAddress.typed(host)
    }

    static func homeAddress(fromScanned text: String) -> URL? {
        URL(string: text.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap(homeAddress(from:))
    }

    enum Decision: Equatable {
        case alreadyThere
        case ask(replacing: URL?)
    }

    /// Every new home asks first, because anyone's link can reach the app.
    static func decide(_ home: URL, saved: URL?, pending: URL?) -> Decision {
        guard let current = saved ?? pending else { return .ask(replacing: nil) }
        let same = NotificationRouting.origin(current.absoluteString) == NotificationRouting.origin(home.absoluteString)
        return same ? .alreadyThere : .ask(replacing: current)
    }
}

@MainActor struct ConnectRoute {
    /// Read the saved home again at Connect, because the first home can answer while the question
    /// is open.
    let saved: () -> URL?
    let firstConnection: FirstConnection
    let ask: (_ home: URL, _ replacing: URL?, _ connect: @escaping () -> Void) -> Bool
    let switchHome: (URL) -> Void

    @discardableResult func open(_ home: URL) -> Bool {
        guard case .ask(let current) = ConnectLink.decide(home, saved: saved(), pending: firstConnection.pendingHome) else { return false }
        return ask(home, current) { [saved, firstConnection, switchHome] in
            guard let open = saved() else { firstConnection.connect(to: home); return }
            if case .ask = ConnectLink.decide(home, saved: open, pending: nil) { switchHome(home) }
        }
    }
}
