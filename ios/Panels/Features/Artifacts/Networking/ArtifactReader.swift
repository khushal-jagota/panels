import Foundation
import UniformTypeIdentifiers

/// Owns a temporary file for the lifetime of its preview and share sheet.
final class ArtifactDocument: Sendable {
    let localURL: URL
    let remoteURL: URL
    let text: String?
    let previewOnly: Bool
    /// The server's version of these bytes, when it sent one.
    let etag: String?
    init(localURL: URL, remoteURL: URL, text: String?, etag: String? = nil, previewOnly: Bool = false) {
        self.localURL = localURL; self.remoteURL = remoteURL; self.text = text; self.etag = etag; self.previewOnly = previewOnly
    }
    deinit { try? FileManager.default.removeItem(at: localURL.deletingLastPathComponent()) }

    func hasSameBytes(as other: ArtifactDocument) -> Bool {
        guard previewOnly == other.previewOnly else { return false }
        if let etag, etag == other.etag { return true }
        return FileManager.default.contentsEqual(atPath: localURL.path, andPath: other.localURL.path)
    }
}

extension APIClient {
    func artifactURL(_ target: ArtifactTarget) throws -> URL {
        guard target.owner == .chief || (ArtifactTarget.isSafePath(target.owner.id) && !target.owner.id.contains("/")),
              ArtifactTarget.isSafePath(target.path) else {
            throw APIError(status: 0, message: "This artifact has an invalid file path.")
        }
        return try url(target.owner.fileRoot + target.path)
    }

    /// Reads the file, and keeps a copy of a kind the phone saves.
    func artifactDocument(_ target: ArtifactTarget) async throws -> ArtifactDocument {
        try await artifactDocument(target, unlessUnchanged: nil, fullDownload: true)!
    }

    /// Reads the file again for a document already on screen. Nil means the server's file
    /// is the one shown, so nothing needs to draw again.
    func refreshedArtifactDocument(_ target: ArtifactTarget, shown: ArtifactDocument?, arriving: @escaping DownloadArrival.Report = {}) async throws -> ArtifactDocument? {
        guard let fresh = try await artifactDocument(target, unlessUnchanged: shown?.etag, arriving: arriving) else { return nil }
        if let shown, shown.hasSameBytes(as: fresh) { return nil }
        return fresh
    }

