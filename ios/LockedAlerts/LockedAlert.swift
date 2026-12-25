import CryptoKit
import Foundation
import UserNotifications

/// Opens an alert that a home locked for this iPhone. The push service adds `pass` and `sealed`.
enum LockedAlert {
    /// The fields that a direct push has, or nil when the alert is not locked or does not open.
    static func open(_ userInfo: [AnyHashable: Any], messageKey: (_ passID: String) -> String?) -> [String: Any]? {
        guard let passID = userInfo["pass"] as? String, let text = userInfo["sealed"] as? String,
              let sealed = Data(base64Encoded: text), sealed.first == 1,
              let key = messageKey(passID).flatMap(bytes), key.count == 32,
              let box = try? AES.GCM.SealedBox(combined: Data(sealed.dropFirst())) else { return nil }
        let lock = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: key), salt: Data(),
                                          info: Data("rs-alert-lock-1".utf8), outputByteCount: 32)
        guard let opened = try? AES.GCM.open(box, using: lock, authenticating: Data("rs-alert-1".utf8)) else { return nil }
        guard var fields = try? JSONSerialization.jsonObject(with: opened) as? [String: Any] else { return nil }
        fields["proof"] = nil
        return fields
    }

    static func open(_ userInfo: [AnyHashable: Any], storage: PushPassStorage = .shared) -> [String: Any]? {
        open(userInfo) { id in (try? storage.read())?.passes.first { $0.id == id }?.messageKey }
    }

    /// The alert with its real words, or the same alert when it does not open.
    static func shown(_ content: UNNotificationContent, storage: PushPassStorage = .shared) -> UNNotificationContent {
        guard let fields = open(content.userInfo, storage: storage),
              let aps = fields["aps"] as? [String: Any], let alert = aps["alert"] as? [String: Any],
              let title = alert["title"] as? String, let body = alert["body"] as? String,
              let shown = content.mutableCopy() as? UNMutableNotificationContent else { return content }
        shown.title = title
        shown.body = body
        shown.threadIdentifier = aps["thread-id"] as? String ?? ""
        shown.categoryIdentifier = aps["category"] as? String ?? ""
        shown.userInfo = fields
        return shown
    }

    private static func bytes(_ hex: String) -> Data? {
        guard hex.count.isMultiple(of: 2) else { return nil }
        var bytes = Data()
        var index = hex.startIndex
        while index < hex.endIndex {
            let next = hex.index(index, offsetBy: 2)
            guard let byte = UInt8(hex[index..<next], radix: 16) else { return nil }
            bytes.append(byte)
            index = next
        }
        return bytes
    }
}
