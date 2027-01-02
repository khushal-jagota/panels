import Foundation
import Observation

struct APIError: LocalizedError, Sendable {
    let status: Int
    let message: String
    /// The proxy answered in place of the home, or the home said that it stops or starts. It is
    /// a lost connection.
    var homeDidNotAnswer = false
    var beforeSend = false
    var isUpdateRequired: Bool {
        status == 426 && (message == NativeBuildGate.message || message == HomeCompatibility.message)
    }
    var isChangedButton: Bool { status == 409 && message.hasPrefix("This button changed ") }
    var isChangedProposal: Bool {
        status == 400 && message.hasPrefix("the visible proposal changed; read it again before ")
    }
    var errorDescription: String? { isChangedProposal ? "This changed, review again" : message }
}

extension APIError {
    /// What the home says in a 503 that passes by itself: while it stops or starts, or while its
    /// navigation changes. Over HTTP and over the live socket.
    private static let stopNotes: Set<String> = ["the server is shutting down", "navigation view is unavailable",
                                                 "navigation publication is not ready"]

    /// A 503 with a plain `detail`. Each other text says why the home refused, for example that
    /// a machine is unavailable, which can last for hours.
    static func unavailable(_ detail: String) -> APIError {
        let stops = stopNotes.contains(detail)
        return APIError(status: 503, message: stops ? "Server returned HTTP 503." : detail, homeDidNotAnswer: stops)
    }
}

/// The port of web/src/lib/serverError.ts. Agents read these sentences too, so the server keeps
/// its own words.
enum ScreenSentence {
    static func of(_ sentence: String) -> String {
        switch sentence {
        case "This Worker conversation was restarted": return "This task’s conversation was restarted"
        case "Choose The Boss or another Manager for the Workers.": return "Choose The Boss or another Manager for the tasks."
        default: break
        }
        let moved = "The Manager's Workers changed,"
        if sentence.hasPrefix(moved) { return "The Manager’s tasks changed," + sentence.dropFirst(moved.count) }
        if sentence.hasPrefix("Worker \""), sentence.contains("\" is damaged and cannot move.") {
            return "Task" + sentence.dropFirst("Worker".count)
        }
        return sentence
    }
}

/// A header that the app and the home share. A home before level 3 knows only the earlier name.
enum HomeHeader: String {
    case client = "Client", build = "iOS-Build", appSHA = "App-SHA"
    case writeAdmitted = "Write-Admitted", serverLocation = "Server-Location", chatPreview = "Chat-Preview"

    var name: String { "X-Regular-Staff-" + rawValue }
    var earlierName: String { "X-Panels-" + rawValue }
}

extension URLRequest {
    mutating func setValue(_ value: String?, for header: HomeHeader) {
        setValue(value, forHTTPHeaderField: header.name)
        setValue(value, forHTTPHeaderField: header.earlierName)
    }
}

extension HTTPURLResponse {
    func value(for header: HomeHeader) -> String? {
        value(forHTTPHeaderField: header.name) ?? value(forHTTPHeaderField: header.earlierName)
    }

    /// Tailscale Serve stands before the home and answers 502, 503 or 504 itself while the home
    /// restarts. The home writes its own errors as JSON, and its one empty 503 has a
    /// Cache-Control header.
    var homeDidNotAnswer: Bool {
        guard [502, 503, 504].contains(statusCode), value(forHTTPHeaderField: "Cache-Control") == nil else { return false }
        return value(forHTTPHeaderField: "Content-Type")?.lowercased().contains("json") != true
    }
}

/// TLS, ATS and malformed URL or response errors do not pass by themselves, so they are no
/// passing network fault.
enum ServerConnectionFailure {
    case unreachable
    /// The home gave no answer, so it can hold what the request sent.
    case uncertain

