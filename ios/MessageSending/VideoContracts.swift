import Foundation

/// A photo, video or file on disk. Drafts and outgoing work contain only this reference.
struct SavedFile: Codable, Equatable, Sendable {
    let id: String
    let fileName: String
    /// Relative to the directory that holds it: the phone store in the app, whose
    /// container prefix can change on update, or a temporary folder in the share sheet.
    let filePath: String
    let byteCount: Int64
    var preparationError: String? = nil
    func fileURL(in directory: URL) -> URL { directory.appendingPathComponent(filePath) }
}

struct UploadDestination: Codable, Equatable, Sendable {
    let kind: String
    let id: String
    let expectedConversationId: String?

    enum CodingKeys: String, CodingKey { case kind, id, expectedConversationId }
    func encode(to encoder: any Encoder) throws {
        var values = encoder.container(keyedBy: CodingKeys.self)
        try values.encode(kind, forKey: .kind)
        try values.encode(id, forKey: .id)
        try values.encode(expectedConversationId, forKey: .expectedConversationId)
    }
}

struct UploadStatus: Codable, Sendable {
    let uploadId: String
    let destination: UploadDestination
    let filename: String
    let byteCount: Int64
    let receivedBytes: Int64
    let state: String
    let mediaType: String?
    let expiresAt: Double
    let error: String?
}
