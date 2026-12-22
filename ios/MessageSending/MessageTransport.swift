import Foundation
import Observation

// The requests that send a message to the server. The app's APIClient and the share
// sheet's client both conform, so a message from either one uses the same code.

struct APIError: LocalizedError, Sendable {
    let status: Int
    let message: String
    /// The proxy answered in place of the home, or the home said that it stops or starts. It is
    /// a lost connection.
    var homeDidNotAnswer = false
    /// The check failed before sending, or the home explicitly declined to admit the write.
    var beforeSend = false
    var isUpdateRequired: Bool {
        status == 426 && (message == NativeBuildGate.message || message == HomeCompatibility.message)
    }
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

extension HTTPURLResponse {
    /// Tailscale Serve stands before the home. While the home restarts, it answers 502, 503 or
    /// 504 itself. The home writes its own errors as JSON, and its one empty 503 has a
    /// Cache-Control header. The headers alone tell, so uploads, downloads and streams can ask too.
    var homeDidNotAnswer: Bool {
        guard [502, 503, 504].contains(statusCode), value(forHTTPHeaderField: "Cache-Control") == nil else { return false }
        return value(forHTTPHeaderField: "Content-Type")?.lowercased().contains("json") != true
    }
}

/// The one rule for which errors are only a passing network fault. The connection banner, the
/// read notes, the Review cards and the share sheet all ask it. TLS, ATS and malformed URL or
/// response errors do not pass by themselves, so they are no fault here.
enum ServerConnectionFailure {
    /// The request did not reach the home.
    case unreachable
    /// The home gave no answer, so it can hold what the request sent.
    case uncertain

    /// The host lookups are here too: the server is reached over Tailscale, and when
    /// Tailscale drops, its MagicDNS name stops resolving. That is the same as offline.
    init?(_ error: any Error) {
        // The proxy answered at once and the home did not, so this is as sure as a refused port.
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

/// What a message send needs from a connection to the server.
protocol MessageTransport: Sendable {
    var baseURL: URL { get }
    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse)
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse)
}

struct ConversationSendBody: Sendable {
    let data: Data
    let containsImages: Bool

    init(_ message: ConversationSend) throws {
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        data = try encoder.encode(message)
        containsImages = message.content.contains { $0.piece == "image" }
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

    /// Every native transport goes through this factory, including uploads and streams.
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
        request.setValue(NativeBuildGate.build, forHTTPHeaderField: "X-Panels-iOS-Build")
        request.setValue(try NativeClientIdentity.header(), forHTTPHeaderField: NativeClientIdentity.headerField)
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
            let message = detail?.message
            if http.statusCode == 503, detail?.code == "update_in_progress",
               http.value(forHTTPHeaderField: "X-Panels-Write-Admitted") == "false" {
                throw APIError(status: 503, message: message ?? "Server returned HTTP 503.", beforeSend: true)
            }
            if message == nil, http.statusCode == 503, let detail = (try? JSONDecoder().decode(PlainDetail.self, from: data))?.detail {
                throw APIError.unavailable(detail)
            }
            throw APIError(status: http.statusCode, message: message ?? "Server returned HTTP \(http.statusCode).",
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
        request.timeoutInterval = 30
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = body.data
        let (data, response) = try await self.data(for: request, navigation: false)
        do { try Self.validate(response, data: data) }
        catch let error as APIError where error.status == 422 && body.containsImages {
            // FastAPI admission errors use `detail`; other requests keep ordinary error handling.
            let detail = (try? JSONSerialization.jsonObject(with: data) as? [String: Any])?["detail"] as? String
            let reason = detail.map { " " + $0 + "." } ?? ""
            throw APIError(status: 422, message: "The server could not accept these photos." + reason + " Your draft is kept. Remove a photo or choose another photo, then try again.")
        }
        return try Self.decoder().decode(ConversationDelivery.self, from: data)
    }

    func reserveVideoUpload(_ video: SavedVideo, destination: VideoUploadDestination) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads"))
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        request.httpBody = try encoder.encode(VideoUploadReservation(destination: destination, filename: video.fileName, byteCount: video.byteCount))
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }

    func videoUploadStatus(_ id: String) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads/\(id)"))
        request.timeoutInterval = 25
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }

