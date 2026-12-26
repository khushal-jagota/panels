import AVKit
import QuickLook
import ImageIO
import SwiftUI
import UIKit

enum ConversationTypography {
    static let body = Font.subheadline
    static var metadataFont: UIFont {
        UIFontMetrics(forTextStyle: .footnote).scaledFont(for: .systemFont(ofSize: PanelsTheme.Item.metaSize))
    }
}
extension View {
    func conversationMetadata() -> some View {
        panelsScaledFont(size: PanelsTheme.Item.metaSize, relativeTo: .footnote)
    }
}

/// One cache per AppStore. A row reads synchronously before its first task starts.
/// Keep only the decoded image after delivery, never a temporary original file.
@MainActor final class ChatPreviews: NSObject {
    struct Preview {
        let image: UIImage?
        var original: ConversationMediaFile?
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
        // A missing file can retry indefinitely, so the request must stop when its last row
        // leaves.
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

/// The box's size is fixed before the picture loads, so rows never move.
struct ConversationMediaTile: View {
    enum Source {
        case attached(ConversationBody.Piece, conversationID: String?, sent: ConversationSend.Piece? = nil)
        case link(ConversationFileLink, ConversationItem.LinkedMedia?)
        case folder(ArtifactTarget)
    }

    let source: Source
    var nearbyOnly = false
    /// A link keeps the proportions it first had, so a late answer cannot resize a visible message.
    @State private var firstShape: ConversationItem.LinkedMedia?

    init(_ source: Source, nearbyOnly: Bool = false) {
        self.source = source
        self.nearbyOnly = nearbyOnly
        if case .link(_, let media) = source { _firstShape = State(initialValue: media) }
    }

    var body: some View {
        if let item = ConversationMediaItem(source, firstShape: firstShape) {
            if item.kind == .file {
                ConversationMediaLoad(item: item)
            } else {
                ConversationMediaBox(piece: item.box) {
                    if nearbyOnly { FocusSlice { ConversationMediaLoad(item: item) } }
                    else { ConversationMediaLoad(item: item) }
                }
                .clipShape(RoundedRectangle(cornerRadius: 10))
            }
        } else {
            ConversationMediaBox { RingSpinner(size: .compact) }
        }
    }
}

private struct ConversationMediaItem {
    enum Kind { case image, video, file }
    let kind: Kind
    var opening: FileOpening { folder?.kind ?? .chat(name, image: kind == .image, video: kind == .video) }
    let name: String
    let fileName: String?
    let box: ConversationBody.Piece?
    let sent: ConversationSend.Piece?
    let folder: ArtifactTarget?
    let url: (APIClient) throws -> URL

    init?(_ source: ConversationMediaTile.Source, firstShape: ConversationItem.LinkedMedia?) {
        switch source {
        case .attached(let piece, let conversationID, let sent):
            self = .stored(piece, conversationID: conversationID, sent: sent)
        case .link(let file, let media):
            guard let media, let piece = file.piece(.init(kind: media.kind, width: firstShape?.width, height: firstShape?.height)) else { return nil }
            self = .stored(piece, conversationID: file.conversation, sent: nil)
        case .folder(let target):
            self.init(kind: ArtifactInlineMedia.isVideo(target) ? .video : .image, name: target.title, fileName: target.path,
                      box: nil, sent: nil, folder: target, url: { try $0.artifactURL(target) })
        }
    }

    private init(kind: Kind, name: String, fileName: String?, box: ConversationBody.Piece?, sent: ConversationSend.Piece?,
                 folder: ArtifactTarget?, url: @escaping (APIClient) throws -> URL) {
        self.kind = kind; self.name = name; self.fileName = fileName; self.box = box
        self.sent = sent; self.folder = folder; self.url = url
    }

