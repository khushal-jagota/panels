import Foundation

/// Only known relative Panels routes can become native destinations. Never open a
/// payload-supplied URL or change the selected server in response to a notification.
enum NotificationRouting {
    static func parse(_ userInfo: [AnyHashable: Any]) -> NotificationOpen? {
        guard let server = userInfo["server_url"] as? String,
              let serverURL = origin(server),
              let route = userInfo["route"] as? String,
              let destination = destination(route) else { return nil }
        let conversation = userInfo["failed_reply_conversation"] as? String
        return NotificationOpen(id: UUID(), serverURL: serverURL, destination: destination,
                                conversationID: conversation.flatMap { identifier($0) ? $0 : nil })
    }

    static func origin(_ raw: String) -> URL? {
        guard let parts = URLComponents(string: raw), allowedScheme(parts),
              let host = parts.host, !host.isEmpty,
              parts.user == nil, parts.password == nil,
              parts.query == nil, parts.fragment == nil,
              parts.path.isEmpty || parts.path == "/" else { return nil }
        var normalized = parts
        normalized.host = host.lowercased()
        normalized.path = ""
        if normalized.port == 443 { normalized.port = nil }
        return normalized.url
    }

    private static func allowedScheme(_ parts: URLComponents) -> Bool {
        if parts.scheme == "https" { return true }
#if DEBUG
        // The one-off fixture host is the only HTTP notification origin. This
        // does not let a payload choose a host or alter the selected server.
        if let url = parts.url, SettingsServerAddress.fixtureOrigin(url.absoluteString) != nil,
           let selected = AppStore.configuredBaseURL, LocalStore.origin(url) == LocalStore.origin(selected) { return true }
#endif
        return false
    }

    static func reply(_ userInfo: [AnyHashable: Any]) -> NotificationReply? {
        guard let server = userInfo["server_url"] as? String, let serverURL = origin(server),
              let reply = userInfo["reply"] as? [String: Any],
              let conversation = reply["conversation_id"] as? String, identifier(conversation),
              let message = reply["message_id"] as? String, !message.isEmpty, message.utf8.count <= 400,
              !message.unicodeScalars.contains(where: CharacterSet.controlCharacters.contains),
              let kind = reply["recipient_kind"] as? String,
              let recipient = reply["recipient_id"] as? String, identifier(recipient) else { return nil }
        let owner: ConversationOwner
        switch kind {
        case "chief" where recipient == "chief": owner = .chief
        case "manager": owner = .manager(recipient)
        case "ticket": owner = .ticket(recipient)
        default: return nil
        }
        let aps = userInfo["aps"] as? [String: Any]
        let alert = aps?["alert"] as? [String: Any]
        let name = (alert?["title"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        return NotificationReply(serverURL: serverURL, conversationID: conversation, messageID: message, owner: owner,
                                 name: name.isEmpty ? "Regular Staff" : name)
    }

    private static func identifier(_ text: String) -> Bool {
        !text.isEmpty && text.count <= 200 && text.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-")).contains($0)
        }
    }

    /// A link in prose or a document. The web adds a query for an open file or a conversation,
    /// and puts the Manager before a Ticket that opened from it. The app opens the page itself.
    static func linkDestination(_ route: String) -> NotificationDestination? { destination(route, link: true) }

    /// A notification takes no query, so it cannot carry a hidden redirect.
    static func destination(_ route: String) -> NotificationDestination? { destination(route, link: false) }

    private static func destination(_ route: String, link: Bool) -> NotificationDestination? {
        let path: String
        if route.hasPrefix("/#/") { path = String(route.dropFirst(2)) }
        else if route.hasPrefix("#/") { path = String(route.dropFirst()) }
        else { return nil }
        guard let parts = URLComponents(string: path), parts.host == nil,
              parts.scheme == nil, parts.fragment == nil else { return nil }
        let components = parts.path.split(separator: "/", omittingEmptySubsequences: false)
        func identifier(_ value: Substring) -> String? {
            let text = String(value)
            guard !text.isEmpty, text.count <= 200,
                  text.unicodeScalars.allSatisfy({ CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "_-" )).contains($0) }) else { return nil }
            return text
        }
        if path == "/" { return .review(ticketID: nil) }
        if parts.path == "/review" {
            let ticket = parts.queryItems?.first(where: { $0.name == "ticket" })?.value
            if let ticket {
                guard let id = identifier(Substring(ticket)) else { return nil }
                return .review(ticketID: id)
            }
            return .review(ticketID: nil)
        }
        guard link || parts.query == nil else { return nil }
        if parts.path == "/agents/chief-of-staff" || parts.path == "/workspace/chief-of-staff" { return .chief }
        if components.count == 4, components[1] == "workspace",
           ["manager", "item"].contains(components[2]),
           let id = identifier(components[3]) { return .orchestrator(id) }
        if components.count == 3, components[1] == "workspace",
           let id = identifier(components[2]) { return .ticket(id) }
        // An encoded slash inside a Manager's ID must not read as a Ticket.
        let encoded = parts.percentEncodedPath.split(separator: "/", omittingEmptySubsequences: false)
        if link, encoded.count == 5, encoded[1] == "workspace", ["manager", "item"].contains(encoded[2]),
           identifier(encoded[3]) != nil, let id = identifier(encoded[4]) { return .ticket(id) }
        return nil
    }
}
