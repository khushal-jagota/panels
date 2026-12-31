import Foundation
import Security

/// Both targets list the same keychain access groups, named in their Info.plist.
enum SharedServerAddress {
    private static let service = "Regular Staff home address"
    private static let account = "baseURL"

    private static var accessGroup: String? {
        Bundle.main.object(forInfoDictionaryKey: "RegularStaffKeychainGroup") as? String
    }
    private static func query(_ key: String) -> [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: key]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

    /// An earlier build saved the same item under another service, in the group of the app ID.
    private static func earlierQuery(_ key: String) -> [CFString: Any] {
        let account = key.hasPrefix(EarlierNames.settingsPrefix)
            ? EarlierNames.earlierSettingsPrefix + key.dropFirst(EarlierNames.settingsPrefix.count) : key
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "Panels home address", kSecAttrAccount: account]
        if let group = Bundle.main.object(forInfoDictionaryKey: "RegularStaffEarlierKeychainGroup") as? String { query[kSecAttrAccessGroup] = group }
        return query
    }

    /// The share sheet can start before the app, so each read looks here when there is no new item.
    /// It only adds: the app can save a newer value at the same moment, and that one stays.
    private static func takeEarlier(_ key: String) -> OSStatus {
        var request = earlierQuery(key)
        request[kSecReturnData] = true
        var result: CFTypeRef?
        let found = SecItemCopyMatching(request as CFDictionary, &result)
        guard found == errSecSuccess, let data = result as? Data else { return found }
        var item = query(key)
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        let added = SecItemAdd(item as CFDictionary, nil)
        guard added == errSecSuccess || added == errSecDuplicateItem else { return added }
        SecItemDelete(earlierQuery(key) as CFDictionary)
        return errSecSuccess
    }

    /// Reads the new item, and first takes over the item of an earlier build if there is no new one.
    private static func copy(_ key: String, _ result: inout CFTypeRef?) -> OSStatus {
        var request = query(key)
        request[kSecReturnData] = true
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        guard status == errSecItemNotFound else { return status }
        let taken = takeEarlier(key)
        return taken == errSecSuccess ? SecItemCopyMatching(request as CFDictionary, &result) : taken
    }

    /// For the items that nothing reads at the start of the app. The new item stays if there are two.
    static func takeAllEarlier() {
        var request = earlierQuery("")
        request[kSecAttrAccount] = nil
        request[kSecMatchLimit] = kSecMatchLimitAll
        request[kSecReturnAttributes] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess, let items = result as? [[CFString: Any]] else { return }
        for case let name as String in items.map({ $0[kSecAttrAccount] }) {
            _ = takeEarlier(name.hasPrefix(EarlierNames.earlierSettingsPrefix)
                ? EarlierNames.settingsPrefix + name.dropFirst(EarlierNames.earlierSettingsPrefix.count) : name)
        }
    }

#if targetEnvironment(simulator)
    /// Simulator builds are unsigned, so the keychain refuses them (errSecMissingEntitlement). A
    /// signed iPhone never uses this.
    private static func simulatorKey(_ key: String) -> String { "simulator-keychain.\(key)" }
#endif

    static func read() -> URL? { selection()?.address }

    static func selection() -> SavedHome? {
        guard let data = try? read(account) else { return nil }
        if let saved = try? JSONDecoder().decode(SavedHome.self, from: data) { return saved }
        guard let text = String(data: data, encoding: .utf8), let url = URL(string: text), url.host != nil else { return nil }
        return SavedHome(address: url, revision: nil)
    }

    static func data(for key: String) -> Data? {
        var result: CFTypeRef?
        guard copy(key, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return data
    }

    static func publish(_ home: SavedHome) throws {
        guard selection() != home else { return }
        try store(JSONEncoder().encode(home), for: account)
    }

    static func forget() throws { try remove(account) }

    /// Throws unless the item is gone, so an erase never reports success while it stays.
    static func remove(_ key: String) throws {
        var status = SecItemDelete(query(key) as CFDictionary)
        if status == errSecSuccess || status == errSecItemNotFound { status = SecItemDelete(earlierQuery(key) as CFDictionary) }
#if targetEnvironment(simulator)
        UserDefaults.standard.removeObject(forKey: simulatorKey(key))
        if status == errSecMissingEntitlement { return }
#endif
        guard status == errSecSuccess || status == errSecItemNotFound else { throw KeychainError(status: status) }
    }

    struct KeychainError: LocalizedError {
        let status: OSStatus
        var errorDescription: String? { "This iPhone could not read its keychain (\(status)). Unlock it and try again." }
    }

    /// Nil only when there is no such item. Any other failure, such as a read before the
    /// first unlock, throws, so that a caller never mistakes it for a missing item.
    static func read(_ key: String) throws -> Data? {
        var result: CFTypeRef?
        let status = copy(key, &result)
#if targetEnvironment(simulator)
        if status == errSecMissingEntitlement { return UserDefaults.standard.data(forKey: simulatorKey(key)) }
#endif
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw KeychainError(status: status) }
        return data
    }

    static func store(_ data: Data, for key: String) throws {
        let status = add(data, query(key))
#if targetEnvironment(simulator)
        if status == errSecMissingEntitlement { UserDefaults.standard.set(data, forKey: simulatorKey(key)); return }
#endif
        guard status == errSecSuccess else { throw KeychainError(status: status) }
    }

    private static func add(_ data: Data, _ base: [CFString: Any]) -> OSStatus {
        let updated = SecItemUpdate(base as CFDictionary, [kSecValueData: data] as CFDictionary)
        guard updated == errSecItemNotFound else { return updated }
        var item = base
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        return SecItemAdd(item as CFDictionary, nil)
    }

    static func write(_ data: Data, for key: String) {
        guard SecItemUpdate(query(key) as CFDictionary, [kSecValueData: data] as CFDictionary) == errSecItemNotFound else { return }
        var item = query(key)
        item[kSecValueData] = data
        item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlock
        SecItemAdd(item as CFDictionary, nil)
    }
}