    private static func stored(_ piece: ConversationBody.Piece, conversationID: String?, sent: ConversationSend.Piece?) -> Self {
        let opening = FileOpening.chat(piece.fileName ?? "", image: piece.isImage, video: piece.isVideo)
        let kind: Kind = opening == .video ? .video : opening == .image ? .image : .file
        return .init(kind: kind, name: piece.fileName ?? (piece.piece == "image" ? "Image" : "File"), fileName: piece.fileName,
                     box: piece, sent: sent, folder: nil) { client in
            guard let conversationID, let id = piece.storedFileId else { throw APIError(status: 0, message: "This attachment is unavailable.") }
            return try client.conversationFileURL(conversationID, storedFileID: id)
        }
    }
}

private struct ConversationMediaLoad: View {
    let item: ConversationMediaItem
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    @State private var original: ConversationMediaFile?
    @State private var thumbnail: UIImage?
    @State private var error: String?
    @State private var readLost = false
    @State private var showing = false
    @State private var loaded = false
    @State private var attemptedIdentity: String?
    private var url: URL? { try? item.url(store.client) }
    private var requestIdentity: String { "\(store.baseURL)|\(url?.absoluteString ?? item.name)" }
    private var cached: UIImage? { item.kind == .file ? nil : store.chatPreviews.image(for: url) }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button {
                if item.kind == .image, item.folder != nil, let url { openURL(url) } else { showing = true }
            } label: {
                if item.kind == .file {
                    Label(item.name, systemImage: "doc").font(ConversationTypography.body)
                        .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                } else {
                    ZStack {
                        RoundedRectangle(cornerRadius: 10).fill(PanelsTheme.chip)
                        if let thumbnail = cached ?? (attemptedIdentity == requestIdentity ? thumbnail : nil) {
                            Image(uiImage: thumbnail).resizable().scaledToFit()
                        } else if error == nil { RingSpinner(size: .compact) }
                        else { Image(systemName: item.kind == .video ? "video" : "photo").foregroundStyle(PanelsTheme.faint) }
                        if item.kind == .video {
                            Image(systemName: "play.fill").foregroundStyle(.white).padding(14).background(.black.opacity(0.65), in: Circle())
                        }
                    }
                }
            }
            .buttonStyle(.plain).disabled(original == nil && item.opening != .unsupportedMedia && (item.kind == .file || url == nil))
            .accessibilityLabel(item.kind == .video ? "Play \(item.name)" : item.kind == .image ? "Open \(item.name) full screen" : "Open \(item.name)")
            .accessibilityIdentifier(item.kind == .video ? "conversation-video" : item.kind == .image ? "conversation-image" : "conversation-file")
            if item.kind == .file, let error = shownError {
                HStack(alignment: .firstTextBaseline) {
                    Text(error).foregroundStyle(PanelsTheme.muted)
                    Button("Try again") { Task { await load() } }
                }.conversationMetadata()
            }
        }
        .overlay {
            if item.kind != .file, let error = shownError {
                RowLoadError(message: error) { await load() }
                    .padding(.horizontal, 8).background(PanelsTheme.chip)
            }
        }
        .task(id: "\(requestIdentity)|\(loaded ? 0 : store.connectionSession)") { await load() }
        .fullScreenCover(isPresented: $showing) {
            ConversationMediaViewer(name: item.name, opening: item.opening, page: item.kind == .file ? FileOpening.sealedPage(url, name: item.name) : nil) { arriving in
                if let original { return original }
                if item.kind != .file {
                    return try await store.client.downloadChatOriginal(item.url(store.client), fileName: item.fileName, arriving: arriving)
                }
                return try await store.client.chatFilePreview(item.url(store.client), fileName: item.fileName, arriving: arriving)
            }
        }
    }

    /// While the connection is down the banner gives the reason, and the task reads again on return.
    private var shownError: String? { readLost && !store.followsChanges ? nil : error }

    private func load() async {
        guard !Task.isCancelled else { return }
        let identity = requestIdentity
        if attemptedIdentity != identity {
            original = nil; thumbnail = nil; error = nil; showing = false; loaded = false
            attemptedIdentity = identity
        }
        guard original == nil, item.opening != .unsupportedMedia else { return }
        error = nil
        let client = store.client
        do {
            if thumbnail == nil, cached == nil, let sent = item.sent {
                let sentThumbnail = await Task.detached(priority: .userInitiated) {
                    guard let data = sent.photoData else { return nil as UIImage? }
                    return Self.imageThumbnail(data: data)
                }.value
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                thumbnail = sentThumbnail
            }
            let url = try item.url(client)
            if item.kind == .file {
                let file = try await client.chatFilePreview(url, fileName: item.fileName)
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                original = file
            } else {
                let result = try await store.chatPreviews.load(url, client: client) {
                    try await readOriginal(url, client: client, identity: identity)
                }
                try Task.checkCancellation()
                guard identity == attemptedIdentity else { return }
                thumbnail = result.image ?? thumbnail
                original = result.original ?? original
            }
            loaded = true
        } catch {
            guard !Task.isCancelled, identity == attemptedIdentity else { return }
            // The server no longer has this file: its answer replaces the copy.
            if (error as? APIError)?.status == 404 { thumbnail = nil; original = nil }
            if item.folder == nil || thumbnail == nil {
                let failure = ServerReadFailure(error)
                readLost = failure.cannotReach
                self.error = failure.note ?? "This attachment could not load."
            }
        }
    }

