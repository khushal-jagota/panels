import AVKit
import ImageIO
import SwiftUI
import UIKit
import QuickLook

/// Conversation-only type sizes. Review cards keep their compact presentation.
enum ConversationTypography {
    static let body = Font.subheadline
    static let metadata = Font.footnote
    static let caption = Font.caption2
}

/// One cache per AppStore. A row reads synchronously before its first task starts.
/// Keep only the decoded image after delivery, never a temporary original file.
@MainActor final class ChatPreviews: NSObject {
    struct Preview {
        let image: UIImage?
        var original: ConversationMediaFile?
        var artifact: ArtifactDocument?
    }

    private let images = NSCache<NSURL, UIImage>()
    private struct Request {
        let task: Task<Preview, Error>
        var readers = 0
    }
    private var requests: [URL: Request] = [:]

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

    func image(for url: URL?) -> UIImage? {
        guard let url else { return nil }
        return images.object(forKey: url as NSURL)
    }

    func load(_ url: URL, client: APIClient,
              fallback: @escaping @MainActor () async throws -> Preview) async throws -> Preview {
        try Task.checkCancellation()
        if let image = image(for: url) { return Preview(image: image) }
        let task: Task<Preview, Error>
        if let current = requests[url] {
            task = current.task
        } else {
            task = Task {
                if let data = try? await client.chatMediaPreview(url), let image = UIImage(data: data) {
                    return Preview(image: await image.byPreparingForDisplay() ?? image)
                }
                try Task.checkCancellation()
                return try await fallback()
            }
            requests[url] = Request(task: task)
        }
        requests[url]?.readers += 1
        // A missing file can retry indefinitely. Stop when the last row leaves.
        return try await withTaskCancellationHandler {
            let result = await task.result
            if requests[url]?.task == task {
                requests[url] = nil
                if case .success(let preview) = result, let image = preview.image, let pixels = image.cgImage {
                    images.setObject(image, forKey: url as NSURL, cost: pixels.bytesPerRow * pixels.height)
                }
            }
            try Task.checkCancellation()
            guard !task.isCancelled else { throw CancellationError() }
            return try result.get()
        } onCancel: {
            Task { @MainActor in
                guard self.requests[url]?.task == task else { return }
                self.requests[url]?.readers -= 1
                if self.requests[url]?.readers == 0 {
                    self.requests[url] = nil
                    task.cancel()
                }
            }
        }
    }
}

/// Stored attachments remain typed all the way to this view. A matching outgoing
/// picture stays visible while the server's stored replacement loads.
struct ConversationMediaTile: View {
    let piece: ConversationBody.Piece
    let conversationID: String?
    var localFallback: ConversationSend.Piece? = nil
    @Environment(AppStore.self) private var store
    @State private var document: ConversationMediaFile?
    @State private var thumbnail: UIImage?
    @State private var error: String?
    @State private var showing = false
    @State private var attemptedIdentity: String?
    private var requestIdentity: String { "\(store.baseURL)|\(conversationID ?? "")|\(piece.storedFileId ?? "")" }
    private var originalReady: Bool { media && conversationID != nil && piece.storedFileId != nil }
    private var name: String { piece.fileName ?? (piece.piece == "image" ? "Image" : "File") }
    private var isImage: Bool { piece.piece == "image" || piece.mediaType?.hasPrefix("image/") == true }
    private var isVideo: Bool { piece.mediaType?.hasPrefix("video/") == true }
    private var media: Bool { isImage || isVideo }

