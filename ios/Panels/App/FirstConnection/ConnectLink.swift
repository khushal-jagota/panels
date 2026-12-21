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