    func cancelVideoUpload(_ id: String) async throws {
        var request = try self.request(try url("/api/conversation/video-uploads/\(id)"))
        request.httpMethod = "DELETE"
        let (data, response) = try await self.data(for: request, navigation: false)
        try Self.validate(response, data: data)
    }

    /// Sends the video's bytes from its file, so a large video never sits in memory.
    func uploadVideo(_ file: URL, uploadID: String) async throws -> VideoUploadStatus {
        var request = try self.request(try url("/api/conversation/video-uploads/\(uploadID)/bytes"))
        request.httpMethod = "PUT"
        request.timeoutInterval = 300
        request.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        let (data, response) = try await self.upload(for: request, fromFile: file)
        try Self.validate(response, data: data)
        return try Self.decoder().decode(VideoUploadStatus.self, from: data)
    }
}

/// The server's error body. A protocol extension cannot nest types.
private struct ErrorEnvelope: Decodable {
    struct Detail: Decodable { let code: String?; let message: String? }
    let error: Detail
}
private struct PlainDetail: Decodable { let detail: String }
private struct VideoUploadReservation: Encodable {
    let destination: VideoUploadDestination
    let filename: String
    let byteCount: Int64
}

/// A server-scoped latch survives relaunch. A new build automatically gets a fresh key.
/// UserDefaults is thread-safe, so API adapters can use this outside the main actor.
enum NativeBuildGate {
    static let message = "Update Regular Staff from TestFlight"
    static let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
    private static func key(_ url: URL) -> String {
        "panels.updateRequired.\(build).\(url.scheme ?? "https")://\(url.host ?? ""):\(url.port ?? (url.scheme == "http" ? 80 : 443))"
    }
    /// The home needs a newer app. Streaming transports have no error body until after headers.
    /// 426 is reserved for the native gate on this server, including stream admission.
    static func isRefusal(_ response: URLResponse, data: Data) -> Bool {
        guard (response as? HTTPURLResponse)?.statusCode == 426 else { return false }
        return data.isEmpty || (try? JSONDecoder().decode(ErrorEnvelope.self, from: data))?.error.code == "ios_update_required"
    }
    static func requiresUpdate(_ url: URL) -> Bool { UserDefaults.standard.bool(forKey: key(url)) }
    static func requireUpdate(_ url: URL) { UserDefaults.standard.set(true, forKey: key(url)) }
}

/// What one action needs from the home. An action that an older home cannot take has its need
/// here, and its screen asks for the reason before it offers the action. Only that action is
/// off. A home that the app cannot use at all is `HomeCompatibility`'s cover.
enum HomeNeed: Equatable, Sendable {
    static let message = "Update Regular Staff on your home first"

    /// The home's level in `/api/meta`, which `HomeCompatibility.level` holds.
    case level(Int)
    /// Something that each newer home sends, for a change that raised no level.
    case sent(Bool)

    /// Why the action is off. Nil when the home takes it, and while the level is not known.
    func reason(homeLevel: Int?) -> String? {
        switch self {
        case .level(let needed): homeLevel.map { $0 < needed } == true ? Self.message : nil
        case .sent(let sent): sent ? nil : Self.message
        }
    }

    /// The home that first sent a review plan with each Ticket also takes an approval that names
    /// no Reviewer. The one before it takes such an approval only where nobody is left to choose.
    static func approval(reviewPlanSent: Bool, nobodyToChoose: Bool) -> HomeNeed { .sent(reviewPlanSent || nobodyToChoose) }
    /// The choice of a Reviewer changes the review plan.
    static func reviewerChoice(reviewPlanSent: Bool) -> HomeNeed { .sent(reviewPlanSent) }
}

/// One compatibility decision per selected home. The app and its socket share it.
@MainActor @Observable final class HomeCompatibility {
    nonisolated static let message = "Update your Regular Staff home"
    private nonisolated static let legacyLevel = 1
    // Every home supports the original level. Raise this only when the app needs a newer contract.
    private nonisolated static let minimumHomeLevel = 1

