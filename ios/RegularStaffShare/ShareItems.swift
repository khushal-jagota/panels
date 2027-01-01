import AVFoundation
import Foundation
import ImageIO
import Observation
import UniformTypeIdentifiers

enum ShareFiles {
    static let directory = FileManager.default.temporaryDirectory.appendingPathComponent("RegularStaffShare", isDirectory: true)
    static func clear() { try? FileManager.default.removeItem(at: directory) }
}

/// Each item is observed alone, so a change redraws one picture.
@MainActor @Observable final class ShareItem: Identifiable {
    enum Kind: Sendable { case link, text, photo, video, file }
    nonisolated let id = UUID()
    let kind: Kind
    var name: String
    var text: String?
    var piece: ConversationSend.Piece?
    var error: String?
    var tooLarge = false
    var preparing: Bool
    var preview: CGImage?
    var duration: Double?
    var linkProvider: NSItemProvider?
    var unreadableLink: Bool {
        guard kind == .link, !preparing else { return false }
        guard error == nil, let text, let url = URL(string: text), let scheme = url.scheme else { return true }
        if ["http", "https"].contains(scheme.lowercased()) { return (url.host ?? "").isEmpty }
        return text.dropFirst(scheme.count + 1).isEmpty
    }
    var title: String?
    var detail: String?

    init(kind: Kind, name: String, piece: ConversationSend.Piece? = nil, preparing: Bool = false) {
        self.kind = kind
        self.name = name
        self.piece = piece
        self.preparing = preparing
    }

    var isMedia: Bool { kind == .photo || kind == .video }

    func fail(_ error: any Error) {
        self.error = error.localizedDescription
        tooLarge = (error as? APIError)?.status == 413 || (error as? ConversationImagePreparation.Failure) == .cannotFit
    }
}

@MainActor enum ShareItems {
    /// Small grid previews keep fourteen items inside the share extension's memory limit.
    nonisolated static func previewPixels(mediaCount: Int) -> Int { mediaCount > 1 ? 270 : 528 }

    static func placeholders(_ providers: [NSItemProvider], titles: [String?] = []) -> [ShareItem] {
        providers.enumerated().map { index, provider in
            let item = ShareItem(kind: kind(of: provider), name: provider.suggestedName ?? "", preparing: true)
            if item.kind == .link, index < titles.count { item.title = titles[index] }
            return item
        }
    }

    /// Apps such as Safari put the page title in the content text. Other apps put a whole post there.
    nonisolated static func linkTitle(_ title: String?, content: String?) -> String? {
        [title, content].compactMap { $0?.trimmingCharacters(in: .whitespacesAndNewlines) }
            .first { !$0.isEmpty && !$0.contains(where: \.isNewline) && !$0.contains("://") }
    }

    /// Every photo, video and file ends as a file on disk, because the extension has little
    /// memory. One item is prepared at a time, at the priority of the caller.
    static func prepare(_ providers: [NSItemProvider], for items: [ShareItem], imageWorkStarted: @escaping @Sendable () -> Void = {}) async {
        let pixels = previewPixels(mediaCount: items.filter(\.isMedia).count)
        var photos: [(item: ShareItem, copy: URL, expectedBytes: Int)] = []
        for (provider, item) in zip(providers, items) {
            switch item.kind {
            case .photo:
                do {
                    let copy = try await copyFile(provider, type: .image)
                    item.name = copy.lastPathComponent
                    let found = await ConversationImagePreparation.inspectSharedPhoto(copy, previewPixels: pixels)
                    item.preview = found.preview
                    photos.append((item, copy, found.expectedBytes))
                } catch {
                    if item.name.isEmpty { item.name = "Photo" }
                    item.fail(error)
                    item.preparing = false
                }
            case .video: continue
            case .link:
                item.linkProvider = provider
                item.error = nil
                do {
                    let address = try await object(URL.self, from: provider).absoluteString
                    item.name = address; item.text = address
                } catch { item.fail(error) }
                item.preparing = false
            case .text:
                do {
                    let text = try await object(String.self, from: provider)
                    item.name = text; item.text = text
                } catch { item.fail(error) }
                item.preparing = false
            case .file:
                await prepareFile(provider, item)
                item.preparing = false
            }
        }
        // Several photos share one budget. The smallest go first and leave what they do not use.
        photos.sort { $0.expectedBytes < $1.expectedBytes }
        var left = ConversationImagePreparation.maximumImageBytes
        for (index, photo) in photos.enumerated() {
            defer { try? FileManager.default.removeItem(at: photo.copy) }
            do {
                let prepared = try await ConversationImagePreparation.prepareSharedPhoto(photo.copy, budget: left / (photos.count - index),
                    previewPixels: pixels, in: ShareFiles.directory, imageWorkStarted: imageWorkStarted)
                left -= Int(prepared.piece.savedFile?.byteCount ?? 0)
                photo.item.preview = prepared.preview
                photo.item.piece = prepared.piece
            } catch { photo.item.fail(error) }
            photo.item.preparing = false
        }
        // A large video can take a minute to compress, so videos go last.
        for (provider, item) in zip(providers, items) where item.kind == .video {
            await prepareVideo(provider, item, previewPixels: pixels)
            item.preparing = false
        }
    }

