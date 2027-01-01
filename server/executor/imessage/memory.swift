import Foundation

private let identity: Void = HelperIdentity.use(
    appName: Bundle.main.bundleIdentifier ?? "com.regularstaff.messages-helper",
    bundleId: Bundle.main.bundleIdentifier ?? "com.regularstaff.messages-helper",
    executable: "MessagesHelper")

/// Answers one read of the memory with the code of GBrain Helper. This file is compiled together with GBrain's HelperCore.
/// The router gets no way to send, to change a contact or to open an attachment, and only a GET reaches it.
@_cdecl("answerMemory")
public func answerMemory(_ path: NSString) -> NSDictionary {
    _ = identity
    let secret = UUID().uuidString
    try? FileManager.default.createDirectory(atPath: Config.defaultDirectory, withIntermediateDirectories: true,
                                             attributes: [.posixPermissions: 0o700])
    let index = Config.defaultDirectory + "/" + ContactsSource.indexFile
    let router = Router(settings: RouterSettings(
        listener: .loopback,
        grants: [TokenGrant(name: "memory", verifier: Token.verifier(fromHex: Token.hexDigest(secret))!,
                            scopes: ["read:imessage", "read:contacts"])],
        sources: [IMessageSource(dbPath: Config.defaultDBPath), ContactsSource(store: SystemContactsStore(), indexPath: index)],
        enabled: ["imessage", "contacts"], version: "1"))
    let text = "GET \(path) HTTP/1.1\r\nhost: 127.0.0.1:1\r\nauthorization: Bearer \(secret)\r\n\r\n"
    guard case .request(let request, _) = HTTPParser.parse(Array(text.utf8), maxBytes: 64 * 1024) else {
        return ["status": 400, "body": Data()]
    }
    let response = router.handle(request, peer: 0x7f00_0001, port: 1, requestId: UUID().uuidString).response
    return ["status": response.status, "body": Data(response.body)]
}
