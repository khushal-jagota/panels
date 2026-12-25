import Foundation
import Security

struct PushAddress: Codable, Equatable, Sendable {
    let address: String
    let token: String
}

/// The rights that this iPhone gave to one home at the push service.
struct PushPass: Codable, Equatable, Sendable {
    let id: String
    let phoneKey: String
    let messageKey: String
    /// The ID that the home states in its answers. An address can later belong to another home.
    let homeID: String
    var revision = 0
    /// False from a change until the service takes it.
    var saved = false
    var alert: PushAddress?
    var cardStart: PushAddress?
    var cardUpdate: PushAddress?
}

/// It stays after Remove, so it holds nothing that names a home.
struct PushPassDelete: Codable, Equatable, Sendable {
    let id: String
    let phoneKey: String
}

/// One Keychain item holds both lists, so a pass can never leave the first one without a place
/// in the second.
struct PushPasses: Codable, Equatable, Sendable {
    var passes: [PushPass] = []
    var deletes: [PushPassDelete] = []
}

struct PushPassStorage: Sendable {
    /// It throws when the Keychain cannot be read, as before the first unlock.
    var read: @Sendable () throws -> PushPasses
    var write: @Sendable (PushPasses) throws -> Void

    static func memory() -> PushPassStorage {
        final class Box: @unchecked Sendable {
            let lock = NSLock()
            var value = PushPasses()
        }
        let box = Box()
        return PushPassStorage(read: { box.lock.withLock { box.value } }, write: { value in box.lock.withLock { box.value = value } })
    }

#if os(iOS)
    static let shared = PushPassStorage(read: { try PushPassKeychain.read() }, write: { try PushPassKeychain.write($0) })
#else
    // Host tests run on a Mac. They never touch the Mac's own Keychain.
    static let shared = memory()
#endif
}

#if os(iOS)
/// The app writes. The notification extension only reads.
private enum PushPassKeychain {
    struct Failure: LocalizedError {
        let status: OSStatus
        var errorDescription: String? { "This iPhone could not use its keychain (\(status)). Unlock it and try again." }
    }

    private static var query: [CFString: Any] {
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "Panels push passes", kSecAttrAccount: "passes"]
        if let group = Bundle.main.object(forInfoDictionaryKey: "PanelsKeychainGroup") as? String { query[kSecAttrAccessGroup] = group }
        return query
    }

    /// An unsigned Simulator build has no Keychain, and it registers with no service.
    private static func unsigned(_ status: OSStatus) -> Bool {
#if targetEnvironment(simulator)
        status == errSecMissingEntitlement
#else
        false
#endif
    }

    static func read() throws -> PushPasses {
        var request = query
        request[kSecReturnData] = true
        var result: CFTypeRef?
        let status = SecItemCopyMatching(request as CFDictionary, &result)
        if status == errSecItemNotFound || unsigned(status) { return PushPasses() }
        guard status == errSecSuccess, let data = result as? Data else { throw Failure(status: status) }
        return try JSONDecoder().decode(PushPasses.self, from: data)
    }

    static func write(_ value: PushPasses) throws {
        let data = try JSONEncoder().encode(value)
        var status = SecItemUpdate(query as CFDictionary, [kSecValueData: data] as CFDictionary)
        if status == errSecItemNotFound {
            var item = query
            item[kSecValueData] = data
            item[kSecAttrAccessible] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
            status = SecItemAdd(item as CFDictionary, nil)
        }
        guard status == errSecSuccess || unsigned(status) else { throw Failure(status: status) }
    }
}
#endif
