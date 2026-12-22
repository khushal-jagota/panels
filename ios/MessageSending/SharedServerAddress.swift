import Foundation
import Security

/// The home address that the app saved, kept where the share sheet can read it.
/// Both targets list the same keychain access group, named in their Info.plist.
enum SharedServerAddress {
    private static let service = "Panels home address"
    private static let account = "baseURL"

    private static var accessGroup: String? {
        Bundle.main.object(forInfoDictionaryKey: "PanelsKeychainGroup") as? String
    }
    private static func query(_ key: String) -> [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecAttrAccount: key]
        if let accessGroup { query[kSecAttrAccessGroup] = accessGroup }
        return query
    }

#if targetEnvironment(simulator)
    /// Simulator builds are unsigned, so the keychain refuses them (errSecMissingEntitlement).
    /// There they keep the item in the app's own defaults. A signed iPhone never uses this.
    private static func simulatorKey(_ key: String) -> String { "simulator-keychain.\(key)" }
#endif

    static func read() -> URL? {
        guard let data = data(for: account), let text = String(data: data, encoding: .utf8) else { return nil }
        return URL(string: text)
    }

    static func data(for key: String) -> Data? {
        var request = query(key)
        request[kSecReturnData] = true
        var result: CFTypeRef?
        guard SecItemCopyMatching(request as CFDictionary, &result) == errSecSuccess,
              let data = result as? Data else { return nil }
        return data
    }

    /// Writes only a changed address.
    static func publish(_ url: URL) {
        guard read() != url else { return }
        write(Data(url.absoluteString.utf8), for: account)
    }

    /// After Remove: the share sheet no longer knows the home.
    static func forget() throws { try remove(account) }

    /// Throws unless the item is gone, so an erase never reports success while it stays.
    static func remove(_ key: String) throws {
        let status = SecItemDelete(query(key) as CFDictionary)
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
        var request = query(key)
        request[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
#if targetEnvironment(simulator)
        if status == errSecMissingEntitlement { return UserDefaults.standard.data(forKey: simulatorKey(key)) }
#endif
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw KeychainError(status: status) }
        return data
    }

    /// Adds or replaces the item, and throws when the keychain refuses.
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
