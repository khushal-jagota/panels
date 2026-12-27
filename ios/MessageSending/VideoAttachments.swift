import AVFoundation
import Foundation

enum VideoAttachments {
    typealias Export = @Sendable (URL, URL, @escaping @Sendable (Double) -> Void) async throws -> Void

    static func prepareFile(_ url: URL, fileName: String, directory: URL,
                            maximumBytes: Int64 = FileAttachments.maximumBytes,
                            progress: @escaping @Sendable (Double) -> Void,
                            export: @escaping Export) async throws -> SavedFile {
        let work = Task.detached(priority: .userInitiated) {
            try await prepare(url, fileName: fileName, directory: directory, maximumBytes: maximumBytes, progress: progress, export: export)
        }
        return try await withTaskCancellationHandler { try await work.value } onCancel: { work.cancel() }
    }

    /// Runs in the task of the caller, so it keeps the priority of that task.
    nonisolated static func prepare(_ url: URL, fileName: String, directory: URL,
                                    maximumBytes: Int64 = FileAttachments.maximumBytes,
                                    progress: @escaping @Sendable (Double) -> Void,
                                    export: @escaping Export) async throws -> SavedFile {
        let manager = FileManager.default
        var saved = try FileAttachments.save(url, fileName: fileName, in: directory)
        guard saved.byteCount > maximumBytes else {
            progress(1)
            return saved
        }
        let original = saved.fileURL(in: directory.deletingLastPathComponent())
        let compressed = directory.appendingPathComponent(saved.id + "-compressed.mp4")
        do {
            progress(0)
            try await export(original, compressed, progress)
            let compressedBytes = try FileAttachments.size(compressed)
            guard compressedBytes > 0, compressedBytes <= maximumBytes else {
                throw APIError(status: 413, message: "This video is still larger than 250 MiB after compression. Choose a shorter clip.")
            }
            try manager.removeItem(at: original)
            progress(1)
            let name = (saved.fileName as NSString).deletingPathExtension + ".mp4"
            return SavedFile(id: saved.id, fileName: name, filePath: directory.lastPathComponent + "/" + compressed.lastPathComponent, byteCount: compressedBytes)
        } catch {
            try? manager.removeItem(at: compressed)
            saved.preparationError = FileAttachments.explained(error).localizedDescription
            return saved
        }
    }

    static func displaySize(_ url: URL) async -> (width: Int, height: Int)? {
        guard let track = try? await AVURLAsset(url: url).loadTracks(withMediaType: .video).first,
              let (natural, transform) = try? await track.load(.naturalSize, .preferredTransform) else { return nil }
        let shown = natural.applying(transform)
        let width = Int(abs(shown.width).rounded()), height = Int(abs(shown.height).rounded())
        return width > 0 && height > 0 ? (width, height) : nil
    }

    static func exportVideo(_ source: URL, _ output: URL,
                                    progress: @escaping @Sendable (Double) -> Void) async throws {
        let asset = AVURLAsset(url: source)
        let presets = AVAssetExportSession.exportPresets(compatibleWith: asset)
        let preset = presets.contains(AVAssetExportPresetHEVC1920x1080)
            ? AVAssetExportPresetHEVC1920x1080 : AVAssetExportPreset1920x1080
        guard let session = AVAssetExportSession(asset: asset, presetName: preset) else {
            throw APIError(status: 0, message: "This video cannot be compressed. Choose another clip.")
        }
        let states = session.states(updateInterval: 0.25)
        let monitor = Task {
            for await state in states {
                if Task.isCancelled { break }
                if case .exporting(let value) = state { progress(value.fractionCompleted) }
            }
        }
        defer { monitor.cancel() }
        try await session.export(to: output, as: .mp4)
    }
}