    private var cached: UIImage? {
        guard let conversationID, let id = piece.storedFileId else { return nil }
        return store.chatPreviews.image(for: try? store.client.conversationFileURL(conversationID, storedFileID: id))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { showing = true } label: {
                if media {
                    // The box has its final size before the picture loads, so rows never move.
                    ConversationMediaBox(piece: piece) {
                        ZStack {
                            RoundedRectangle(cornerRadius: 10).fill(PanelsTheme.raised)
                            if let thumbnail = cached ?? (attemptedIdentity == requestIdentity ? thumbnail : nil) {
                                Image(uiImage: thumbnail).resizable().scaledToFit()
                            } else if error == nil { RingSpinner(size: .compact) }
                            else { Image(systemName: isVideo ? "video" : "photo").foregroundStyle(PanelsTheme.faint) }
                            if isVideo {
                                Image(systemName: "play.fill").foregroundStyle(.white).padding(14).background(.black.opacity(0.65), in: Circle())
                            }
                        }
                    }
                    .clipShape(RoundedRectangle(cornerRadius: 10))
                } else {
                    Label(name, systemImage: "doc").font(ConversationTypography.body)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
            }
            .buttonStyle(.plain).disabled(document == nil && !originalReady)
            .accessibilityLabel(isVideo ? "Play \(name)" : isImage ? "Open \(name) full screen" : "Open \(name)")
            .accessibilityIdentifier(isVideo ? "conversation-video" : isImage ? "conversation-image" : "conversation-file")
            if !media, let error {
                HStack(alignment: .firstTextBaseline) {
                    Text(error).foregroundStyle(PanelsTheme.muted)
                    Button("Try again") { Task { await load() } }
                }.font(ConversationTypography.metadata)
            }
        }
        .overlay {
            if media, let error {
                RowLoadError(message: error) { await load() }
                    .padding(.horizontal, 8).background(PanelsTheme.raised)
            }
        }
        .task(id: requestIdentity) { await load() }
        .fullScreenCover(isPresented: $showing) {
            ConversationMediaViewer(name: name, isImage: isImage, isVideo: isVideo) {
                if let document { return document }
                return try await self.original()
            }
        }
    }

    private func load() async {
        guard !Task.isCancelled else { return }
        let identity = requestIdentity
        if attemptedIdentity != identity {
            document = nil; thumbnail = nil; error = nil; showing = false
            attemptedIdentity = identity
        }
        guard document == nil else { return }
        error = nil
        let client = store.client
        do {
            if thumbnail == nil, cached == nil, let encoded = localFallback?.data {
                let localThumbnail = await Task.detached(priority: .userInitiated) {
                    guard let data = Data(base64Encoded: encoded) else { return nil as UIImage? }
                    return Self.imageThumbnail(data: data)
                }.value
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                thumbnail = localThumbnail
            }
            guard let conversationID, let id = piece.storedFileId else {
                throw APIError(status: 0, message: "This attachment is unavailable.")
            }
            if media {
                let url = try client.conversationFileURL(conversationID, storedFileID: id)
                let result = try await store.chatPreviews.load(url, client: client) {
                    let original = try await client.downloadChatOriginal(url, fileName: piece.fileName)
                    return try await preview(of: original)
                }
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                thumbnail = result.image ?? thumbnail
                document = result.original
            } else {
                let file = try await original()
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                document = file
            }
        } catch {
            if !Task.isCancelled, identity == attemptedIdentity {
                self.error = ServerReadFailure.note(error) ?? "This attachment could not load. Try again."
            }
        }
    }

    private func preview(of downloaded: ConversationMediaFile) async throws -> ChatPreviews.Preview {
        if isVideo {
            let asset = AVURLAsset(url: downloaded.url)
            guard try await asset.load(.isPlayable) else { throw APIError(status: 0, message: "This video could not be opened.") }
        }
        let video = isVideo, image = isImage
        let preview = await Task.detached(priority: .userInitiated) {
            if image, let data = try? Data(contentsOf: downloaded.url) { return Self.imageThumbnail(data: data) }
            if video {
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: downloaded.url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 900, height: 900)
                if let frame = try? generator.copyCGImage(at: .zero, actualTime: nil) { return UIImage(cgImage: frame) }
            }
            return nil as UIImage?
        }.value
        try Task.checkCancellation()
        if isImage, preview == nil { throw APIError(status: 0, message: "This image could not be opened.") }
        return .init(image: preview, original: downloaded)
    }

    private func original() async throws -> ConversationMediaFile {
        guard let conversationID, let id = piece.storedFileId else {
            throw APIError(status: 0, message: "This attachment is unavailable.")
        }
        return try await store.client.downloadConversationFile(conversationID, storedFileID: id, fileName: piece.fileName)
    }

    nonisolated private static func imageThumbnail(data: Data) -> UIImage? {
        guard let source = CGImageSourceCreateWithData(data as CFData, nil),
              let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [
                kCGImageSourceCreateThumbnailFromImageAlways: true,
                kCGImageSourceCreateThumbnailWithTransform: true,
                kCGImageSourceThumbnailMaxPixelSize: 900
              ] as CFDictionary) else { return nil }
        return UIImage(cgImage: image)
    }
}