    /// The server is reached over Tailscale, and when Tailscale drops, its MagicDNS name stops
    /// resolving. That is the same as offline.
    init?(_ error: any Error) {
        if (error as? APIError)?.homeDidNotAnswer == true { self = .unreachable; return }
        let error = error as NSError
        guard error.domain == NSURLErrorDomain else { return nil }
        switch URLError.Code(rawValue: error.code) {
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .notConnectedToInternet,
             .dataNotAllowed, .internationalRoamingOff: self = .unreachable
        case .timedOut, .networkConnectionLost: self = .uncertain
        default: return nil
        }
    }
}

protocol MessageTransport: Sendable {
    var baseURL: URL { get }
    var session: URLSession { get }
    var homeCompatibility: HomeCompatibility { get }
    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse)
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse)
}

struct ConversationSendBody: Sendable {
    let data: Data

    init(_ message: ConversationSend) throws {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        data = try encoder.encode(message)
    }
}

extension MessageTransport {
    static func decoder() -> JSONDecoder {
        let decoder = JSONDecoder()
        decoder.keyDecodingStrategy = .convertFromSnakeCase
        return decoder
    }

    func url(_ path: String, query: [URLQueryItem] = []) throws -> URL {
        guard var components = URLComponents(url: baseURL, resolvingAgainstBaseURL: false),
              ["https", "http"].contains(components.scheme), components.host != nil else {
            throw APIError(status: 0, message: "Enter a valid server URL in Settings.")
        }
        components.path = path
        components.queryItems = query.isEmpty ? nil : query
        components.fragment = nil
        guard let url = components.url else { throw URLError(.badURL) }
        return url
    }

    func request(_ target: URL) throws -> URLRequest {
        guard !NativeBuildGate.requiresUpdate(baseURL) else {
            throw APIError(status: 426, message: NativeBuildGate.message)
        }
        guard !DeviceRemoval.isRemoved(from: baseURL) else {
            // Tell the app again: the first refusal may have come while no screen was listening.
            DeviceRemoval.announce(baseURL)
            throw APIError(status: 410, message: DeviceRemoval.message)
        }
        var request = URLRequest(url: target)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(NativeBuildGate.build, for: .build)
        request.setValue(try NativeClientIdentity.header(), for: .client)
        return request
    }

