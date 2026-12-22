import CryptoKit
import Foundation
import UniformTypeIdentifiers

/// Every photo, video and file of a message is a file on disk until its upload.
enum FileAttachments {
    static let maximumBytes: Int64 = 250 * 1024 * 1024
    static let tooLarge = "Choose a file up to 250 MiB."
    static let phoneIsFull = "This iPhone is full. Free some space, then try again."
    private static let longestName = 255

    /// The name is from builds that kept only videos on disk. Saved drafts name files in it.
    static func folder(in root: URL) -> URL { root.appendingPathComponent("videos", isDirectory: true) }

    /// Refuses a file that is too large before it copies a byte.
    static func piece(_ url: URL, type: UTType?, in root: URL,
                      fileSize: (URL) throws -> Int? = { try $0.resourceValues(forKeys: [.fileSizeKey]).fileSize },
                      copy: (URL, URL) throws -> Void = { try FileManager.default.copyItem(at: $0, to: $1) }) throws -> ConversationSend.Piece {
        if let size = try fileSize(url), size > maximumBytes { throw APIError(status: 413, message: tooLarge) }
        let saved = try save(url, fileName: url.lastPathComponent, in: folder(in: root), copy: copy)
        // A file provider does not always know the size before the copy.
        guard saved.byteCount <= maximumBytes else {
            try? FileManager.default.removeItem(at: saved.fileURL(in: root))
            throw APIError(status: 413, message: tooLarge)
        }
        return piece(saved, type: type)
    }

    static func piece(_ data: Data, type: UTType?, fileName: String, in root: URL) throws -> ConversationSend.Piece {
        guard data.count <= maximumBytes else { throw APIError(status: 413, message: tooLarge) }
        return piece(try save(data, fileName: fileName, in: folder(in: root)), type: type)
    }

    private static func piece(_ saved: SavedFile, type: UTType?) -> ConversationSend.Piece {
        .init(piece: "file", mediaType: type?.preferredMIMEType ?? "application/octet-stream", fileName: saved.fileName, savedFile: saved)
    }

    static func save(_ url: URL, fileName: String, in directory: URL,
                     copy: (URL, URL) throws -> Void = { try FileManager.default.copyItem(at: $0, to: $1) }) throws -> SavedFile {
        try save(fileName, id: UUID().uuidString, in: directory) { try copy(url, $0) }
    }

    static func save(_ data: Data, fileName: String, id: String = UUID().uuidString, in directory: URL) throws -> SavedFile {
        let saved = try save(fileName, id: id, in: directory) { file in
            // Two old saves with the same bytes name one file. A failed write must not remove it.
            if !FileManager.default.fileExists(atPath: file.path) { try data.write(to: file, options: .atomic) }
        }
        guard saved.byteCount == data.count else { throw CocoaError(.fileWriteUnknown) }
        return saved
    }

    private static func save(_ fileName: String, id: String, in directory: URL, write: (URL) throws -> Void) throws -> SavedFile {
        let name = plainName(fileName)
        let suffix = (name as NSString).pathExtension
        let file = directory.appendingPathComponent(id + (suffix.isEmpty || suffix.utf8.count > 20 ? "" : "." + suffix))
        do {
            try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
            try write(file)
            return SavedFile(id: id, fileName: name, filePath: directory.lastPathComponent + "/" + file.lastPathComponent, byteCount: try size(file))
        } catch {
            try? FileManager.default.removeItem(at: file)
            throw explained(error)
        }
    }

    static func size(_ url: URL) throws -> Int64 {
        guard let count = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize else { throw CocoaError(.fileReadUnknown) }
        return Int64(count)
    }

    /// The server refuses a name with a slash, a control character, a space at an end, or more
    /// than 255 characters.
    static func plainName(_ name: String) -> String {
        let ends = CharacterSet.whitespacesAndNewlines.union(CharacterSet(charactersIn: "\u{FEFF}"))
        var plain = String(String.UnicodeScalarView(name.unicodeScalars.map { scalar in
            scalar.value < 32 || scalar.value == 127 || scalar == "/" || scalar == "\\" ? "_" : scalar
        })).trimmingCharacters(in: ends)
        if plain.unicodeScalars.count > longestName {
            let suffix = (plain as NSString).pathExtension
            let ending = suffix.isEmpty || suffix.unicodeScalars.count > 20 ? "" : "." + suffix
            plain = (String(plain.unicodeScalars.prefix(longestName - ending.unicodeScalars.count)) + ending).trimmingCharacters(in: ends)
        }
        return ["", ".", ".."].contains(plain) ? "File" : plain
    }

