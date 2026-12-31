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
    /// See `SettingsServerAddress.connection`.
    let connection: UUID
    var revision = 0
    /// False from a change until the service takes it.
    var saved = false
    /// The time of the last answer `saved`.
    var renewedAt: Date?
    /// The alert token that the service last took. A new one needs the proof.
    var takenToken: String?
    var alert: PushAddress?
    var cardStart: PushAddress?
    var cardUpdate: PushAddress?
}

/// It stays after Remove, so it holds nothing that names a home.
struct PushPassDelete: Codable, Equatable, Sendable {
    let id: String
    let phoneKey: String
}

/// It is saved, so a restart also keeps it.
struct PushWait: Codable, Equatable, Sendable {
    let since: Date
    let seconds: Double

    /// A clock that went back ends the wait.
    func left(at now: Date) -> Double { since > now ? 0 : max(0, seconds - now.timeIntervalSince(since)) }
}

/// The push service sends this secret to an Apple token, so only the iPhone with that token has it.
/// It names no home, so it can survive Remove. A home never gets it.
struct PushProof: Codable, Equatable, Sendable {
    let token: String
    var value: String?
    var asked = Date.now
    /// Seconds from one question to the next.
    var wait: Double = PushProof.usualWait
    static let usualWait: Double = 600

    func left(at now: Date) -> Double { PushWait(since: asked, seconds: wait).left(at: now) }

    /// A home can lock any field into an alert, so only an alert that is not locked can bring a proof.
    static func value(in userInfo: [AnyHashable: Any]) -> String? {
        guard userInfo["pass"] == nil, userInfo["sealed"] == nil, let value = userInfo["proof"] as? String,
              value.wholeMatch(of: #/[0-9a-f]{64}/#) != nil else { return nil }
        return value
    }
}

/// One Keychain item holds both lists, so a pass can never leave the first one without a place
/// in the second.
struct PushPasses: Codable, Equatable, Sendable {
    var passes: [PushPass] = []
    var deletes: [PushPassDelete] = []
    var proof: PushProof?
    /// The service takes no pass before this wait ends.
    var passWait: PushWait?
}

struct PushPassStorage: Sendable {
    /// The app and the notification extension name their shared keychain group here in Info.plist.
    static let groupKey = "RegularStaffKeychainGroup"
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
        var query: [CFString: Any] = [kSecClass: kSecClassGenericPassword, kSecAttrService: "Regular Staff push passes", kSecAttrAccount: "passes"]
        if let group = Bundle.main.object(forInfoDictionaryKey: PushPassStorage.groupKey) as? String { query[kSecAttrAccessGroup] = group }
        return query
    }

    /// An unsigned Simulator build has no Keychain, and it registers with no service.
    private static func unsigned(_ status: OSStatus) -> Bool {
#if targetEnvironment(simulator)
        return status == errSecMissingEntitlement
#else
        return false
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
