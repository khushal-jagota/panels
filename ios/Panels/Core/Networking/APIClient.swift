import Foundation

/// A failed request is not proof that the server itself cannot be reached.
struct ServerReadFailure: LocalizedError, Sendable {
    let isServerUnreachable: Bool
    /// A passing transport failure: no network, a dropped connection, a timeout, a
    /// cancel, a lost live socket, or an answer from the proxy and not from the home. TLS,
    /// ATS and malformed URL or response errors do not pass by themselves.
    let cannotReach: Bool
    let message: String
    /// A read that a lost connection failed emits no local note. The shared connection
    /// owner decides when a loss shows its banner.
    var note: String? { cannotReach ? nil : message }
    /// A network fault or a cancel. An answer from the proxy is not in here: `homeDidNotAnswer`
    /// names it.
    static func isPassing(_ error: any Error) -> Bool {
        if error is APIError { return false }
        return isCancel(error) || ServerConnectionFailure(error) != nil
    }
    static func isCancel(_ error: any Error) -> Bool {
        error is CancellationError || (error as? URLError)?.code == .cancelled
    }
    /// The live socket reports a drop below the web request layer: the system's own socket
    /// errors, a close by the home, for example at its restart, or a skipped frame. These
    /// leave no note. They are not in `isPassing`, which also decides what the outbox sends again.
    private static func isLiveSocketLoss(_ error: any Error) -> Bool {
        switch error as? LiveSocketError {
        case .closed, .sequenceGap: return true
        case .malformed: return false
        case nil: break
        }
        let error = error as NSError
        guard error.domain == NSPOSIXErrorDomain, let code = POSIXErrorCode(rawValue: Int32(clamping: error.code)) else { return false }
        return [.ENOTCONN, .ECONNRESET, .ECONNABORTED, .ECONNREFUSED, .EPIPE, .ENETDOWN, .ENETUNREACH,
                .ENETRESET, .EHOSTDOWN, .EHOSTUNREACH, .ETIMEDOUT].contains(code)
    }
    var errorDescription: String? { message }
    static func note(_ error: any Error) -> String? { ServerReadFailure(error).note }

    init(_ error: any Error) {
        if let failure = error as? ServerReadFailure { self = failure; return }
        let fault = ServerConnectionFailure(error)
        // Only a network fault. An answer of the proxy means a home that restarts.
        isServerUnreachable = fault == .unreachable && !(error is APIError)
        cannotReach = fault != nil || Self.isCancel(error) || Self.isLiveSocketLoss(error)
        message = error.localizedDescription
    }
}

/// What a failed action says beside its control. A lost answer is not a failure: the home may
/// have done the work.
enum ServerActionFailure {
    static let notDone = "Not done: can't reach Regular Staff."
    static let notConfirmed = "Not confirmed. It may be done."

    /// The change left the phone and the home's answer never came.
    static func mayBeDone(_ error: any Error) -> Bool {
        if error is UnconfirmedAction || (error as? APIError)?.homeDidNotAnswer == true { return true }
        return ServerConnectionFailure(error) == .uncertain
    }
    static func message(_ error: any Error) -> String {
        mayBeDone(error) ? notConfirmed : readMessage(error)
    }
    /// The line of a save that failed. The words for a lost connection already say what happened.
    static func unsaved(_ reason: String, mark: String = " · ") -> String {
        [notDone, notConfirmed].contains(reason) ? reason : "Not saved" + mark + reason
    }
    /// For an action that only reads, such as Share: a lost answer changed nothing.
    static func readMessage(_ error: any Error) -> String {
        let failure = ServerReadFailure(error)
        return failure.cannotReach && !ServerReadFailure.isCancel(error) ? notDone : failure.message
    }
}

/// The home could not say what it recorded, so nothing was sent again.
struct UnconfirmedAction: Error {}

/// One action that a repeat would harm. After a lost answer the next press first reads what
/// the home recorded. It sends again only if the home did not record the first press.
@MainActor final class ConfirmedAction {
    private(set) var unconfirmed = false

    /// Nil when the home had recorded the earlier press, so nothing was sent.
    func run<T: Sendable>(recorded: () async throws -> Bool, send: () async throws -> T) async throws -> T? {
        if unconfirmed {
            let done: Bool
            do { done = try await recorded() }
            catch { throw ServerReadFailure(error).cannotReach ? UnconfirmedAction() : error }
            unconfirmed = false
            if done { return nil }
        }
        do { return try await send() }
        catch { unconfirmed = ServerActionFailure.mayBeDone(error); throw error }
    }
}

