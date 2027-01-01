import Foundation

extension APIClient {
    /// A file of a card never changes at its address, so the phone reads it once and then has its copy.
    var cardFiles: CardFiles {
        CardFiles(html: { try await filedHTML($0) }, picture: { try await cardFile($0) })
    }

    /// The home adds a missing picture to its copy of a page later, so the phone reads the page once
    /// after each start. A file from another machine follows its message by some seconds.
    func messagePage(_ page: MessagePageLink) async throws -> FiledHTML {
        let address = page.address
        for wait in [1, 2, 3, 5, 10, 15, nil] as [Int?] {
            do { return try await filedHTML(address, prefix: "/api/conversation/conversations/", isKept: false) }
            catch let error as APIError where error.status == 404 {
                guard let wait else { throw error }
                try await Task.sleep(for: .seconds(wait))
            }
        }
        throw CancellationError()
    }

    /// For a proposal that waits in Review. The HTML goes first, because the captions of the images are text.
    func saveFiles(of proposal: TicketProposal) async {
        let files = cardFiles, pages = (proposal.pages ?? []).sorted { $0.byteCount < $1.byteCount }.map(\.address)
        for address in pages + (proposal.card?.htmlAddresses ?? []) { if await isMissing(address, access: PageAccess.shared.now(self)) { _ = try? await files.html(address) } }
        for address in proposal.card?.pictureAddresses ?? [] { if await isMissing(address) { _ = try? await files.picture(address) } }
    }

    private func isMissing(_ address: String, access: AgentsAskFirst? = nil) async -> Bool {
        if Task.isCancelled { return false }
        return await !CardFileReads.shared.hasRead(cardFileID(address, access: access))
    }
    private func cardFileID(_ address: String, access: AgentsAskFirst? = nil) -> String { "\(LocalStore.server(baseURL))\(address)|\(access?.version ?? "")" }

    private func cardFileURL(_ address: String, prefix: String = "/files/") throws -> URL {
        guard address.hasPrefix(prefix), let url = URL(string: address, relativeTo: baseURL)?.absoluteURL else {
            throw APIError(status: 0, message: "This card has an invalid file address.")
        }
        return url
    }

    /// The copy on the phone is the file for ever.
    private func cardFile(_ address: String) async throws -> Data {
        let url = try cardFileURL(address), id = "card:" + address
        return try await CardFileReads.shared.data(cardFileID(address)) {
            if let saved = await savedCopy(id, address) { return saved }
            let data = try await cardData(url)
            await saveCopy(data, id, address)
            return data
        }
    }

    /// A mode can change what the home says about the same HTML, so a copy counts only for the modes of its read.
    /// `isKept`: the HTML itself never changes. Without a connection, a copy from before other modes is closed.
    private func filedHTML(_ address: String, prefix: String = "/files/", isKept: Bool = true) async throws -> FiledHTML {
        let url = try cardFileURL(address, prefix: prefix), id = "page:" + address
        let access = await PageAccess.shared.now(self), readID = cardFileID(address, access: access)
        let data = try await CardFileReads.shared.data(readID) {
            let saved = await savedCopy(id, address).flatMap(FiledHTML.init(saved:))
            let hasRead = await CardFileReads.shared.hasRead(readID)
            if isKept || hasRead, let saved, saved.isCurrent(access) { return try saved.saved }
            do {
                var html = try await readHTML(url)
                html.access = access?.version
                let data = try html.saved
                if html.films.isEmpty { await saveCopy(data, id, address) }
                return data
            } catch {
                guard let saved else { throw error }
                return try (saved.isCurrent(access) ? saved : saved.closed).saved
            }
        }
        guard let html = FiledHTML(saved: data) else { throw URLError(.cannotDecodeContentData) }
        return html
    }

    private func savedCopy(_ id: String, _ address: String) async -> Data? {
        let server = LocalStore.server(baseURL)
        guard await ArtifactCopies.shared.open(server: server, id: id) != nil else { return nil }
        return await ArtifactCopies.shared.data(server: server, id: id, path: address)
    }
    private func saveCopy(_ data: Data, _ id: String, _ address: String) async {
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("card-file-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: file) }
        guard (try? data.write(to: file)) != nil else { return }
        await ArtifactCopies.shared.save(server: LocalStore.server(baseURL), id: id, main: address, path: address, file: file, etag: nil)
    }

    private func cardData(_ url: URL) async throws -> Data {
        var request = try request(url)
        request.timeoutInterval = 30
        let (data, response) = try await data(for: request)
        try Self.validate(response, data: data)
        return data
    }

    /// The address itself opens a whole page. This query gives the HTML of the author, in pieces.
    private func readHTML(_ url: URL) async throws -> FiledHTML {
        struct Films: Decodable { let urls: [String: String] }
        struct Piece: Decodable { let base64: Data; let size: Int; let closed: Bool?; let films: Films? }
        var urls: [String: String] = [:]
        var html = Data(), size = 1, isClosed = false
        while html.count < size {
            let piece = try Self.decoder().decode(Piece.self, from: await cardData(url.appending(queryItems: [
                .init(name: "page_films", value: "1"), .init(name: "regular_staff_file_part", value: String(html.count)),
                .init(name: "panels_file_part", value: String(html.count))])))
            guard !piece.base64.isEmpty || piece.size == html.count else { throw URLError(.cannotDecodeContentData) }
            if html.isEmpty { urls = piece.films?.urls ?? [:] }
            html += piece.base64
            size = piece.size
            if piece.closed == true { isClosed = true }
        }
        var page = FiledHTML(text: String(decoding: html, as: UTF8.self), isClosed: isClosed)
        for (marker, address) in urls {
            guard let film = URL(string: address), film.scheme == url.scheme, film.host() == url.host(), film.port == url.port,
                  film.user == nil, film.password == nil, film.query == nil, film.fragment == nil,
                  film.path.wholeMatch(of: /\/files\/page-(?:films|pictures)\/[a-f0-9-]{36}\/[a-f0-9-]{36}/) != nil else { throw URLError(.badURL) }
            page.text = page.text.replacingOccurrences(of: marker, with: address)
            page.films.append(address)
        }
        return page
    }
}

/// A card on the screen and an early read can ask for one file at the same time.
private actor CardFileReads {
    static let shared = CardFileReads()
    private var running: [String: Task<Data, any Error>] = [:]
    private var done: Set<String> = []

    /// Since the app started. The phone keeps no copy of a very large image, and it must not read it early again and again.
    func hasRead(_ id: String) -> Bool { done.contains(id) }

    func data(_ id: String, _ read: @escaping @Sendable () async throws -> Data) async throws -> Data {
        if let task = running[id] { return try await task.value }
        let task = Task { try await read() }
        running[id] = task
        defer { running[id] = nil }
        let data = try await task.value
        done.insert(id)
        return data
    }
}