/// A picture's or video's box in the chat: the full row width, at the height
/// `mediaBoxHeight` gives. The picture fits inside it.
struct ConversationMediaBox: Layout {
    var piece: ConversationBody.Piece? = nil
    var limit = ConversationBody.Piece.mediaBoxMaximumHeight
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        if let boxWidth = proposal.width, boxWidth.isFinite {
            return CGSize(width: boxWidth, height: piece?.mediaBoxHeight(width: boxWidth) ?? limit)
        }
        // An open width asks for the natural size: the picture at the height limit, no wider
        // than the box drawn for a picture with no size.
        guard let piece, let width = piece.width, let height = piece.height, width > 0, height > 0 else { return CGSize(width: 320, height: limit) }
        let natural = min(320, limit * Double(width) / Double(height))
        return CGSize(width: natural, height: piece.mediaBoxHeight(width: natural))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for subview in subviews { subview.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: ProposedViewSize(bounds.size)) }
    }
}

struct ConversationMediaViewer: View {
    let name: String
    let isImage: Bool
    let isVideo: Bool
    let load: () async throws -> ConversationMediaFile
    @Environment(\.dismiss) private var dismiss
    @State private var document: ConversationMediaFile?
    @State private var image: UIImage?
    @State private var player: AVPlayer?
    @State private var wait = FileWait()
    @State private var retry = 0
    @Environment(AppStore.self) private var store
    private var shown: Bool { image != nil || player != nil || (document != nil && !isImage && !isVideo) }

    var body: some View {
        NavigationStack {
            Group {
                if let image { ArtifactImageView(image: image).accessibilityLabel(name) }
                else if let player { VideoPlayer(player: player).onDisappear { player.pause() } }
                else if let document, !isImage && !isVideo { ConversationFilePreview(url: document.url) }
                else { Color.clear }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .fileWait($wait, place: shown ? nil : wait.place, name: name) { retry += 1 }
            .modifier(ServerConnectionBannerInset())
            .background(PanelsTheme.surface)
            .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { dismiss() }.accessibilityIdentifier("conversation-media-close") } }
        }
        // Until the file is there, the next connection reads again.
        .task(id: "\(retry)|\(store.connectionSession)") {
            guard !shown else { return }
            wait.start()
            do {
                let original = try await load()
                try Task.checkCancellation()
                document = original
                if isImage {
                    let loaded = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: original.url.path) }.value
                    try Task.checkCancellation()
                    guard let loaded else { throw APIError(status: 0, message: "This image could not be opened.") }
                    image = loaded
                } else if isVideo {
                    let asset = AVURLAsset(url: original.url)
                    guard try await asset.load(.isPlayable) else {
                        throw APIError(status: 0, message: "This video could not be opened.")
                    }
                    try Task.checkCancellation()
                    player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
                    player?.play()
                }
            } catch {
                if !Task.isCancelled { wait.fail(error) }
            }
        }
    }
}

private struct ConversationFilePreview: UIViewControllerRepresentable {
    let url: URL
    func makeCoordinator() -> Coordinator { Coordinator(url: url) }
    func makeUIViewController(context: Context) -> QLPreviewController {
        let controller = QLPreviewController()
        controller.dataSource = context.coordinator
        return controller
    }
    func updateUIViewController(_ controller: QLPreviewController, context: Context) {}
    final class Coordinator: NSObject, QLPreviewControllerDataSource {
        let url: URL
        init(url: URL) { self.url = url }
        func numberOfPreviewItems(in controller: QLPreviewController) -> Int { 1 }
        func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> any QLPreviewItem { url as NSURL }
    }
}