    private func readOriginal(_ url: URL, client: APIClient, identity: String) async throws -> ChatPreviews.Preview {
        guard let target = item.folder else {
            return try await preview(of: client.downloadChatOriginal(url, fileName: item.fileName))
        }
        var latest: ChatPreviews.Preview?
        try await loadArtifact(target, client: client, shown: nil) { document in
            let drawn = try await preview(of: ConversationMediaFile(url: document.localURL, owned: false))
            latest = drawn
            if identity == attemptedIdentity { thumbnail = drawn.image ?? thumbnail; original = drawn.original }
        }
        guard let latest else { throw APIError(status: 0, message: "This file could not load.") }
        return latest
    }

    private func preview(of file: ConversationMediaFile) async throws -> ChatPreviews.Preview {
        let video = item.kind == .video
        if video {
            guard try await AVURLAsset(url: file.url).load(.isPlayable) else { throw APIError(status: 0, message: "This video could not be opened.") }
        }
        let image = await Task.detached(priority: .userInitiated) {
            if !video, let data = try? Data(contentsOf: file.url) { return Self.imageThumbnail(data: data) }
            if video {
                let generator = AVAssetImageGenerator(asset: AVURLAsset(url: file.url))
                generator.appliesPreferredTrackTransform = true
                generator.maximumSize = CGSize(width: 900, height: 900)
                if let frame = try? generator.copyCGImage(at: .zero, actualTime: nil) { return UIImage(cgImage: frame) }
            }
            return nil as UIImage?
        }.value
        try Task.checkCancellation()
        if !video, image == nil { throw APIError(status: 0, message: "This image could not be opened.") }
        return .init(image: image, original: file)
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


struct ConversationMediaBox: Layout {
    var piece: ConversationBody.Piece? = nil
    var limit = ConversationBody.Piece.mediaBoxMaximumHeight
    /// The box takes this shape at its full width, up to the limit.
    var shape: CGSize? = nil
    func height(width: CGFloat) -> CGFloat {
        if let shape { return min(limit, width * shape.height / shape.width) }
        return piece?.mediaBoxHeight(width: width) ?? limit
    }
    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        if let boxWidth = proposal.width, boxWidth.isFinite {
            return CGSize(width: boxWidth, height: height(width: boxWidth))
        }
        guard let piece, let width = piece.width, let height = piece.height, width > 0, height > 0 else { return CGSize(width: 320, height: limit) }
        let natural = min(320, limit * Double(width) / Double(height))
        return CGSize(width: natural, height: piece.mediaBoxHeight(width: natural))
    }
    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for subview in subviews { subview.place(at: CGPoint(x: bounds.midX, y: bounds.midY), anchor: .center, proposal: ProposedViewSize(bounds.size)) }
    }
}

/// An HTML file of a message. The home puts it in a frame with no login, so it cannot reach Regular Staff.
private struct SealedAttachment: View {
    let url: URL
    let name: String
    /// Without a page the viewer shows the text of the file.
    let failed: () -> Void
    let close: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.openURL) private var openURL
    @Environment(\.artifactDock) private var dock
    @Environment(ReviewSession.self) private var reviewSession: ReviewSession?
    @State private var browser = ArtifactBrowser()
    @State private var reloads = 0
    @State private var answersPage: String?
    @State private var missesPage = false
    @State private var linkToOpen: URL?
    private var answersGo: AnswersGo? { AnswersGo(dock, session: reviewSession, server: LocalStore.server(store.baseURL)) }

    var body: some View {
        VStack(spacing: 0) {
            ArtifactWebView(url: url, baseURL: store.baseURL, browser: browser, reloadSignal: reloads, failed: { _ in }, arriving: { answersPage = nil }, textReady: {}, ready: {},
                            reload: { reloads += 1 }, navigated: { _ in }, openExternal: { UIApplication.shared.open($0) }, edgeSwipe: {},
                            pageFailed: { _ in failed() }, processEnded: failed,
                            heard: { message, page in
                                guard let answersGo else { return nil }
                                answersPage = page.path
                                return KeptAnswers.shared.hear(message, in: answersGo.scope, page: page.path, name: name)
                            }, needsSeal: true, pressed: { link in
                                switch SealedPage.panelsPage(of: link, home: store.baseURL) {
                                case .opens(let url): close(); openURL(url)
                                case .onlyOnTheWeb: missesPage = true
                                case nil: break
                                }
                            }, asksToOpen: { linkToOpen = $0 })
                .missingPage($missesPage)
                .asksToOpen($linkToOpen) { UIApplication.shared.open($0) }
            if let answersPage, case .agent(let owner, let scope)? = answersGo {
                AnswersBar(scope: scope, page: answersPage, owner: owner)
            }
        }
    }
}