    private static func kind(of provider: NSItemProvider) -> ShareItem.Kind {
        if provider.hasItemConformingToTypeIdentifier(UTType.movie.identifier) { return .video }
        if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) { return .photo }
        let fileURL = provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier)
        if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier), !fileURL { return .link }
        if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier), !fileURL { return .text }
        return .file
    }

    private static func prepareFile(_ provider: NSItemProvider, _ item: ShareItem) async {
        let type = provider.registeredContentTypes.first { !$0.conforms(to: .url) } ?? .data
        do {
            let copy = try await copyFile(provider, type: type, maximumBytes: FileAttachments.maximumBytes)
            defer { try? FileManager.default.removeItem(at: copy) }
            item.name = copy.lastPathComponent
            item.detail = fileDetail(copy, type: type)
            item.piece = try await savedPiece(copy, type: type)
        } catch {
            if item.name.isEmpty { item.name = "File" }
            item.fail(error)
        }
    }

    private nonisolated static func savedPiece(_ copy: URL, type: UTType) async throws -> ConversationSend.Piece {
        try FileAttachments.piece(copy, type: type, in: ShareFiles.directory)
    }

    private static func prepareVideo(_ provider: NSItemProvider, _ item: ShareItem, previewPixels: Int) async {
        do {
            let copy = try await copyFile(provider, type: .movie)
            defer { try? FileManager.default.removeItem(at: copy) }
            (item.preview, item.duration) = await frame(copy, pixels: previewPixels)
            let video = try await VideoAttachments.prepare(copy, fileName: copy.lastPathComponent,
                directory: FileAttachments.folder(in: ShareFiles.directory),
                progress: { _ in }, export: VideoAttachments.exportVideo)
            item.name = video.fileName
            // A video fails preparation only when it is over the size limit and cannot be made to fit.
            if let error = video.preparationError { item.error = error; item.tooLarge = true; return }
            let mediaType = UTType(filenameExtension: (video.fileName as NSString).pathExtension)?.preferredMIMEType ?? "video/mp4"
            item.piece = .init(piece: "attachment_upload", mediaType: mediaType, fileName: video.fileName, savedFile: video)
        } catch { item.fail(error) }
    }

    private nonisolated static func frame(_ url: URL, pixels: Int) async -> (CGImage?, Double?) {
        let asset = AVURLAsset(url: url)
        let generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: pixels, height: pixels)
        let image = try? await generator.image(at: .zero).image
        let duration = try? await asset.load(.duration).seconds
        return (image, duration)
    }

    private static func fileDetail(_ url: URL, type: UTType) -> String {
        let kind = type.preferredFilenameExtension?.uppercased() ?? url.pathExtension.uppercased()
        let size = (try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize).flatMap { $0 }
        let parts = [kind.isEmpty ? nil : kind, size.map { ByteCountFormatter.string(fromByteCount: Int64($0), countStyle: .file) }]
        return parts.compactMap { $0 }.joined(separator: " ")
    }

    /// The provider's file exists only during its loadFileRepresentation callback, so the copy
    /// must be made there.
    private static func copyFile(_ provider: NSItemProvider, type: UTType, maximumBytes: Int64? = nil) async throws -> URL {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadFileRepresentation(for: type, openInPlace: false) { url, _, error in
                guard let url else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)); return }
                do {
                    if let maximumBytes, try FileAttachments.size(url) > maximumBytes {
                        throw APIError(status: 413, message: FileAttachments.tooLarge)
                    }
                    let folder = ShareFiles.directory.appendingPathComponent(UUID().uuidString, isDirectory: true)
                    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                    let copy = folder.appendingPathComponent(url.lastPathComponent)
                    try FileManager.default.copyItem(at: url, to: copy)
                    continuation.resume(returning: copy)
                } catch { continuation.resume(throwing: FileAttachments.explained(error)) }
            }
        }
    }

    private static func object<T: _ObjectiveCBridgeable & Sendable>(_ type: T.Type, from provider: NSItemProvider) async throws -> T
    where T._ObjectiveCType: NSItemProviderReading {
        try await withCheckedThrowingContinuation { continuation in
            _ = provider.loadObject(ofClass: type) { value, error in
                if let value { continuation.resume(returning: value) }
                else { continuation.resume(throwing: error ?? CocoaError(.fileReadUnknown)) }
            }
        }
    }
}
