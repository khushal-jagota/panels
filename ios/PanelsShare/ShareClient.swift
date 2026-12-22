import Foundation

/// The share sheet's connection to the home. It sends with the app's message requests.
struct ShareClient: MessageTransport {
    let baseURL: URL
    var session: URLSession = .shared
    var homeCompatibility = HomeCompatibility()

    func data(for request: URLRequest, navigation: Bool) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: request.httpMethod != "GET")
        return try await session.data(for: request)
    }
    func upload(for request: URLRequest, fromFile file: URL) async throws -> (Data, URLResponse) {
        try await requireCompatibleHome(homeCompatibility, session: session, fresh: true)
        return try await session.upload(for: request, fromFile: file)
    }

    /// Uploads each video from its file and names it by its upload, as the app's outbox does.
    /// `uploads` keeps finished uploads, so Try Again sends the same message.
    func resolveVideos(_ pieces: [ConversationSend.Piece], destination: VideoUploadDestination,
                       uploads: inout [String: String]) async throws -> [ConversationSend.Piece] {
        var resolved: [ConversationSend.Piece] = []
        for piece in pieces {
            guard let video = piece.localVideo else { resolved.append(piece); continue }
            let file = video.fileURL(in: ShareFiles.directory)
            let size = await VideoAttachments.displaySize(file)
            if let uploadID = uploads[video.id], (try? await videoUploadStatus(uploadID))?.state == "ready" {
                resolved.append(.init(piece: "attachment_upload", uploadId: uploadID, width: size?.width, height: size?.height))
                continue
            }
            let reserved = try await reserveVideoUpload(video, destination: destination)
            let status = try await uploadVideo(file, uploadID: reserved.uploadId)
            guard status.state == "ready" else {
                throw APIError(status: 0, message: status.error ?? "The video upload did not finish. Try again.")
            }
            uploads[video.id] = status.uploadId
            resolved.append(.init(piece: "attachment_upload", uploadId: status.uploadId, width: size?.width, height: size?.height))
        }
        return resolved
    }
}
