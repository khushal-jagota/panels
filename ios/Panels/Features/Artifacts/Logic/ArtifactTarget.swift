import Foundation

/// A managed file's real owner can differ from the catalog it was linked from.
struct ArtifactTarget: Hashable, Identifiable, Sendable {
    let owner: ArtifactOwner
    let path: String
    let title: String
    var id: String { "\(owner.kind.rawValue):\(owner.id):\(path)" }

    static func isSafePath(_ path: String) -> Bool {
        !path.isEmpty && !path.contains("\\") &&
        path.range(of: "%25|%2e|%2f|%5c", options: [.regularExpression, .caseInsensitive]) == nil &&
        !path.split(separator: "/", omittingEmptySubsequences: false).contains { $0.isEmpty || $0 == "." || $0 == ".." }
    }

    static func from(_ url: URL, baseURL: URL, title: String? = nil) -> Self? {
        guard ArtifactLink.sameServer(url, baseURL) else { return nil }
        if let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
           let preview = URLComponents(string: fragment), preview.path.trimmingCharacters(in: CharacterSet(charactersIn: "/")) == "preview" {
            return from(query: preview.queryItems ?? [], title: title)
        }
        let parts = url.path.split(separator: "/", omittingEmptySubsequences: false)
        if url.path.hasPrefix("/files/chief/") {
            let path = parts.dropFirst(3).joined(separator: "/")
            guard isSafePath(path) else { return nil }
            return Self(owner: .chief, path: path, title: title ?? url.lastPathComponent)
        }
        guard parts.count >= 5, parts[1] == "files",
              let kind = ["tickets": ArtifactOwner.Kind.ticket, "managers": .manager, "sprint-items": .manager][String(parts[2])] else { return nil }
        let id = String(parts[3])
        let path = parts.dropFirst(4).joined(separator: "/")
        guard isSafePath(id), !id.contains("/"), isSafePath(path) else { return nil }
        return Self(owner: .init(kind: kind, id: id), path: path, title: title ?? url.lastPathComponent)
    }

    /// The file that the web names in the query of an address.
    fileprivate static func from(query: [URLQueryItem], title: String?) -> Self? {
        func value(_ name: String) -> String? { query.first { $0.name == name }?.value }
        guard let path = value("path"), isSafePath(path) else { return nil }
        let source = value("source")
        if source == "chief" {
            return Self(owner: .chief, path: path, title: title ?? (path as NSString).lastPathComponent)
        }
        let kind: ArtifactOwner.Kind
        let ownerKey: String
        switch source {
        case "ticket": (kind, ownerKey) = (.ticket, "ticket")
        case "manager": (kind, ownerKey) = (.manager, "manager")
        // Saved preview links from earlier releases still open the Manager's file.
        case "sprint-item": (kind, ownerKey) = (.manager, "item")
        default: return nil
        }
        guard let id = value(ownerKey), isSafePath(id), !id.contains("/") else { return nil }
        return Self(owner: .init(kind: kind, id: id), path: path, title: title ?? (path as NSString).lastPathComponent)
    }

    static func from(entry: ArtifactEntry, owner: ArtifactOwner, baseURL: URL) -> Self? {
        if let href = entry.href {
            guard let url = URL(string: href, relativeTo: baseURL)?.absoluteURL else { return nil }
            return from(url, baseURL: baseURL, title: entry.label)
        }
        return nil
    }

    func previewURL(baseURL: URL) -> URL {
        var preview = URLComponents()
        preview.path = "/preview"
        var items = [URLQueryItem(name: "source", value: owner.kind.rawValue)]
        if owner != .chief { items.append(URLQueryItem(name: owner.kind.rawValue, value: owner.id)) }
        preview.queryItems = items + [URLQueryItem(name: "path", value: path)]
        var result = URLComponents(url: baseURL, resolvingAgainstBaseURL: false)!
        result.percentEncodedFragment = preview.string
        return result.url!
    }
    var kind: FileOpening { FileOpening(path: path) }
}