/// Reports the first bytes of a download. The async download call itself returns only at the end.
final class DownloadArrival: NSObject, URLSessionTaskDelegate, @unchecked Sendable {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
    typealias Report = @MainActor @Sendable () -> Void
    private let report: Report
    private var received: NSKeyValueObservation?
    init(_ report: @escaping Report) { self.report = report }
    func urlSession(_ session: URLSession, didCreateTask task: URLSessionTask) {
        received = task.observe(\.countOfBytesReceived, options: [.old]) { [report] _, change in
            if change.oldValue == 0 { Task { @MainActor in report() } }
        }
    }
}

/// Shared reads and Ticket machine catalogue transport.
struct APIClient: MessageTransport {
    let baseURL: URL
    var session: URLSession = .shared
    var serverConnection: ServerConnection? = nil
    /// The one live socket of this server. Nil where a client never follows live updates.
    var live: LiveSocket? = nil
    var homeCompatibility = HomeCompatibility()

    func verifySocketHome() async throws {
        // An upgrade can start offline. A failed handshake gives no body, so the next
        // connection try must still be able to show Connect before we know an identity.
        if let saved = SettingsServerAddress.selection(), saved.address == baseURL,
           saved.location == nil, baseURL.scheme == "https", await serverConnection?.lastFailure != nil,
           let reply = try? await HomeLocation.ask(baseURL, session: HomeLocation.probeSession(session)) {
            switch reply {
            case .active(let proof):
                try await SettingsServerAddress.confirm(proof, replacing: saved)
                if proof.needsUpdate { throw APIError(status: 426, message: NativeBuildGate.message) }
                return
            case .moved:
                await serverConnection?.moved(from: saved, reply: reply)
                throw URLError(.cannotConnectToHost)
            }
        }
        try await verifyHome(fresh: true)
    }

    func verifyHome(fresh: Bool) async throws {
        guard SettingsServerAddress.latest(baseURL) == baseURL else { throw CancellationError() }
        guard let saved = SettingsServerAddress.selection(), saved.address == baseURL, let known = saved.location else { return }
        guard !known.needsUpdate else { throw APIError(status: 426, message: NativeBuildGate.message) }
        let proof: HomeLocation
        do {
            proof = try await homeCompatibility.verify(saved, session: HomeLocation.probeSession(session), fresh: fresh)
        } catch let move as HomeCompatibility.Moved {
            await serverConnection?.moved(from: saved, reply: move.reply)
            throw URLError(.cannotConnectToHost)
        }
        try await SettingsServerAddress.confirm(proof, replacing: saved)
        if proof.needsUpdate { throw APIError(status: 426, message: NativeBuildGate.message) }
    }

    private func admit(_ request: URLRequest) async throws {
        let path = request.url?.path
        let write = request.httpMethod != "GET" && request.httpMethod != "HEAD"
        // The live socket proved this home before opening. A background send has no such connection.
        let connected = write ? await live?.ready == true : false
        try await verifyHome(fresh: write && !connected)
        // The metadata check and existing owner-authorized home recovery stay reachable.
        if !write, path == "/api/meta" || path == "/api/updates" { return }
        if request.httpMethod == "POST", let path,
           path == "/api/updates/install" ||
            path.wholeMatch(of: #/\/api\/updates\/attempts\/[^\/]+\/retry/#) != nil { return }
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: write)
    }

    private func checkResponse(_ response: URLResponse, saved: SavedHome?) async throws {
        guard let saved, saved.address == baseURL else { return }
        guard DeviceRemoval.answered(by: baseURL, response: response.url), let http = response as? HTTPURLResponse else {
            throw URLError(.cannotConnectToHost)
        }
        let named = HomeLocation.Answer.header(http)
        if http.statusCode == 503, let named, named.state == "moved" {
            if baseURL.scheme == "https", let move = named.move {
                await serverConnection?.moved(from: saved, reply: move)
            }
            throw URLError(.cannotConnectToHost)
        }
        if http.homeDidNotAnswer { return }
        if let proof = named?.active(at: baseURL, update: http.statusCode == 426) {
            try await SettingsServerAddress.confirm(proof, replacing: saved)
        } else if saved.location != nil && (http.statusCode != 503 || named != nil) {
            throw URLError(.cannotConnectToHost)
        }
    }

    private func cacheID(_ url: URL) -> String {
        var parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
        let storage = URLComponents(url: SettingsServerAddress.storage(baseURL), resolvingAgainstBaseURL: false)!
        parts.host = storage.host
        parts.port = storage.port
        return parts.string ?? url.absoluteString
    }