    static func validate(_ response: URLResponse, data: Data = Data()) throws {
        guard let http = response as? HTTPURLResponse else { throw URLError(.badServerResponse) }
        if NativeBuildGate.isRefusal(http, data: data) {
            if let url = http.url { NativeBuildGate.requireUpdate(url) }
            throw APIError(status: 426, message: NativeBuildGate.message)
        }
        // The transport that sent the request has already told the app; see APIClient.data(for:).
        if DeviceRemoval.isRefusal(http, data: data) { throw APIError(status: 410, message: DeviceRemoval.message) }
        guard (200..<300).contains(http.statusCode) else {
            let detail = (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error
            let message = detail?.message.map(ScreenSentence.of)
            if http.statusCode == 503, detail?.code == "update_in_progress",
               http.value(for: .writeAdmitted) == "false" {
                throw APIError(status: 503, message: message ?? "Server returned HTTP 503.", beforeSend: true)
            }
            let reason = message ?? (try? JSONDecoder().decode(PlainDetail.self, from: data))?.detail
            if message == nil, http.statusCode == 503, let reason {
                throw APIError.unavailable(reason)
            }
            throw APIError(status: http.statusCode, message: reason ?? "Server returned HTTP \(http.statusCode).",
                           homeDidNotAnswer: message == nil && http.homeDidNotAnswer)
        }
    }

    func sendConversation(_ owner: ConversationOwner, message: ConversationSend) async throws -> ConversationDelivery {
        let delivery = try await sendConversation(owner, body: ConversationSendBody(message))
#if os(iOS)
        // The foreground app can finish its outbox write while iOS records the interaction.
        if delivery.accepted { Task { await ShareSuggestion.donate(home: baseURL, owner: owner) } }
#endif
        return delivery
    }

    func sendConversation(_ owner: ConversationOwner, body: ConversationSendBody) async throws -> ConversationDelivery {
        var request = try self.request(try url(owner.path + "/send"))
        request.httpMethod = "POST"
        request.timeoutInterval = RequestLimits.sendOrPreview
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body.data
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(ConversationDelivery.self, from: data)
    }

    func reserveUpload(fileName: String, byteCount: Int64, destination: UploadDestination) async throws -> UploadStatus {
        var request = try self.request(try url("/api/conversation/attachment-uploads"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(UploadReservation(destination: destination, filename: fileName, byteCount: byteCount))
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(UploadStatus.self, from: data)
    }

    func uploadStatus(_ id: String) async throws -> UploadStatus {
        var request = try self.request(try url("/api/conversation/attachment-uploads/\(id)"))
        request.timeoutInterval = RequestLimits.standard
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(UploadStatus.self, from: data)
    }

    func cancelUpload(_ id: String) async throws {
        var request = try self.request(try url("/api/conversation/attachment-uploads/\(id)"))
        request.httpMethod = "DELETE"
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
    }

    /// Sends the bytes from the file, so a large file never sits in memory.
    func upload(_ file: URL, uploadID: String) async throws -> UploadStatus {
        var request = try self.request(try url("/api/conversation/attachment-uploads/\(uploadID)/bytes"))
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.upload
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await self.upload(for: request, fromFile: file)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(UploadStatus.self, from: data)
    }
}

/// The server's error body. A protocol extension cannot nest types.
private struct ErrorEnvelope: Decodable {
    struct Detail: Decodable { let code: String?; let message: String? }
    let error: Detail
}
private struct PlainDetail: Decodable { let detail: String }
private struct UploadReservation: Encodable {
    let destination: UploadDestination
    let filename: String
    let byteCount: Int64
}

/// UserDefaults is thread-safe, so API adapters can use this outside the main actor.
enum NativeBuildGate {
    static let message = "Update Regular Staff from TestFlight"
    static let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
    private static func key(_ url: URL) -> String {
        "regularstaff.updateRequired.\(build).\(url.scheme ?? "https")://\(url.host ?? ""):\(url.port ?? (url.scheme == "http" ? 80 : 443))"
    }
    /// Streaming transports have no error body until after headers. 426 is reserved for the
    /// native gate on this server, including stream admission.
    static func isRefusal(_ response: URLResponse, data: Data) -> Bool {
        guard (response as? HTTPURLResponse)?.statusCode == 426 else { return false }
        return data.isEmpty || (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error.code == "ios_update_required"
    }
    static func requiresUpdate(_ url: URL) -> Bool { UserDefaults.standard.bool(forKey: key(url)) }
    static func requireUpdate(_ url: URL) { UserDefaults.standard.set(true, forKey: key(url)) }
}

enum AppLink {
    static let scheme = "regularstaff"
    /// A home before level 3 always returns from a sign-in to this one.
    static let earlierScheme = "panels"
    static func signInReturn(homeLevel: Int?) -> String { (homeLevel ?? 0) >= 3 ? scheme : earlierScheme }
}

enum HomeNeed: Equatable, Sendable {
    static let message = "Update Regular Staff on your home first"

    case level(Int)
    /// Home level 2 added one upload address for every kind of file.
    static let attachmentUploads = HomeNeed.level(2)
    case sent(Bool)

    func reason(homeLevel: Int?) -> String? {
        switch self {
        case .level(let needed): homeLevel.map { $0 < needed } == true ? Self.message : nil
        case .sent(let sent): sent ? nil : Self.message
        }
    }

    /// The home that first sent a review plan with each Ticket also takes an approval that names
    /// no Reviewer. The one before it takes such an approval only where nobody is left to choose.
    static func approval(reviewPlanSent: Bool, nobodyToChoose: Bool) -> HomeNeed { .sent(reviewPlanSent || nobodyToChoose) }
    static func reviewerChoice(reviewPlanSent: Bool) -> HomeNeed { .sent(reviewPlanSent) }
}

@MainActor @Observable final class HomeCompatibility {
    nonisolated static let message = "Update your Regular Staff home"
    private nonisolated static let legacyLevel = 1
    // Every home supports the original level. Raise this only when the app needs a newer contract.
    private nonisolated static let minimumHomeLevel = 2

    private(set) var level: Int?
    var requiresUpdate: Bool { level.map { $0 < minimum } == true }
    private let minimum: Int
    private let recheck: Duration
    @ObservationIgnored private var checkedUntil: ContinuousClock.Instant?
    @ObservationIgnored private var probe: Task<Void, Error>?

    @ObservationIgnored private var checkedHome: HomeLocation?
    @ObservationIgnored private var identityProbe: Task<HomeLocation, Error>?

    struct Moved: Error {
        let reply: HomeLocation.Reply
    }

    /// The first reads and the live socket can start together. Share their anonymous check.
    func verify(_ saved: SavedHome, session: URLSession, fresh: Bool) async throws -> HomeLocation {
        if !fresh, let checkedHome, saved.location == checkedHome { return checkedHome }
        if let identityProbe { return try await identityProbe.value }
        checkedHome = nil
        let task = Task {
            let reply = try await HomeLocation.ask(saved.address, session: session)
            guard case .active(let proof) = reply else { throw Moved(reply: reply) }
            guard saved.accepts(proof) else { throw URLError(.cannotConnectToHost) }
            return proof
        }
        identityProbe = task
        defer { identityProbe = nil }
        let proof = try await task.value
        checkedHome = proof
        return proof
    }

    nonisolated init(minimum: Int = HomeCompatibility.minimumHomeLevel, recheck: Duration = .seconds(5)) {
        self.minimum = minimum
        self.recheck = recheck
    }

    /// A home keeps its level while the app runs, and each new connection reads it again, so a level
    /// that is high enough asks nothing. While no level is known, only a `fresh` caller waits for it.
    func require(fresh: Bool = false, read: @escaping @Sendable () async throws -> Data) async throws {
        guard minimum > Self.legacyLevel, level == nil || requiresUpdate else { return }
        if level == nil, !fresh {
            Task { try? await readLevel(read: read) }
            return
        }
        do { try await readLevel(fresh: fresh, read: read) }
        // A refusal or a redirect gives no level. Let the request itself go, because its answer
        // tells the app that the home moved or removed this iPhone.
        catch let error as APIError where error.status != 426 { return }
        catch let error as URLError where error.code == .badServerResponse { return }
        try Task.checkCancellation()
        if requiresUpdate { throw APIError(status: 426, message: Self.message) }
    }

    func readLevel(fresh: Bool = false, read: @escaping @Sendable () async throws -> Data) async throws {
        if let probe {
            try await probe.value
        } else if fresh || (checkedUntil ?? .now) <= .now {
            checkedUntil = nil
            let probe = Task {
                defer { self.probe = nil }
                struct Metadata: Decodable {
                    let iosHomeCompatibilityLevel: Int?
                }
                let data = try await read()
                let decoder = JSONDecoder()
                decoder.keyDecodingStrategy = .convertFromSnakeCase
                let metadata = try decoder.decode(Metadata.self, from: data)
                level = metadata.iosHomeCompatibilityLevel ?? Self.legacyLevel
                checkedUntil = .now + recheck
            }
            self.probe = probe
            try await probe.value
        }
    }
}

extension MessageTransport {
    func requireCompatibleHome(_ compatibility: HomeCompatibility, session: URLSession, fresh: Bool = false) async throws {
        try await compatibility.require(fresh: fresh) { try await homeMetadata(session: session) }
    }
    /// A failure is read once more, because the call can have joined a read that a lost
    /// connection left behind.
    func readHomeLevel(_ compatibility: HomeCompatibility, session: URLSession) async throws {
        do { try await compatibility.readLevel(fresh: true) { try await homeMetadata(session: session) } }
        catch { try await compatibility.readLevel(fresh: true) { try await homeMetadata(session: session) } }
    }
    private func homeMetadata(session: URLSession) async throws -> Data {
        // It names no device. A late question must not give an erased iPhone a new ID.
        let request = URLRequest(url: try self.url("/api/meta"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: RequestLimits.short)
        let (data, response) = try await session.data(for: request, delegate: DirectRequest.shared)
        guard let url = response.url,
              url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port else {
            throw URLError(.badServerResponse)
        }
        try Self.validate(response, data: data)
        return data
    }
}

/// Apple gives an app no model name, so this table goes stale with each new phone.
enum DeviceModelName {
    static func name(_ identifier: String) -> String {
        if let known = names[identifier] { return known }
        return identifier.hasPrefix("iPad") ? "iPad" : "iPhone"
    }

    private static let names: [String: String] = [
        "iPhone12,1": "iPhone 11", "iPhone12,3": "iPhone 11 Pro", "iPhone12,5": "iPhone 11 Pro Max",
        "iPhone12,8": "iPhone SE (2nd generation)",
        "iPhone13,1": "iPhone 12 mini", "iPhone13,2": "iPhone 12", "iPhone13,3": "iPhone 12 Pro", "iPhone13,4": "iPhone 12 Pro Max",
        "iPhone14,4": "iPhone 13 mini", "iPhone14,5": "iPhone 13", "iPhone14,2": "iPhone 13 Pro", "iPhone14,3": "iPhone 13 Pro Max",
        "iPhone14,6": "iPhone SE (3rd generation)",
        "iPhone14,7": "iPhone 14", "iPhone14,8": "iPhone 14 Plus", "iPhone15,2": "iPhone 14 Pro", "iPhone15,3": "iPhone 14 Pro Max",
        "iPhone15,4": "iPhone 15", "iPhone15,5": "iPhone 15 Plus", "iPhone16,1": "iPhone 15 Pro", "iPhone16,2": "iPhone 15 Pro Max",
        "iPhone17,3": "iPhone 16", "iPhone17,4": "iPhone 16 Plus", "iPhone17,1": "iPhone 16 Pro", "iPhone17,2": "iPhone 16 Pro Max",
        "iPhone17,5": "iPhone 16e",
        "iPhone18,3": "iPhone 17", "iPhone18,4": "iPhone Air", "iPhone18,1": "iPhone 17 Pro", "iPhone18,2": "iPhone 17 Pro Max",
        "iPhone18,5": "iPhone 17e",
        "iPhone19,2": "iPhone 18 Pro", "iPhone19,3": "iPhone 18 Pro Max", "iPhone19,4": "iPhone Duo",
    ]
}

/// The app and its share extension share one id, so one iPhone is one row on the Devices list.
/// Only the app creates it, and it moves the id that earlier builds kept in the app's own
/// defaults.
enum NativeClientIdentity {
    struct Keychain: Sendable {
        /// Nil only when there is no item. Any other failure throws.
        var read: @Sendable () throws -> Data?
        var store: @Sendable (Data) throws -> Void
        var remove: @Sendable () throws -> Void

        static func memory() -> Keychain {
            let box = Box()
            return Keychain(read: { box.lock.withLock { box.data } },
                            store: { data in box.lock.withLock { box.data = data } },
                            remove: { box.lock.withLock { box.data = nil } })
        }
    }
    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var data: Data?
    }
    struct MissingIdentity: LocalizedError {
        var errorDescription: String? { "Open Regular Staff once, then share again." }
    }

    static let legacyKey = "regularstaff.client.deviceID"
    private static let keychainKey = "clientDeviceID"
    private static let lock = NSLock()
    nonisolated(unsafe) private static var cached: String?
#if os(iOS)
    private static let keychain = Keychain(
        read: { try SharedServerAddress.read(keychainKey) },
        store: { try SharedServerAddress.store($0, for: keychainKey) },
        remove: { try SharedServerAddress.remove(keychainKey) })
#else
    // Host tests run on a Mac. They keep the id in memory, never in the Mac's own keychain.
    private static let keychain = Keychain.memory()
#endif
    private static let inExtension = Bundle.main.bundlePath.hasSuffix(".appex")

    /// Throws when the keychain cannot be read or written, as before the first unlock. A new id
    /// is made only for no item.
    static func deviceID() throws -> String {
        try lock.withLock {
            if let cached { return cached }
            let id = try resolve(keychain: keychain, defaults: .standard, inExtension: inExtension)
            cached = id
            return id
        }
    }

    /// It never makes an ID, so after an erase a late answer cannot bring an ID back.
    static func current() -> String? {
        lock.withLock { cached ?? ((try? keychain.read()) ?? nil).map { String(decoding: $0, as: UTF8.self) } }
    }

    static func deviceID(in request: URLRequest) -> String? {
        struct Sent: Decodable { let device_id: String }
        guard let header = request.value(forHTTPHeaderField: HomeHeader.client.name) else { return nil }
        return (try? JSONDecoder().decode(Sent.self, from: Data(header.utf8)))?.device_id
    }

    static func resolve(keychain: Keychain, defaults: UserDefaults, inExtension: Bool) throws -> String {
        let earlier = defaults.string(forKey: legacyKey)
        if let shared = try keychain.read() {
            if earlier != nil { defaults.removeObject(forKey: legacyKey) }
            return String(decoding: shared, as: UTF8.self)
        }
        if inExtension {
            guard let earlier else { throw MissingIdentity() }
            return earlier
        }
        let id = earlier ?? UUID().uuidString
        try keychain.store(Data(id.utf8))
        defaults.removeObject(forKey: legacyKey)
        return id
    }

    static func adopt(_ id: String) throws {
        try lock.withLock {
            try keychain.store(Data(id.utf8))
            UserDefaults.standard.removeObject(forKey: legacyKey)
            cached = id
        }
        DeviceRemoval.startAgain()
    }

    /// iOS can keep the share sheet's process after the app took a new ID. Each sheet reads the
    /// ID again, and a home that refused the old one is asked again.
    static func readAgain() {
        lock.withLock { cached = nil }
        DeviceRemoval.startAgain()
    }

    static func forget() throws {
        try forget(keychain: keychain, defaults: .standard)
    }

    static func forget(keychain: Keychain, defaults: UserDefaults) throws {
        try lock.withLock {
            cached = nil
            defaults.removeObject(forKey: legacyKey)
            try keychain.remove()
        }
    }

    static let name: String = {
        // A simulator reports the Mac's processor here, and names the phone it plays in its environment.
        if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return DeviceModelName.name(simulated) }
        var system = utsname()
        uname(&system)
        return DeviceModelName.name(withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) })
    }()

    private struct Identity: Encodable {
        let kind = "ios"
        let device_id: String
        let name: String
        let version: String
        let build: Int?
        /// This app closes the page of an agent that asks first (`SealedPage`).
        let closed_pages = 1
        let page_links = 1
        /// The app knows the links and the reply name of Regular Staff. A home then uses them.
        let address_scheme = AppLink.scheme
    }

    static func header() throws -> String { try header(id: deviceID()) }

    static func header(id: String) throws -> String {
        let identity = Identity(device_id: id, name: name, version: NativeBuildGate.build, build: Int(NativeBuildGate.build))
        return String(decoding: try JSONEncoder().encode(identity), as: UTF8.self)
    }
}