/// Where a link from an artifact goes. Pages on the Panels server stay in the viewer, as in
/// a browser. Outside web pages go to Safari; email, phone and app links go to the system.
enum ArtifactLink {
    /// Schemes a page uses for its own content, including its saved copy's `panels-artifact`.
    private static let pageSchemes: Set<String> = ["about", "data", "blob", "javascript", "panels-artifact"]

    /// True when the link leaves the viewer for Safari or another app.
    static func leavesViewer(_ url: URL, baseURL: URL) -> Bool {
        let scheme = url.scheme?.lowercased() ?? ""
        if isWeb(url) { return !sameServer(url, baseURL) }
        return !scheme.isEmpty && !pageSchemes.contains(scheme)
    }

    enum Route: Equatable { case stay, outside, blocked }

    /// What the web view does with a navigation. `inPage` is the page itself or a new window,
    /// not a frame inside the page. Only a tap opens an app, email or phone link; a script
    /// cannot. An outside web page goes to Safari, but a frame keeps its outside content.
    static func route(_ url: URL, baseURL: URL, inPage: Bool, tapped: Bool) -> Route {
        guard leavesViewer(url, baseURL: baseURL) else { return .stay }
        if isWeb(url) { return inPage ? .outside : .stay }
        return tapped ? .outside : .blocked
    }

    static func isWeb(_ url: URL) -> Bool { ["http", "https"].contains(url.scheme?.lowercased() ?? "") }

    /// The app screen that a link to a Panels page names, such as `/#/workspace/<ticket>`.
    /// A link written `#/workspace/<ticket>` resolves against the artifact's own address,
    /// so only the fragment counts.
    static func screen(_ url: URL, baseURL: URL) -> NotificationDestination? {
        guard sameServer(url, baseURL),
              let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
              fragment.hasPrefix("/") else { return nil }
        return NotificationRouting.linkDestination("#" + fragment)
    }

    /// The open file in a link to a Ticket or The Boss, such as `/#/workspace/<ticket>?source=ticket&ticket=<ticket>&path=…`.
    static func pageFile(_ url: URL, baseURL: URL) -> ArtifactTarget? {
        let owner: ArtifactOwner
        switch screen(url, baseURL: baseURL) {
        case .ticket(let id): owner = .init(kind: .ticket, id: id)
        case .chief: owner = .chief
        case .orchestrator, .review, nil: return nil
        }
        guard let fragment = URLComponents(url: url, resolvingAgainstBaseURL: false)?.percentEncodedFragment,
              let query = URLComponents(string: fragment)?.queryItems,
              let target = ArtifactTarget.from(query: query, title: nil), target.owner == owner else { return nil }
        return target
    }

    static func sameServer(_ url: URL, _ baseURL: URL) -> Bool {
        url.scheme?.lowercased() == baseURL.scheme?.lowercased()
            && url.host?.lowercased() == baseURL.host?.lowercased() && port(url) == port(baseURL)
    }
    /// `https://host:443` and `https://host` are the same server.
    private static func port(_ url: URL) -> Int? {
        url.port ?? ["https": 443, "http": 80][url.scheme?.lowercased() ?? ""]
    }
}

/// A link to an attachment can name a different conversation. Only the server
/// pathname identifies it, even when the author added a query or fragment.
struct ConversationFileLink: Identifiable, Hashable, Sendable {
    let id: String
    let conversation: String
    let file: String
    let label: String

    init?(_ url: URL, baseURL: URL, label: String) {
        guard ArtifactLink.sameServer(url, baseURL),
              url.user == nil, url.password == nil,
              let path = URLComponents(url: url, resolvingAgainstBaseURL: true)?.percentEncodedPath else { return nil }
        let parts = path.split(separator: "/", omittingEmptySubsequences: false)
        guard parts.count == 7, path.hasPrefix("/api/conversation/conversations/"), parts[5] == "files",
              let conversation = parts[4].removingPercentEncoding, let file = parts[6].removingPercentEncoding,
              [conversation, file].allSatisfy({ $0.wholeMatch(of: /[a-zA-Z0-9_-]+/) != nil }) else { return nil }
        self.id = path
        self.conversation = conversation
        self.file = file
        self.label = label.isEmpty ? file : label
    }

