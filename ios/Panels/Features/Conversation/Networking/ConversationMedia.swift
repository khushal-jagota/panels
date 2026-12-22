import Foundation
import UniformTypeIdentifiers

/// A validated original, retained while its viewer needs the file.
/// A downloaded file disappears when neither presentation needs it. A saved folder copy stays.
final class ConversationMediaFile: Sendable {
    let url: URL
    let owned: Bool
    init(url: URL, owned: Bool = true) { self.url = url; self.owned = owned }
    deinit { if owned { try? FileManager.default.removeItem(at: url) } }
}

extension APIClient {
    func conversationFileURL(_ conversationID: String, storedFileID: String) throws -> URL {
        guard var components = URLComponents(url: try url("/"), resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        let segment = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-._~"))
        guard let conversation = conversationID.addingPercentEncoding(withAllowedCharacters: segment),
              let file = storedFileID.addingPercentEncoding(withAllowedCharacters: segment) else { throw URLError(.badURL) }
        components.percentEncodedPath = "/api/conversation/conversations/\(conversation)/files/\(file)"
        guard let result = components.url else { throw URLError(.badURL) }
        return result
    }

    func downloadConversationFile(_ conversationID: String, storedFileID: String, fileName: String?, arriving: @escaping DownloadArrival.Report = {}) async throws -> ConversationMediaFile {
        try await downloadChatOriginal(conversationFileURL(conversationID, storedFileID: storedFileID), fileName: fileName, arriving: arriving)
    }

    /// The original URL keeps its normal authorization. The preview has its own representation.
    func chatMediaPreview(_ original: URL) async throws -> Data? {
        guard var url = URLComponents(url: original, resolvingAgainstBaseURL: false) else { throw URLError(.badURL) }
        let path = url.percentEncodedPath
        if path.hasPrefix("/files/") {
            url.percentEncodedPath = "/files/chat-previews/" + String(path.dropFirst("/files/".count))
        } else {
            url.percentEncodedPath = path + "/chat-preview"
        }
        guard let preview = url.url else { throw URLError(.badURL) }
        var request = try self.request(preview)
        request.cachePolicy = .useProtocolCachePolicy
        request.timeoutInterval = 30
        var delay = 500
        while true {
            try Task.checkCancellation()
            let (data, response) = try await self.data(for: request)
            let http = response as? HTTPURLResponse
            let representation = http?.value(forHTTPHeaderField: "X-Panels-Chat-Preview")
            if http?.statusCode == 404, representation == "missing" {
                try await Task.sleep(for: .milliseconds(delay))
                delay = min(delay * 2, 8000)
                continue
            }
            if http?.statusCode == 426 { try Self.validate(response, data: data) }
            return http?.statusCode == 200 && representation == "ready" ? data : nil
        }
    }

    func downloadChatOriginal(_ original: URL, fileName: String?, arriving: @escaping DownloadArrival.Report = {}) async throws -> ConversationMediaFile {
        var request = try self.request(original)
        request.timeoutInterval = FileWait.readLimit
        let (download, response) = try await self.download(for: request, arriving: arriving)
        do {
            // Error bodies contain server validation notes, never a media payload.
            let errorData = (response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } == true ? Data() : (try Data(contentsOf: download))
            try Self.validate(response, data: errorData)
            try Task.checkCancellation()
            let ext = fileName.map { ($0 as NSString).pathExtension }.flatMap { $0.isEmpty ? nil : $0 }
                ?? response.mimeType.flatMap { UTType(mimeType: $0)?.preferredFilenameExtension } ?? "data"
            let destination = FileManager.default.temporaryDirectory.appendingPathComponent("panels-conversation-\(UUID().uuidString)").appendingPathExtension(ext)
            try FileManager.default.moveItem(at: download, to: destination)
            return ConversationMediaFile(url: destination)
        } catch {
            try? FileManager.default.removeItem(at: download)
            throw error
        }
    }
}