struct ConversationMediaViewer: View {
    let name: String
    let opening: FileOpening
    /// The address of an HTML file, which opens as a sealed page.
    var page: URL? = nil
    @Environment(AppStore.self) private var store
    @State private var pageRefused = false
    let load: (_ arriving: @escaping DownloadArrival.Report) async throws -> ConversationMediaFile
    @Environment(\.dismiss) private var dismiss
    @State private var document: ConversationMediaFile?
    @State private var image: UIImage?
    @State private var player: AVPlayer?
    @State private var wait = FileWait()
    @State private var sharing: ConversationMediaFile?
    @State private var preparingShare = false
    @State private var shareError: String?
    private var shown: Bool { document != nil }

    var body: some View {
        NavigationStack {
            Group {
                if let image { ArtifactImageView(image: image).accessibilityLabel(name) }
                else if let player { VideoPlayer(player: player).onDisappear { player.pause() } }
                else if let page, document != nil, !pageRefused {
                    SealedAttachment(url: page, name: name, failed: { pageRefused = true }, close: { dismiss() })
                } else if let document {
                    if let text = document.text {
                        VStack {
                            if opening.savedChatFile(document.url) == .markdown { ArtifactMarkdownView(source: text, baseURL: store.baseURL) }
                            else { FileSourceView(text: text) }
                            if document.fullDownload != nil { Text("Preview limited to 256 KB. Share exports the whole file.").font(.footnote) }
                        }
                    } else if opening.savedChatFile(document.url) == .pdf {
                        ArtifactPDFView(url: document.url)
                    } else {
                        if opening.savedChatFile(document.url).offersQuickLook, QLPreviewController.canPreview(document.url as NSURL) {
                            ArtifactSystemPreview(url: document.url, owner: document)
                        } else { ShareLink("Share file", item: document.url) }
                    }
                }
                else { Color.clear }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .fileWait($wait, place: shown ? nil : wait.place, name: name) { wait.readAgain() }
            .modifier(ServerConnectionBannerInset())
            .background(PanelsTheme.surface)
            .navigationTitle(name).navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItemGroup(placement: .topBarTrailing) {
                    if let document, document.text != nil || opening.savedChatFile(document.url) == .pdf {
                        Button("Share", systemImage: "square.and.arrow.up") { Task { await share(document) } }
                            .disabled(preparingShare)
                    }
                    Button("Done") { dismiss() }.accessibilityIdentifier("conversation-media-close")
                }
            }
            .sheet(isPresented: Binding(get: { sharing != nil }, set: { if !$0 { sharing = nil } })) {
                if let sharing { ArtifactURLShareSheet(url: sharing.url) }
            }
            .alert("Couldn’t share file", isPresented: Binding(get: { shareError != nil }, set: { if !$0 { shareError = nil } })) {
                Button("OK") { shareError = nil }
            } message: { Text(shareError ?? "") }
        }
        .task(id: wait.read) {
            guard !shown else { return }
            wait.start()
            do {
                let original = try await load { [number = wait.load] in wait.answer(load: number) }
                try Task.checkCancellation()
                if opening == .image {
                    let loaded = await Task.detached(priority: .userInitiated) { UIImage(contentsOfFile: original.url.path) }.value
                    try Task.checkCancellation()
                    image = loaded
                } else if opening == .video {
                    let asset = AVURLAsset(url: original.url)
                    if (try? await asset.load(.isPlayable)) == true {
                        try Task.checkCancellation()
                        player = AVPlayer(playerItem: AVPlayerItem(asset: asset))
                        player?.play()
                    }
                }
                try Task.checkCancellation()
                document = original
            } catch {
                if !Task.isCancelled { wait.fail(error) }
            }
        }
    }

    private func share(_ file: ConversationMediaFile) async {
        preparingShare = true
        defer { preparingShare = false }
        do {
            if let url = file.fullDownload {
                sharing = try await store.client.downloadChatOriginal(url, fileName: file.url.lastPathComponent)
            } else { sharing = file }
        } catch { shareError = ServerActionFailure.readMessage(error) }
    }
}