    func piece(_ media: ConversationItem.LinkedMedia?) -> ConversationBody.Piece? {
        guard let media, media.kind == "image" || media.kind == "video" else { return nil }
        return .init(piece: media.kind, text: nil, fileName: label, storedFileId: file,
                     mediaType: media.kind + "/*", width: media.width, height: media.height)
    }

    /// Streamed text and page prose have no row metadata yet.
    func metadata(_ client: APIClient) async throws -> ConversationItem.LinkedMedia? {
        var request = try client.request(client.conversationFileURL(conversation, storedFileID: file))
        request.httpMethod = "HEAD"
        let (_, response) = try await client.data(for: request)
        guard let http = response as? HTTPURLResponse, http.statusCode == 200,
              let kind = http.mimeType?.split(separator: "/").first, kind == "image" || kind == "video" else { return nil }
        return .init(kind: String(kind), width: http.value(forHTTPHeaderField: "x-media-width").flatMap(Int.init),
                     height: http.value(forHTTPHeaderField: "x-media-height").flatMap(Int.init))
    }
}

/// Mirrors web/src/lib/fileTypes.ts. Ticket SVGs use the page viewer.
enum FileOpening: Equatable, Sendable {
    case html, markdown, image, systemImage, text, pdf, video, audio, unsupportedMedia, file

    init(path: String) {
        switch (path as NSString).pathExtension.lowercased() {
        case "html", "htm", "svg": self = .html
        case "md", "markdown": self = .markdown
        case "png", "jpg", "jpeg", "webp", "avif", "bmp", "heic", "heif": self = .image
        case "gif", "tif", "tiff": self = .systemImage
        case "pdf": self = .pdf
        case "mp4", "mov", "m4v": self = .video
        case "mp3", "wav", "m4a", "flac", "aac", "ogg", "oga", "opus": self = .audio
        case "webm", "ogv": self = .unsupportedMedia
        case "csv", "txt", "text", "log", "rst", "tsv", "json", "jsonl", "ndjson", "yaml", "yml",
             "toml", "xml", "ini", "conf", "cfg", "diff", "patch", "srt", "vtt", "ts", "tsx", "js",
             "jsx", "mjs", "cjs", "css", "svelte", "py", "swift", "go", "rs", "java", "kt", "rb",
             "php", "c", "h", "cpp", "hpp", "cs", "sh", "bash", "zsh", "sql": self = .text
        default: self = .file
        }
    }

    /// A message must never run a page. Its audio is download only.
    var inChat: Self {
        switch self {
        case .systemImage: .image
        case .html: .text
        case .audio: .unsupportedMedia
        default: self
        }
    }

    static func chat(_ name: String, image: Bool, video: Bool) -> Self {
        let opening = Self(path: name).inChat
        if image { return .image }
        if video && opening != .unsupportedMedia { return .video }
        return opening
    }

    func savedChatFile(_ url: URL) -> Self {
        switch self {
        case .image, .video, .unsupportedMedia: self
        default: Self(path: url.lastPathComponent).inChat
        }
    }

    var isPicture: Bool { self == .image || self == .systemImage }

    var offersQuickLook: Bool {
        self == .file || isPicture || self == .markdown
    }

    var symbol: String {
        switch self {
        case .html: "chevron.left.forwardslash.chevron.right"
        case .markdown, .text: "doc.text"
        case .image, .systemImage: "photo"
        case .pdf: "doc.richtext"
        case .audio: "waveform"
        case .video, .unsupportedMedia, .file: "doc"
        }
    }
}