/// A location check never carries the device header, cookies or stored credentials.
final class DirectRequest: NSObject, URLSessionTaskDelegate {
    static let shared = DirectRequest()
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

struct HomeLocation: Equatable, Codable, Sendable {
    let address: URL
    let id: String
    let number: Int
    var requiredBuild: String?
    var needsUpdate: Bool { requiredBuild == NativeBuildGate.build }

    struct Answer: Decodable, Sendable {
        let server_id: String
        let move_number: Int
        let state: String
        let server_url: String?

        static func header(_ response: URLResponse) -> Self? {
            guard let encoded = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "x-panels-server-location") else { return nil }
            var text = encoded.replacingOccurrences(of: "-", with: "+").replacingOccurrences(of: "_", with: "/")
            while !text.count.isMultiple(of: 4) { text += "=" }
            guard let data = Data(base64Encoded: text) else { return nil }
            return try? JSONDecoder().decode(Self.self, from: data)
        }

        var move: Reply? {
            guard state == "moved", !server_id.isEmpty, (0..<9_007_199_254_740_991).contains(move_number),
                  let server_url, let next = HomeLocation.destination(server_url) else { return nil }
            return .moved(self, next)
        }

        func active(at address: URL, update: Bool = false) -> HomeLocation? {
            guard address.scheme == "https", state == "active", !server_id.isEmpty, (0...9_007_199_254_740_991).contains(move_number) else { return nil }
            return HomeLocation(address: address, id: server_id, number: move_number, requiredBuild: update ? NativeBuildGate.build : nil)
        }
    }

    /// Match the Mac's canonical HTTPS origin. In particular, no trailing slash or default port.
    static func destination(_ text: String) -> URL? {
        guard let parts = URLComponents(string: text), let url = parts.url,
              let host = url.host, !host.isEmpty, host == host.lowercased(),
              parts.port != 443, parts.port.map({ (0...65535).contains($0) }) ?? true,
              text == "https://" + host + (parts.port.map { ":\($0)" } ?? "") else { return nil }
        return url
    }

    static let anonymous: URLSession = {
        let config = URLSessionConfiguration.ephemeral
        config.httpCookieStorage = nil
        config.urlCredentialStorage = nil
        config.urlCache = nil
        return URLSession(configuration: config)
    }()

    /// Production always uses the credential-free session.
    static func probeSession(_ session: URLSession) -> URLSession {
        session === URLSession.shared ? anonymous : session
    }

    enum Reply: Sendable {
        case active(HomeLocation)
        case moved(Answer, URL)
    }

    static func ask(_ home: URL, session: URLSession = anonymous) async throws -> Reply {
        guard home.scheme == "https", home.user == nil, home.password == nil else { throw URLError(.badURL) }
        let request = URLRequest(url: home.appending(path: "api/server-link"), cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: RequestLimits.homeCheck)
        let body: Data, response: URLResponse
        do { (body, response) = try await session.data(for: request, delegate: DirectRequest.shared) }
        catch {
            try Task.checkCancellation()
            // No work has left the phone, even if this lookup timed out during an upload.
            throw URLError(.cannotConnectToHost)
        }
        guard response.url == request.url, let http = response as? HTTPURLResponse else { throw URLError(.cannotConnectToHost) }
        if http.statusCode == 426, let value = Answer.header(http)?.active(at: home, update: true) { return .active(value) }
        if let answer = try? JSONDecoder().decode(Answer.self, from: body) {
            if http.statusCode == 200, let value = answer.active(at: home) { return .active(value) }
            if http.statusCode == 503, let move = answer.move { return move }
        }
        if [502, 503, 504].contains(http.statusCode) {
            throw APIError(status: http.statusCode, message: "Server returned HTTP \(http.statusCode).", homeDidNotAnswer: true, beforeSend: true)
        }
        throw URLError(.cannotConnectToHost)
    }

    /// The first moved answer still has the old number. Each later address must advance it.
    func resolve(session: URLSession = anonymous, first: Reply? = nil) async throws -> HomeLocation {
        var address = self.address
        var minimum = number
        for hop in 0...5 {
            try Task.checkCancellation()
            let reply: Reply
            if hop == 0, let first { reply = first }
            else { reply = try await Self.ask(address, session: session) }
            switch reply {
            case .active(let location):
                guard location.id == id, location.number >= minimum else { throw URLError(.badServerResponse) }
                return location
            case .moved(let answer, let next):
                guard hop < 5, answer.server_id == id, answer.move_number >= minimum,
                      answer.move_number < 9_007_199_254_740_991 else { throw URLError(.badServerResponse) }
                address = next
                minimum = answer.move_number + 1
            }
        }
        throw URLError(.badServerResponse)
    }
}

/// The old app saved only an address. It remains usable offline until that home identifies itself.
struct SavedHome: Codable, Equatable, Sendable {
    let address: URL
    var location: HomeLocation?
    var revision: UUID? = UUID()

    func accepts(_ proof: HomeLocation) -> Bool {
        guard let location else { return false }
        return proof.id == location.id && proof.number >= location.number
    }
}
