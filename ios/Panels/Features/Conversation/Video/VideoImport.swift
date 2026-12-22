import Foundation

extension SavedFile {
    var fileURL: URL { fileURL(in: LocalStore.directory) }
    var isOnPhone: Bool { FileManager.default.fileExists(atPath: fileURL.path) }
}

extension ConversationSend.Piece {
    /// The bytes of a photo, from its file or from work that an older build saved.
    var photoData: Data? {
        guard piece == "image" else { return nil }
        if let savedFile { return try? Data(contentsOf: savedFile.fileURL, options: .mappedIfSafe) }
        return data.flatMap { Data(base64Encoded: $0) }
    }
    var byteCount: Int64 { savedFile?.byteCount ?? Int64((data?.utf8.count ?? 0) / 4 * 3) }
}

extension VideoAttachments {
    /// Complete the copy while the picker still owns its source URL.
    static func importFile(_ url: URL, fileName: String,
                           progress: @escaping @Sendable (Double) -> Void) async throws -> SavedFile {
        try await prepareFile(url, fileName: fileName, directory: FileAttachments.folder(in: LocalStore.directory),
                              progress: progress, export: exportVideo)
    }
}