    /// The copy of an artifact this phone opened before, as its own temporary document.
    func savedArtifactDocument(_ target: ArtifactTarget) async -> ArtifactDocument? {
        guard ArtifactCopies.keeps(target.path), let remoteURL = try? artifactURL(target) else { return nil }
        let server = LocalStore.server(baseURL)
        guard let entry = await ArtifactCopies.shared.open(server: server, id: target.id),
              let saved = await ArtifactCopies.shared.location(server: server, id: target.id, path: entry.main) else { return nil }
        let folder = Self.temporaryFolder()
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
            let localURL = folder.appendingPathComponent(remoteURL.lastPathComponent)
            try FileManager.default.copyItem(at: saved, to: localURL)
            return try Self.document(localURL, remoteURL: remoteURL, kind: target.kind, etag: entry.files[entry.main]?.etag, previewOnly: entry.files[entry.main]?.previewOnly == true)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            return nil
        }
    }

    private func artifactDocument(_ target: ArtifactTarget, unlessUnchanged etag: String?, fullDownload: Bool = false, arriving: @escaping DownloadArrival.Report = {}) async throws -> ArtifactDocument? {
        let remoteURL = try artifactURL(target)
        var request = try self.request(remoteURL)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = FileWait.readLimit
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        let download: URL, response: URLResponse, previewOnly: Bool
        if target.kind == .text && !fullDownload {
            (download, response, previewOnly) = try await textPreview(request, name: target.path, arriving: arriving)
        } else {
            (download, response) = try await self.download(for: request, arriving: arriving)
            previewOnly = false
        }
        defer { try? FileManager.default.removeItem(at: download) }
        if etag != nil, (response as? HTTPURLResponse)?.statusCode == 304 { return nil }
        // The server no longer has this artifact: its copy leaves, and the caller shows why.
        if (response as? HTTPURLResponse)?.statusCode == 404 {
            await ArtifactCopies.shared.remove(server: LocalStore.server(baseURL), id: target.id)
        }
        try Self.validate(response)
        try Task.checkCancellation()
        let folder = Self.temporaryFolder()
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let localURL = folder.appendingPathComponent(remoteURL.lastPathComponent)
        do {
            try FileManager.default.moveItem(at: download, to: localURL)
            let version = (response as? HTTPURLResponse)?.value(forHTTPHeaderField: "ETag")
            if ArtifactCopies.keeps(target.path) {
                await ArtifactCopies.shared.save(server: LocalStore.server(baseURL), id: target.id, main: remoteURL.path,
                                                 path: remoteURL.path, file: localURL, etag: version, previewOnly: previewOnly)
            }
            return try Self.document(localURL, remoteURL: remoteURL, kind: target.kind, etag: version, previewOnly: previewOnly)
        } catch {
            try? FileManager.default.removeItem(at: folder)
            throw error
        }
    }

    /// Saves an HTML page that just loaded from the server, off the main thread: the page,
    /// then the files in `files` that it loaded from its own owner. A page the server no
    /// longer has loses its copy. Returns whether anything changed, or nil when a read failed.
    func refreshPageCopy(_ target: ArtifactTarget, files: [URL]) async -> Bool? {
        guard let page = try? artifactURL(target) else { return nil }
        let server = LocalStore.server(baseURL)
        let copies = ArtifactCopies.shared
        let saved = await copies.open(server: server, id: target.id)
        guard let pageChanged = await refreshCopyFile(target, main: page.path, path: page.path, url: page, etag: saved?.files[page.path]?.etag),
              let entry = await copies.open(server: server, id: target.id) else { return nil }
        let prefix = target.owner.fileRoot
        let paths = Set(files.compactMap { url -> String? in
            guard url.scheme == baseURL.scheme, url.host == baseURL.host, url.port == baseURL.port,
                  url.path.hasPrefix(prefix), url.path != page.path, ArtifactCopies.keepsPageFile(url.path) else { return nil }
            return url.path
        })
        var changed: Bool? = pageChanged
        await withTaskGroup(of: Bool?.self) { group in
            for (index, path) in paths.enumerated() {
                if index >= 4, let result = await group.next() { changed = result.flatMap { r in changed.map { $0 || r } } }
                var parts = URLComponents(url: page, resolvingAgainstBaseURL: false)!
                parts.path = path; parts.query = nil; parts.fragment = nil
                guard let url = parts.url else { continue }
                let etag = entry.files[path]?.etag
                group.addTask { await self.refreshCopyFile(target, main: page.path, path: path, url: url, etag: etag) }
            }
            for await result in group { changed = result.flatMap { r in changed.map { $0 || r } } }
        }
        return changed
    }

    /// One conditional read into the copy. True when the saved file changed or left. A file
    /// the server says is over the size limit is not read at all.
    private func refreshCopyFile(_ target: ArtifactTarget, main: String, path: String, url: URL, etag: String?) async -> Bool? {
        let server = LocalStore.server(baseURL)
        let copies = ArtifactCopies.shared
        guard var request = try? self.request(url) else { return nil }
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.timeoutInterval = RequestLimits.sendOrPreview
        if let etag { request.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        // The headers arrive before the body, so a file too large to keep is never read.
        guard let (bytes, response, _) = try? await self.bytes(for: request), let http = response as? HTTPURLResponse else { return nil }
        /// Too large to keep: the copy no longer holds an older version of it.
        func refuse() async -> Bool {
            bytes.task.cancel()
            if path == main { await copies.remove(server: server, id: target.id) }
            else { await copies.drop(server: server, id: target.id, path: path) }
            return false
        }
        if http.statusCode == 200, http.expectedContentLength > ArtifactCopies.fileLimit { return await refuse() }
        // A chunked or compressed body can outgrow its header, so the read stops at the limit.
        var data = Data()
        data.reserveCapacity(min(ArtifactCopies.fileLimit, max(0, Int(http.expectedContentLength))))
        do {
            for try await byte in bytes {
                data.append(byte)
                if data.count > ArtifactCopies.fileLimit { return await refuse() }
            }
        } catch { return nil }
        switch http.statusCode {
        case 304 where etag != nil: return false
        case 404:
            let had = await copies.location(server: server, id: target.id, path: path) != nil
            if path == main { await copies.remove(server: server, id: target.id) }
            else { await copies.drop(server: server, id: target.id, path: path) }
            return had
        case 200:
            if await copies.data(server: server, id: target.id, path: path) == data { return false }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("artifact-file-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: file) }
            guard (try? data.write(to: file)) != nil else { return nil }
            await copies.save(server: server, id: target.id, main: main, path: path, file: file,
                              etag: http.value(forHTTPHeaderField: "ETag"))
            return true
        default: return nil
        }
    }

    private static func temporaryFolder() -> URL {
        FileManager.default.temporaryDirectory.appendingPathComponent("artifact-\(UUID().uuidString)", isDirectory: true)
    }

    /// The server can send a download with no length, even for readable files.
    private static let textLimit = 256 * 1024

    // Ignore only an incomplete final UTF-8 scalar at the byte limit.
    private static func previewText(_ data: Data, cut: Bool) -> String {
        var end = data.endIndex
        if cut {
            let tail = data.suffix(4)
            if let start = tail.lastIndex(where: { $0 & 0xc0 != 0x80 }) {
                let lead = data[start]
                let length = lead >= 0xf0 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1
                if end - start < length { end = start }
            }
        }
        return String(decoding: data[..<end], as: UTF8.self)
    }

    private func textPreview(_ request: URLRequest, name: String, arriving: @escaping DownloadArrival.Report) async throws -> (URL, URLResponse, Bool) {
        let (bytes, response, _) = try await self.bytes(for: request)
        var data = Data()
        var cut = false
        data.reserveCapacity(Self.textLimit)
        for try await byte in bytes {
            if data.isEmpty { await arriving() }
            if data.count == Self.textLimit {
                bytes.task.cancel()
                cut = true
                break
            }
            data.append(byte)
        }
        try Task.checkCancellation()
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathExtension((name as NSString).pathExtension)
        try data.write(to: file, options: .atomic)
        return (file, response, cut)
    }

    func downloadConversationFile(_ conversationID: String, storedFileID: String, fileName: String?, media: Bool = false, arriving: @escaping DownloadArrival.Report = {}) async throws -> ConversationMediaFile {
        let url = try conversationFileURL(conversationID, storedFileID: storedFileID)
        if media { return try await downloadChatOriginal(url, fileName: nil, arriving: arriving) }
        var name = fileName ?? ""
        // A Markdown link can have a caption instead of a filename. The URL only carries an ID.
        if FileOpening(path: name) == .file {
            var head = try request(url)
            head.httpMethod = "HEAD"
            if let (_, response) = try? await data(for: head), let mime = response.mimeType {
                if mime == "text/markdown" { name += ".md" }
                else if let ext = UTType(mimeType: mime)?.preferredFilenameExtension { name += "." + ext }
                else if mime.hasPrefix("text/") { name += ".txt" }
            }
        }
        return try await chatFilePreview(url, fileName: name, arriving: arriving)
    }

    func chatFilePreview(_ url: URL, fileName: String?, arriving: @escaping DownloadArrival.Report = {}) async throws -> ConversationMediaFile {
        let kind = FileOpening(path: fileName ?? "").inChat
        guard kind == .text || kind == .markdown else {
            return try await downloadChatOriginal(url, fileName: fileName, arriving: arriving)
        }
        var request = try self.request(url)
        request.timeoutInterval = FileWait.readLimit
        let (file, response, cut) = try await textPreview(request, name: fileName ?? "", arriving: arriving)
        do {
            let data = try Data(contentsOf: file)
            try Self.validate(response, data: data)
            return ConversationMediaFile(url: file, text: Self.previewText(data, cut: cut), fullDownload: cut ? url : nil)
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw error
        }
    }

    private static func document(_ localURL: URL, remoteURL: URL, kind: FileOpening, etag: String?, previewOnly: Bool) throws -> ArtifactDocument {
        var text: String?
        if [.markdown, .text].contains(kind) {
            let size = try localURL.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
            // Large source files remain shareable without allocating an unbounded text view.
            if kind == .text {
                let handle = try FileHandle(forReadingFrom: localURL)
                defer { try? handle.close() }
                let prefix = try handle.read(upToCount: textLimit) ?? Data()
                text = previewText(prefix, cut: previewOnly || size > textLimit)
                if previewOnly || size > textLimit { text! += "\n\n[Preview limited to 256 KB. Share exports the whole file.]" }
            } else if size <= 8 * 1_024 * 1_024 { text = try? String(contentsOf: localURL, encoding: .utf8) }
        }
        return ArtifactDocument(localURL: localURL, remoteURL: remoteURL, text: text, etag: etag, previewOnly: previewOnly)
    }
}

/// Draws the saved copy first when nothing is on screen, then the file again when it
/// changed. A read that fails after a copy drew throws, and the caller keeps the copy.
@MainActor func loadArtifact(_ target: ArtifactTarget, client: APIClient, shown: ArtifactDocument?,
                             arriving: @escaping DownloadArrival.Report = {},
                             draw: (ArtifactDocument) async throws -> Void) async throws {
    var current = shown
    if current == nil, let saved = await client.savedArtifactDocument(target) {
        try await draw(saved); current = saved
    }
    if let fresh = try await client.refreshedArtifactDocument(target, shown: current, arriving: arriving) { try await draw(fresh) }
}

