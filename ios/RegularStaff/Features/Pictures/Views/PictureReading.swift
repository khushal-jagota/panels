import AVFoundation
import ImageIO
import UIKit

/// A picture at the size that a strip shows, and its whole size.
struct SmallPicture: @unchecked Sendable {
    let image: UIImage
    let size: CGSize

    /// The home makes its small copy at most 640 pixels on the longest side.
    static func homeCopyFits(_ size: CGSize?) -> Bool {
        guard let size, size.width > 0, size.height > 0 else { return true }
        return (0.4...3).contains(size.width / size.height)
    }

    nonisolated static func read(_ data: Data, scale: CGFloat, isCover: Bool = false) -> Self? {
        CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary).flatMap { read($0, scale, isCover) }
    }
    nonisolated static func read(_ file: URL, scale: CGFloat, comparisonWidth: CGFloat? = nil) -> Self? {
        CGImageSourceCreateWithURL(file as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary).flatMap { read($0, scale, false, comparisonWidth) }
    }
    private nonisolated static func read(_ source: CGImageSource, _ scale: CGFloat, _ isCover: Bool, _ comparisonWidth: CGFloat? = nil) -> Self? {
        guard let size = PictureBox.size(source) else { return nil }
        let cover = max(PictureBox.cover.width / size.width, PictureBox.cover.height / size.height)
        let width = comparisonWidth ?? PictureBox(size).width
        let share = min(1, (isCover ? cover : width / size.width) * scale)
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true,
                                        kCGImageSourceShouldCacheImmediately: true, kCGImageSourceThumbnailMaxPixelSize: max(1, (max(size.width, size.height) * share).rounded(.up))]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary).map { Self(image: UIImage(cgImage: $0), size: size) }
    }

    nonisolated static func frame(of film: URL, scale: CGFloat) async -> Self? {
        let asset = AVURLAsset(url: film), generator = AVAssetImageGenerator(asset: asset)
        generator.appliesPreferredTrackTransform = true
        generator.maximumSize = CGSize(width: PictureBox.uprightHeight * scale, height: PictureBox.uprightHeight * scale)
        guard let track = try? await asset.loadTracks(withMediaType: .video).first,
              let (natural, turn) = try? await track.load(.naturalSize, .preferredTransform),
              let frame = try? await generator.image(at: .zero).image else { return nil }
        let size = CGRect(origin: .zero, size: natural).applying(turn).size
        return Self(image: UIImage(cgImage: frame), size: size)
    }
}

/// One cache per AppStore, for each place that shows a picture among text. It keeps small pictures only,
/// never an original.
@MainActor final class SmallPictures: NSObject {
    private let images = NSCache<NSString, Kept>()
    private final class Kept { let picture: SmallPicture; init(_ picture: SmallPicture) { self.picture = picture } }
    private struct Request {
        let task: Task<SmallPicture, Error>
        var readers = 0
    }
    private var requests: [String: Request] = [:]

    override init() {
        super.init()
        images.totalCostLimit = 48 * 1024 * 1024
        NotificationCenter.default.addObserver(self, selector: #selector(clearImages),
            name: UIApplication.didReceiveMemoryWarningNotification, object: nil)
    }

    @objc private func clearImages() { images.removeAllObjects() }

    func reset() {
        clearImages()
        for request in requests.values { request.task.cancel() }
        requests.removeAll()
    }

    subscript(_ key: String) -> SmallPicture? { images.object(forKey: key as NSString)?.picture }

    func keep(_ picture: SmallPicture, _ key: String) {
        guard let pixels = picture.image.cgImage else { return }
        images.setObject(Kept(picture), forKey: key as NSString, cost: pixels.bytesPerRow * pixels.height)
    }
    func forget(_ key: String) { images.removeObject(forKey: key as NSString) }

    /// Two places that show one picture share its read. The read stops when its last reader leaves,
    /// because a missing file can retry without end.
    func read(_ key: String, _ make: @escaping @Sendable () async throws -> SmallPicture) async throws -> SmallPicture {
        try Task.checkCancellation()
        if let kept = self[key] { return kept }
        let task = requests[key]?.task ?? Task { try await make() }
        if requests[key] == nil { requests[key] = Request(task: task) }
        requests[key]?.readers += 1
        return try await withTaskCancellationHandler {
            let result = await task.result
            if requests[key]?.task == task {
                requests[key] = nil
                if case .success(let picture) = result { keep(picture, key) }
            }
            try Task.checkCancellation()
            guard !task.isCancelled else { throw CancellationError() }
            return try result.get()
        } onCancel: {
            Task { @MainActor in
                guard self.requests[key]?.task == task else { return }
                self.requests[key]?.readers -= 1
                if self.requests[key]?.readers == 0 {
                    self.requests[key] = nil
                    task.cancel()
                }
            }
        }
    }
}

private extension ConversationMediaFile {
    /// The document removes its file when nobody reads it any more.
    convenience init(_ document: ArtifactDocument) { self.init(url: document.localURL, owned: false, owner: document) }
}

extension APIClient {
    /// The address of the original. A picture that still goes out has none.
    func pictureURL(_ picture: StripPicture) throws -> URL {
        switch picture.source {
        case .stored(let conversation, let file, _): return try conversationFileURL(conversation, storedFileID: file)
        case .folder(let target): return try artifactURL(target)
        case .card(let address): return try url(address)
        case .sending: throw APIError(status: 0, message: "This picture is on its way.")
        }
    }

    /// The small copy of the home, or else the original, which the phone makes small.
    func smallPicture(_ picture: StripPicture, scale: CGFloat, isCover: Bool = false) async throws -> SmallPicture {
        let failed = APIError(status: 0, message: picture.isFilm ? "This video could not be opened." : "This image could not be opened.")
        if case .card(let address) = picture.source {
            guard let small = SmallPicture.read(try await cardFiles.picture(address), scale: scale, isCover: isCover) else { throw failed }
            return small
        }
        let url = try pictureURL(picture)
        if SmallPicture.homeCopyFits(picture.size), let data = try? await chatMediaPreview(url), let small = SmallPicture.read(data, scale: scale) { return small }
        try Task.checkCancellation()
        let file = try await pictureFile(picture)
        let small = picture.isFilm ? await SmallPicture.frame(of: file.url, scale: scale) : SmallPicture.read(file.url, scale: scale)
        try Task.checkCancellation()
        guard let small else { throw failed }
        return small
    }

    /// The original. A file that the phone has a copy of opens without a connection too.
    func pictureFile(_ picture: StripPicture, arriving: @escaping DownloadArrival.Report = {}) async throws -> ConversationMediaFile {
        switch picture.source {
        case .card(let address):
            let data = try await cardFiles.picture(address)
            let file = FileManager.default.temporaryDirectory.appendingPathComponent("regular-staff-picture-\(UUID().uuidString)")
                .appendingPathExtension((address as NSString).pathExtension)
            try data.write(to: file)
            return ConversationMediaFile(url: file)
        case .folder(let target):
            let saved = await savedArtifactDocument(target)
            do {
                let document = try await refreshedArtifactDocument(target, shown: saved, arriving: arriving) ?? saved
                if let document { return ConversationMediaFile(document) }
                throw APIError(status: 0, message: "This file could not load.")
            } catch {
                guard let saved, (error as? APIError)?.status != 404, !(error is CancellationError) else { throw error }
                return ConversationMediaFile(saved)
            }
        case .stored, .sending:
            return try await downloadChatOriginal(pictureURL(picture), fileName: picture.fileName ?? picture.name, arriving: arriving)
        }
    }
}
