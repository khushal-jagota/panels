import Foundation

/// A share that did not go. The share sheet saves it, and the app brings it into its chat.
struct FailedShare: Codable, Sendable {
    enum Result: String, Codable, Sendable {
        case neverLeft, mayHaveArrived, retry
        /// The home answered, and could not say that it arrived.
        case uncertain
        case refused
    }
    let home: URL
    let owner: ConversationOwner
    /// Its files are in the share's own folder.
    let message: ConversationSend
    let result: Result
    let note: String
    var uploads: [String: String] = [:]
    /// The exact content that the home possibly holds.
    var sentContent: [ConversationSend.Piece]?
}

/// The folder that the app and the share sheet share. Each share has a folder with its ID.
enum FailedShares {
    /// Nil when this build cannot open the folder. The sheet then keeps nothing.
    static var directory: URL? { folder(inGroup: "RegularStaffShareGroup") }
    /// A share that an earlier build kept waits here until the app opens.
    static var earlierDirectory: URL? { folder(inGroup: "RegularStaffEarlierShareGroup") }

    private static func folder(inGroup key: String) -> URL? {
#if os(iOS)
        guard let group = Bundle.main.object(forInfoDictionaryKey: key) as? String else { return nil }
        return FileManager.default.containerURL(forSecurityApplicationGroupIdentifier: group)?.appendingPathComponent("FailedShares", isDirectory: true)
#else
        return nil
#endif
    }
    private static let record = "share.json"

    /// The share is complete before it gets its place, so the app never reads half of one.
    static func save(_ share: FailedShare, files: URL, in directory: URL) throws {
        let manager = FileManager.default
        let staged = manager.temporaryDirectory.appendingPathComponent("share-\(UUID().uuidString)", isDirectory: true)
        defer { try? manager.removeItem(at: staged) }
        var attributes: [FileAttributeKey: Any]? = nil
#if os(iOS)
        // As the app's other saved messages: closed until the first unlock after a restart.
        attributes = [.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication]
#endif
        try manager.createDirectory(at: directory, withIntermediateDirectories: true, attributes: attributes)
        try manager.createDirectory(at: FileAttachments.folder(in: staged), withIntermediateDirectories: true, attributes: attributes)
        for file in share.message.content.compactMap(\.savedFile) {
            let copy = file.fileURL(in: staged)
            try manager.copyItem(at: file.fileURL(in: files), to: copy)
            if let attributes { try manager.setAttributes(attributes, ofItemAtPath: copy.path) }
        }
        let json = staged.appendingPathComponent(record)
        try JSONEncoder().encode(share).write(to: json)
        if let attributes { try manager.setAttributes(attributes, ofItemAtPath: json.path) }
        try remove(share.message.senderMessageId, in: directory)
        try manager.moveItem(at: staged, to: directory.appendingPathComponent(share.message.senderMessageId, isDirectory: true))
    }

    static func read(in directory: URL) -> [(share: FailedShare, folder: URL)] {
        let folders = (try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: nil)) ?? []
        return folders.compactMap { folder in
            (try? Data(contentsOf: folder.appendingPathComponent(record)))
                .flatMap { try? JSONDecoder().decode(FailedShare.self, from: $0) }.map { ($0, folder) }
        }.sorted { $0.0.message.sentAtUnixMilliseconds < $1.0.message.sentAtUnixMilliseconds }
    }

    static func remove(_ id: String, in directory: URL) throws {
        do { try FileManager.default.removeItem(at: directory.appendingPathComponent(id, isDirectory: true)) }
        catch CocoaError.fileNoSuchFile {}
    }

    static func eraseAll(in directory: URL) throws {
        do { try FileManager.default.removeItem(at: directory) } catch CocoaError.fileNoSuchFile {}
    }
}