    func get<T: Decodable & Sendable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        let (data, url) = try await responseData(path, query: query)
        let value = try Self.decoder().decode(T.self, from: data)
        if Self.cacheable(path) {
            await LocalStore.shared.enqueueCacheResponse(server: LocalStore.server(baseURL), id: cacheID(url), data: data)
        }
        return value
    }

    /// All ordinary transports announce actual network contact before decoding or
    /// HTTP validation. Saved responses never pass through this boundary.
    func data(for request: URLRequest, navigation: Bool = false) async throws -> (Data, URLResponse) {
        let attempt = await serverConnection?.attempt(server: baseURL)
        do {
            try await admit(request)
            let saved = SettingsServerAddress.selection()
            let result: (Data, URLResponse)
            do { result = try await session.data(for: request, delegate: DirectRequest.shared) }
            catch {
                // The move check cannot tell whether the home already applied this action.
                if request.httpBody != nil { try? await checkInterruptedWrite(error, saved: saved) }
                throw error
            }
            try await checkResponse(result.1, saved: saved)
            await serverConnection?.answered(attempt, response: result.1)
            if DeviceRemoval.isRefusal(result.1, data: result.0, from: baseURL) {
                DeviceRemoval.refused(by: baseURL, deviceID: NativeClientIdentity.deviceID(in: request))
            }
            if navigation, let http = result.1 as? HTTPURLResponse, http.homeDidNotAnswer {
                await serverConnection?.failed(APIError(status: http.statusCode, message: "", homeDidNotAnswer: true), attempt: attempt)
            }
            return result
        } catch {
            if navigation, !Task.isCancelled { await serverConnection?.failed(error, attempt: attempt) }
            throw error
        }
    }

    /// `arriving` runs once, when the first bytes of the file are in.
    func download(for request: URLRequest, arriving: @escaping DownloadArrival.Report = {}) async throws -> (URL, URLResponse) {
        try await admit(request)
        let attempt = await serverConnection?.attempt(server: baseURL)
        let saved = SettingsServerAddress.selection()
        let result = try await session.download(for: request, delegate: DownloadArrival(arriving))
        try await checkResponse(result.1, saved: saved)
        await serverConnection?.answered(attempt, response: result.1)
        return result
    }

    // A move can interrupt the request body before the old server returns its 503.
    private func checkInterruptedWrite(_ error: Error, saved: SavedHome?) async throws {
        guard let code = (error as? URLError)?.code, [.networkConnectionLost, .timedOut].contains(code),
              let saved, saved.address == baseURL, baseURL.scheme == "https" else { return }
        guard SettingsServerAddress.selection() == saved else { throw CancellationError() }
        guard let reply = try? await HomeLocation.ask(baseURL, session: HomeLocation.probeSession(session)),
              case .moved = reply else { return }
        await serverConnection?.moved(from: saved, reply: reply)
        throw URLError(.cannotConnectToHost)
    }

    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse) {
        try await admit(request)
        let attempt = await serverConnection?.attempt(server: baseURL)
        let saved = SettingsServerAddress.selection()
        let result: (Data, URLResponse)
        do { result = try await session.upload(for: request, fromFile: file, delegate: DirectRequest.shared) }
        catch {
            try await checkInterruptedWrite(error, saved: saved)
            throw error
        }
        try await checkResponse(result.1, saved: saved)
        await serverConnection?.answered(attempt, response: result.1)
        if DeviceRemoval.isRefusal(result.1, data: result.0, from: baseURL) {
            DeviceRemoval.refused(by: baseURL, deviceID: NativeClientIdentity.deviceID(in: request))
        }
        return result
    }

    func bytes(for request: URLRequest) async throws -> (URLSession.AsyncBytes, URLResponse, ServerConnection.Attempt?) {
        try await admit(request)
        let attempt = await serverConnection?.attempt(server: baseURL)
        let saved = SettingsServerAddress.selection()
        let (bytes, response) = try await session.bytes(for: request, delegate: DirectRequest.shared)
        try await checkResponse(response, saved: saved)
        await serverConnection?.answered(attempt, response: response)
        // A redirected stream cannot use its later lines as contact with this server.
        let sameServer = response.url.map { LocalStore.origin($0) == LocalStore.origin(baseURL) } == true
        return (bytes, response, response is HTTPURLResponse && sameServer ? attempt : nil)
    }

    func responseData(_ path: String, query: [URLQueryItem] = []) async throws -> (Data, URL) {
        var request = try self.request(try url(path, query: query))
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 25
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return (data, request.url!)
    }

    func managers(offset: Int = 0, settled: Bool? = false) async throws -> ManagersResponse {
        var query = [URLQueryItem(name: "detail", value: "summary"), .init(name: "limit", value: "30"), .init(name: "offset", value: String(offset))]
        if let settled { query.append(.init(name: "settled", value: String(settled))) }
        return try await get("/api/managers", query: query)
    }
    func tickets(offset: Int = 0, manager: Principal? = nil, filter: TicketFilter = .active) async throws -> TicketsResponse {
        var query = [URLQueryItem(name: "detail", value: "summary"), .init(name: "limit", value: "30"), .init(name: "offset", value: String(offset))]
        switch filter {
        case .active: query.append(.init(name: "is_backlogged", value: "false"))
        case .backlogged: query.append(.init(name: "is_backlogged", value: "true"))
        case .done: query += [.init(name: "include_terminal", value: "true"), .init(name: "stage", value: "done")]
        }
        if let manager {
            query.append(.init(name: "manager_kind", value: manager.kind))
            if manager.kind == "manager" { query.append(.init(name: "manager_id", value: manager.id)) }
        }
        return try await get("/api/tickets", query: query)
    }
    func ticket(_ id: String) async throws -> TicketDetail {
        let result: TicketRead = try await get("/api/tickets", query: [.init(name: "detail", value: "full"), .init(name: "id", value: id)])
        return result.detail
    }
    func ticketField(_ id: String, field: String) async throws -> TicketFieldBody { try await get("/api/tickets/\(id)/workspace/fields/\(field)") }
    func manager(_ id: String) async throws -> ManagerDetail { try await get("/api/managers/\(id)/workspace") }
    func chief() async throws -> ChiefDetail { try await get("/api/workers/chief-of-staff/settings") }
    func chiefConversation() async throws -> ConversationReference { try await get("/api/chief/conversation") }
    func artifacts(owner: ArtifactOwner, directory: String = "", offset: Int = 0) async throws -> ArtifactPage {
        try await get("/api/artifact-catalog/\(owner.kind.rawValue)/\(owner.id)", query: [.init(name: "directory", value: directory), .init(name: "offset", value: String(offset))])
    }
    /// The first page of a file list as this phone last read it.
    @MainActor func cachedArtifacts(owner: ArtifactOwner, directory: String = "") -> ArtifactPage? {
        cached("/api/artifact-catalog/\(owner.kind.rawValue)/\(owner.id)", query: [.init(name: "directory", value: directory), .init(name: "offset", value: "0")])
    }
}