    /// What the home last reported, for `HomeNeed.level`. Nil until the first answer.
    private(set) var level: Int?
    /// The home is below the level that the whole app needs.
    var requiresUpdate: Bool { level.map { $0 < minimum } == true }
    private let minimum: Int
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

    nonisolated init(minimum: Int = HomeCompatibility.minimumHomeLevel) {
        self.minimum = minimum
    }

    func require(fresh: Bool = false, read: @escaping @Sendable () async throws -> Data) async throws {
        guard minimum > Self.legacyLevel else { return }
        try await readLevel(fresh: fresh, read: read)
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
                checkedUntil = .now + .seconds(5)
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
    /// For the actions that need a level. The app stays open below it. A failure is read once
    /// more, because the call can have joined a read that a lost connection left behind.
    func readHomeLevel(_ compatibility: HomeCompatibility, session: URLSession) async throws {
        do { try await compatibility.readLevel(fresh: true) { try await homeMetadata(session: session) } }
        catch { try await compatibility.readLevel(fresh: true) { try await homeMetadata(session: session) } }
    }
    private func homeMetadata(session: URLSession) async throws -> Data {
        var request = try self.request(self.url("/api/meta"))
        request.timeoutInterval = 10
        let (data, response) = try await session.data(for: request, delegate: DirectRequest.shared)
        guard let url = response.url,
              url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port else {
            throw URLError(.badServerResponse)
        }
        try Self.validate(response, data: data)
        return data
    }
}

/// Names for the hardware identifiers that Apple reports, such as "iPhone16,1". Apple gives an
/// app no model name, so this table goes stale with each new phone. An identifier it does not
/// know is shown as plain "iPhone" or "iPad", never as the identifier itself.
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

/// An installation identifier, independent of notification permission and credentials.
/// The app and its share extension read one id from the keychain group they share, so one
/// iPhone is one row on the Devices list. Only the app creates it: it moves the id that
/// earlier builds kept in the app's own defaults, or makes a new one when there is none.
/// The share extension uses the shared id, or its own earlier id until the app has run.
enum NativeClientIdentity {
    struct Keychain: Sendable {
        /// Nil only when there is no item. Any other failure throws.
        var read: @Sendable () throws -> Data?
        var store: @Sendable (Data) throws -> Void
        var remove: @Sendable () throws -> Void

        /// An item in memory, for tests.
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

    static let legacyKey = "panels.client.deviceID"
    static let headerField = "X-Panels-Client"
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

    /// Throws when the keychain cannot be read or written, as before the first unlock. The
    /// request then fails, and a later one tries again. A new id is made only for no item.
    static func deviceID() throws -> String {
        try lock.withLock {
            if let cached { return cached }
            let id = try resolve(keychain: keychain, defaults: .standard, inExtension: inExtension)
            cached = id
            return id
        }
    }

    /// The ID that this iPhone has now, or nil when it has none or cannot read it. It never
    /// makes one, so after an erase a late answer cannot bring an ID back.
    static func current() -> String? {
        lock.withLock { cached ?? ((try? keychain.read()) ?? nil).map { String(decoding: $0, as: UTF8.self) } }
    }

    /// The ID that a request carries.
    static func deviceID(in request: URLRequest) -> String? {
        struct Sent: Decodable { let device_id: String }
        guard let header = request.value(forHTTPHeaderField: headerField) else { return nil }
        return (try? JSONDecoder().decode(Sent.self, from: Data(header.utf8)))?.device_id
    }

    static func resolve(keychain: Keychain, defaults: UserDefaults, inExtension: Bool) throws -> String {
        let earlier = defaults.string(forKey: legacyKey)
        if let shared = try keychain.read() {
            // The app's id now lives in the keychain. The extension's own earlier id is no longer used.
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

    /// A home that removed this iPhone before accepts it again under a new id.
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

    /// After Remove: the next request comes from a new installation. Throws while the id stays.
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

    /// What the Devices list calls this phone, from its hardware identifier.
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
    }

    static func header() throws -> String { try header(id: deviceID()) }

    static func header(id: String) throws -> String {
        let identity = Identity(device_id: id, name: name, version: NativeBuildGate.build, build: Int(NativeBuildGate.build))
        return String(decoding: try JSONEncoder().encode(identity), as: UTF8.self)
    }
}
