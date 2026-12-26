import Foundation

extension APIClient {
    /// A file of a card never changes at its address, so the phone reads it once and then has its copy.
    var cardFiles: CardFiles {
        CardFiles(html: { String(decoding: try await cardFile($0, read: cardHTML), as: UTF8.self) },
                  picture: { try await cardFile($0, read: cardData) })
    }

    /// The home adds a missing picture to its copy of a page later, so the phone reads the page once
    /// after each start. A file from another machine follows its message by some seconds.
    func messagePage(_ page: MessagePageLink) async throws -> String {
        let address = page.address
        for wait in [1, 2, 3, 5, 10, 15, nil] as [Int?] {
            do { return String(decoding: try await cardFile(address, prefix: "/api/conversation/conversations/", isKept: false, read: cardHTML), as: UTF8.self) }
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
        for address in pages + (proposal.card?.htmlAddresses ?? []) { if await isMissing(address) { _ = try? await files.html(address) } }
        for address in proposal.card?.pictureAddresses ?? [] { if await isMissing(address) { _ = try? await files.picture(address) } }
    }

    private func isMissing(_ address: String) async -> Bool {
        if Task.isCancelled { return false }
        return await !CardFileReads.shared.hasRead(cardFileID(address))
    }
    private func cardFileID(_ address: String) -> String { LocalStore.server(baseURL) + address }

    /// `isKept`: the copy on the phone is the file for ever. Otherwise it only helps without a connection.
    private func cardFile(_ address: String, prefix: String = "/files/", isKept: Bool = true, read: @escaping @Sendable (URL) async throws -> Data) async throws -> Data {
        guard address.hasPrefix(prefix), let url = URL(string: address, relativeTo: baseURL)?.absoluteURL else {
            throw APIError(status: 0, message: "This card has an invalid file address.")
        }
        let server = LocalStore.server(baseURL), id = "card:" + address
        return try await CardFileReads.shared.data(cardFileID(address)) {
            func saved() async -> Data? {
                guard await ArtifactCopies.shared.open(server: server, id: id) != nil else { return nil }
                return await ArtifactCopies.shared.data(server: server, id: id, path: address)
            }
            let hasRead = await CardFileReads.shared.hasRead(cardFileID(address))
            if isKept || hasRead, let saved = await saved() { return saved }
            let data: Data
            do { data = try await read(url) }
            catch { if !isKept, let saved = await saved() { return saved }; throw error }
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("card-file-\(UUID().uuidString)")
            defer { try? FileManager.default.removeItem(at: file) }
            if (try? data.write(to: file)) != nil {
                await ArtifactCopies.shared.save(server: server, id: id, main: address, path: address, file: file, etag: nil)
            }
            return data
        }
    }

    private func cardData(_ url: URL) async throws -> Data {
        var request = try request(url)
        request.timeoutInterval = 30
        let (data, response) = try await data(for: request)
        try Self.validate(response, data: data)
        return data
    }

    /// The address itself opens a whole page. This query gives the HTML of the author, in pieces.
    private func cardHTML(_ url: URL) async throws -> Data {
        struct Piece: Decodable { let base64: Data; let size: Int }
        var html = Data(), size = 1
        while html.count < size {
            let piece = try Self.decoder().decode(Piece.self, from: await cardData(url.appending(queryItems: [.init(name: "panels_file_part", value: String(html.count))])))
            guard !piece.base64.isEmpty || piece.size == html.count else { throw URLError(.cannotDecodeContentData) }
            html += piece.base64
            size = piece.size
        }
        return html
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
