import Foundation

/// The share sheet's connection to the home. It sends with the app's message requests.
struct ShareClient: MessageTransport {
    let baseURL: URL
    var session: URLSession = .shared
    var homeCompatibility = HomeCompatibility()
    private var homeIsChecked = false
    private var selected: SavedHome?
    private var readSelection: @Sendable () -> SavedHome? = { SharedServerAddress.selection() }

    init(home: SavedHome, session: URLSession = .shared,
         read: @escaping @Sendable () -> SavedHome? = { SharedServerAddress.selection() }) {
        self.init(baseURL: home.address, session: session)
        selected = home
        readSelection = read
    }

    /// A sheet can outlive an address change. Only the same home can receive this share.
    func current() async throws -> ShareClient {
        guard let selected else { return self }
        guard let saved = readSelection(), saved == selected || (saved.location.map { selected.accepts($0) } ?? false)
        else { throw URLError(.cannotConnectToHost) }
        guard let location = saved.location else { return self }
        guard !location.needsUpdate else { throw APIError(status: 426, message: NativeBuildGate.message) }
        let proof = try await location.resolve(session: HomeLocation.probeSession(session))
        guard saved == readSelection() else { throw URLError(.cannotConnectToHost) }
        guard !proof.needsUpdate else { throw APIError(status: 426, message: NativeBuildGate.message) }
        var client = ShareClient(baseURL: proof.address, session: session)
        client.selected = saved
        client.readSelection = readSelection
        return client
    }

    private func checkSelection() throws {
        if let selected, readSelection() != selected { throw URLError(.cannotConnectToHost) }
    }

    init(baseURL: URL, session: URLSession = .shared, homeCompatibility: HomeCompatibility = HomeCompatibility()) {
        self.baseURL = baseURL; self.session = session; self.homeCompatibility = homeCompatibility
    }

    /// The check before a send, on its own. A fault here comes before the message left, and a
    /// fault of the client that this returns is a fault of the send itself.
    func checkedForSend() async throws -> ShareClient {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        var client = self
        client.homeIsChecked = true
        return client
    }

    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse) {
        if !homeIsChecked {
            try await requireCompatibleHome(homeCompatibility, session: session, fresh: request.httpMethod != "GET")
        }
        try checkSelection()
        return try await session.data(for: request, delegate: DirectRequest.shared)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        try checkSelection()
        return try await session.upload(for: request, fromFile: file, delegate: DirectRequest.shared)
    }

    /// Uploads each video from its file and names it by its upload, as the app's outbox does.
    /// Keep a reservation before the PUT. A move can interrupt the transfer and copy that reservation.
    func resolveVideos(_ pieces: [ConversationSend.Piece], destination: VideoUploadDestination,
                       uploads: inout [String: String]) async throws -> [ConversationSend.Piece] {
        var resolved: [ConversationSend.Piece] = []
        for piece in pieces {
            guard let video = piece.localVideo else { resolved.append(piece); continue }
            let file = video.fileURL(in: ShareFiles.directory)
            let size = await VideoAttachments.displaySize(file)
            var previous: VideoUploadStatus?
            if let uploadID = uploads[video.id] {
                do { previous = try await videoUploadStatus(uploadID) }
                catch let error as APIError where error.status == 404 { previous = nil }
            }
            let reservation: VideoUploadStatus
            if let previous, previous.destination == destination, previous.expiresAt > Date.now.timeIntervalSince1970,
               ["reserved", "ready"].contains(previous.state) {
                reservation = previous
            } else {
                reservation = try await reserveVideoUpload(video, destination: destination)
                uploads[video.id] = reservation.uploadId
            }
            let status = reservation.state == "ready" ? reservation : try await uploadVideo(file, uploadID: reservation.uploadId)
            guard status.state == "ready" else {
                throw APIError(status: 0, message: status.error ?? "The video upload did not finish. Try again.")
            }
            uploads[video.id] = status.uploadId
            resolved.append(.init(piece: "attachment_upload", uploadId: status.uploadId, width: size?.width, height: size?.height))
        }
        return resolved
    }
}
