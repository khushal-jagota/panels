import AVKit
import QuickLook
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

/// A file of a message that is no picture or film.
struct ConversationFileTile: View {
    let piece: ConversationBody.Piece
    let conversationID: String?
    @Environment(AppStore.self) private var store
    @State private var original: ConversationMediaFile?
    @State private var error: String?
    @State private var readLost = false
    @State private var showing = false
    @State private var loaded = false
    @State private var attemptedIdentity: String?
    private var name: String { piece.fileName ?? "File" }
    private var opening: FileOpening { .chat(piece.fileName ?? "", image: false, video: piece.isVideo) }
    private var url: URL? { try? fileURL() }
    private var requestIdentity: String { "\(store.baseURL)|\(url?.absoluteString ?? name)" }

    private func fileURL() throws -> URL {
        guard let conversationID, let id = piece.storedFileId else { throw APIError(status: 0, message: "This attachment is unavailable.") }
        return try store.client.conversationFileURL(conversationID, storedFileID: id)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Button { showing = true } label: {
                Label(name, systemImage: "doc").font(ConversationTypography.body)
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            }
            .buttonStyle(.plain).disabled(original == nil && opening != .unsupportedMedia)
            .accessibilityLabel("Open \(name)").accessibilityIdentifier("conversation-file")
            if let error = shownError {
                HStack(alignment: .firstTextBaseline) {
                    Text(error).foregroundStyle(PanelsTheme.muted)
                    Button("Try again") { Task { await load() } }
                }.conversationMetadata()
            }
        }
        .task(id: "\(requestIdentity)|\(loaded ? 0 : store.connectionSession)") { await load() }
        .fullScreenCover(isPresented: $showing) {
            ConversationMediaViewer(name: name, opening: opening, page: FileOpening.sealedPage(url, name: name)) { arriving in
                if let original { return original }
                return try await store.client.chatFilePreview(fileURL(), fileName: piece.fileName, arriving: arriving)
            }
        }
    }

    /// While the connection is down the banner gives the reason, and the task reads again on return.
    private var shownError: String? { readLost && !store.followsChanges ? nil : error }

    private func load() async {
        guard !Task.isCancelled else { return }
        let identity = requestIdentity
        if attemptedIdentity != identity {
            original = nil; error = nil; showing = false; loaded = false
            attemptedIdentity = identity
        }
        guard original == nil, opening != .unsupportedMedia else { return }
        error = nil
        do {
            let file = try await store.client.chatFilePreview(fileURL(), fileName: piece.fileName)
            try Task.checkCancellation()
            guard identity == attemptedIdentity else { return }
            original = file; loaded = true
        } catch {
            guard !Task.isCancelled, identity == attemptedIdentity else { return }
            let failure = ServerReadFailure(error)
            readLost = failure.cannotReach
            self.error = failure.note ?? "This attachment could not load."
        }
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
    private var answersGo: AnswersGo? {
        AnswersGo(dock, file: .attachment(ConversationFileLink(url, baseURL: store.baseURL, label: name)), session: reviewSession, store: store)
    }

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