    /// The system's own words for a full disk do not say what to do.
    static func explained(_ error: any Error) -> any Error {
        var next: NSError? = error as NSError
        while let error = next {
            // -11823 is AVError.diskFull, from a video compression.
            if (error.domain == NSCocoaErrorDomain && error.code == NSFileWriteOutOfSpaceError)
                || (error.domain == NSPOSIXErrorDomain && [Int(ENOSPC), Int(EDQUOT)].contains(error.code))
                || (error.domain == "AVFoundationErrorDomain" && error.code == -11823) {
                return APIError(status: 0, message: phoneIsFull)
            }
            next = error.userInfo[NSUnderlyingErrorKey] as? NSError
        }
        return error
    }

    /// Moves the bytes that an older build saved inside the pieces to files. The ID of a file
    /// comes from its place and its content, so a draft and the message that it became still
    /// have equal pieces, and two equal photos in one message stay two uploads. `question` tells
    /// the questions of one answer apart.
    static func moveInlineBytes(_ pieces: [ConversationSend.Piece], question: String = "", in root: URL) throws -> [ConversationSend.Piece] {
        var place = 0
        return try pieces.map { piece in
            guard piece.piece != "text" else { return piece }
            defer { place += 1 }
            guard piece.savedFile == nil, let encoded = piece.data else { return piece }
            guard let data = Data(base64Encoded: encoded) else { throw CocoaError(.fileReadCorruptFile) }
            let name = piece.fileName ?? (piece.piece == "image" ? "Photo" : "File")
            var hash = SHA256()
            hash.update(data: Data("\(question)\n\(place)\n\(name)\n".utf8))
            hash.update(data: data)
            var moved = piece
            moved.savedFile = try save(data, fileName: name, id: hash.finalize().map { String(format: "%02x", $0) }.joined(), in: folder(in: root))
            moved.fileName = moved.savedFile?.fileName
            moved.data = nil
            return moved
        }
    }
}

/// The file is no longer on the phone, so no attempt can upload it.
struct MissingSavedFile: LocalizedError {
    var errorDescription: String? { "The file is gone." }
}

extension MessageTransport {
    /// Uploads each saved file and names it by its upload. The app's outbox and the share sheet
    /// both send through here. `uploads` has the upload of each file by the file's ID.
    /// `checkpoint` runs before the bytes of a new upload go, so a restart finds the upload.
    func uploadFiles(_ pieces: [ConversationSend.Piece], in root: URL, destination: UploadDestination,
                     uploads: inout [String: String], now: Date = .now,
                     checkpoint: @Sendable ([String: String]) async throws -> Void = { _ in }) async throws -> [ConversationSend.Piece] {
        var resolved: [ConversationSend.Piece] = []
        if pieces.contains(where: { $0.savedFile != nil }) {
            guard try await takesAttachmentUploads() else { throw APIError(status: 426, message: HomeNeed.message) }
        }
        for piece in pieces {
            guard let saved = piece.savedFile else { resolved.append(piece); continue }
            if let error = saved.preparationError { throw APIError(status: 0, message: error) }
            let file = saved.fileURL(in: root)
            var status: UploadStatus?
            if let uploadID = uploads[saved.id] {
                do { status = try await uploadStatus(uploadID) }
                catch let error as APIError where error.status == 404 { status = nil }
            }
            if let previous = status, previous.destination != destination {
                throw APIError(status: 0, message: "This file's destination changed. Remove it and attach it again.")
            }
            // The service cannot resume bytes. A transferring row belongs to a lost PUT.
            if let previous = status, !["reserved", "ready"].contains(previous.state) || previous.expiresAt <= now.timeIntervalSince1970 {
                if !["failed", "cancelled"].contains(previous.state) { try await cancelUpload(previous.uploadId) }
                status = nil
            }
            if status?.state != "ready", !FileManager.default.fileExists(atPath: file.path) { throw MissingSavedFile() }
            if status == nil {
                let reserved = try await reserveUpload(fileName: FileAttachments.plainName(piece.fileName ?? saved.fileName),
                                                       byteCount: saved.byteCount, destination: destination)
                uploads[saved.id] = reserved.uploadId
                try await checkpoint(uploads)
                status = reserved
            }
            if let reserved = status, reserved.state == "reserved" { status = try await upload(file, uploadID: reserved.uploadId) }
            guard let ready = status, ready.state == "ready" else {
                throw APIError(status: 0, message: status?.error ?? "The upload did not finish. Try again.")
            }
            let size: (width: Int, height: Int)? = switch piece.piece {
            case "image": if let width = piece.width, let height = piece.height { (width, height) } else { nil }
            case "file": nil
            default: await VideoAttachments.displaySize(file)
            }
            resolved.append(.init(piece: "attachment_upload", uploadId: ready.uploadId, width: size?.width, height: size?.height))
        }
        return resolved
    }

    /// A level that is too low is read again, because the home can be updated since.
    func takesAttachmentUploads() async throws -> Bool {
        if let level = await homeCompatibility.level, HomeNeed.attachmentUploads.reason(homeLevel: level) == nil { return true }
        try await readHomeLevel(homeCompatibility, session: session)
        return HomeNeed.attachmentUploads.reason(homeLevel: await homeCompatibility.level) == nil
    }
}
