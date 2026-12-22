import Foundation

/// The share sheet's connection to the home. It sends with the app's message requests.
struct ShareClient: MessageTransport {
    let baseURL: URL
    var session: URLSession = .shared
    var homeCompatibility = HomeCompatibility()
    private var homeIsChecked = false

    init(baseURL: URL, session: URLSession = .shared, homeCompatibility: HomeCompatibility = HomeCompatibility()) {
        self.baseURL = baseURL; self.session = session; self.homeCompatibility = homeCompatibility
    }

    /// The check before a send, on its own. A fault here comes before the message left, and a
    /// fault of the client that this returns is a fault of the send itself.
    func checkedForSend() async throws -> ShareClient {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        var client = self
        client.homeIsChecked = true
        return client
    }

    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse) {
        if !homeIsChecked {
            try await requireCompatibleHome(homeCompatibility, session: session, fresh: request.httpMethod != "GET")
        }
        return try await session.data(for: request)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        return try await session.upload(for: request, fromFile: file)
    }
}