enum TicketFilter: String, CaseIterable, Sendable { case active, backlogged, done }

// Cached data is explicit: preflight checks and receipt requests always use the network.
extension APIClient {
    static func cacheable(_ path: String) -> Bool {
        !path.contains("/receipts") && !path.contains("/body") && !path.contains("/pages") &&
        (path == "/api/workers" || path.hasPrefix("/api/tickets") ||
         path.hasPrefix("/api/managers") || path.hasPrefix("/api/worker-types") ||
         path == "/api/workers/chief-of-staff/settings" || path == "/api/chief/conversation" || path == "/api/drivers" ||
         path.hasPrefix("/api/conversation/conversations/") || path.hasPrefix("/api/artifact-catalog/ticket/"))
    }
    @MainActor func cached<T: Decodable>(_ path: String, query: [URLQueryItem] = []) -> T? {
        cachedRead(path, query: query)?.value
    }
    /// A saved response with the time it was saved.
    @MainActor func cachedRead<T: Decodable>(_ path: String, query: [URLQueryItem] = []) -> (value: T, saved: Date)? {
        guard let url = try? url(path, query: query),
              let row = try? LocalStore.shared.record(server: LocalStore.server(baseURL), kind: "cache", id: cacheID(url)),
              let value = try? Self.decoder().decode(T.self, from: row.payload) else { return nil }
        return (value, row.updated)
    }
    @MainActor func cachedTicket(_ id: String) -> TicketDetail? {
        cached("/api/tickets", query: [.init(name: "detail", value: "full"), .init(name: "id", value: id)])
    }
}

extension APIClient {
    /// A machine's model list. A Ticket whose machine is unknown is named in the body instead.
    func modelCatalogData(ticketID: String?, query: [URLQueryItem]) async throws -> Data {
        var request = try self.request(try url("/api/conversation/backends", query: query))
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = 25
        if let ticketID {
            request.httpMethod = "POST"
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["ticket_id": ticketID])
        }
        let (data, response) = try await self.data(for: request)
        do { try Self.validate(response, data: data) }
        catch let error as APIError where !error.homeDidNotAnswer {
            // This route says why in `detail`, for example that the machine is unavailable.
            guard let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let detail = answer["detail"] as? String else { throw error }
            throw APIError(status: error.status, message: detail)
        }
        return data
    }
}

extension APIClient {
    /// A driver's icon, through the shared request factory so the build header and the
    /// update gate apply. The URL carries the icon's content version.
    func driverIcon(_ target: URL) async throws -> Data {
        var request = try self.request(target)
        request.timeoutInterval = 25
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
        return data
    }
}
