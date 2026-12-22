import SwiftUI
import QuickLook
import PDFKit
import AVKit

struct ArtifactViewerView: View {
    let owner: ArtifactOwner
    let path: String
    let title: String
    let dock: ArtifactDock
    @State private var conversationID: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var document: ArtifactDocument?
    @State private var htmlURL: URL?
    @State private var currentHTMLURL: URL?
    @State private var playable = false
    @State private var shareURL: URL?
    @State private var shareDocument: ArtifactDocument?
    @State private var isPreparingShare = false
    @State private var shareError: String?
    @State private var image: UIImage?
    @State private var wait = FileWait()
    @State private var isLoading = true
    @State private var sharePresented = false
    @Environment(\.openRoute) private var openRoute
    @State private var loadVersion = 0
    @State private var renderVersion = 0
    @State private var htmlReloadSignal = 0
    /// The text of the page that loads now is in.
    @State private var webReady = false
    /// A page is on screen. A reload keeps it there until the new one draws.
    @State private var pageDrawn = false
    @State private var desktopPreview = false
    /// Serves an HTML page's saved copy, only while the page opened from it offline.
    @State private var pageSource: ArtifactPageSource?
    /// Set once this viewer read the server's file. Until then the next connection reads again.
    @State private var isFresh = false
    /// The server's page failed to load, so the next load builds it again.
    @State private var serverPageFailed = false
    /// The HTML page's own history, which Back, Forward and the edge swipe step through.
    @State private var browser = ArtifactBrowser()
    private var target: ArtifactTarget { .init(owner: owner, path: path, title: title) }
    private var isPage: Bool { target.kind == .html }
    /// The page on screen: the artifact, or where a link in it went, as a browser shows it.
    private var pageURL: URL { currentHTMLURL ?? target.previewURL(baseURL: store.baseURL) }
    private var pageName: String {
        let name = (path as NSString).lastPathComponent
        guard let currentHTMLURL, currentHTMLURL.path != htmlURL?.path else { return name }
        let last = currentHTMLURL.lastPathComponent
        return last.isEmpty || last == "/" ? currentHTMLURL.host ?? name : last
    }

    /// The conversation whose composer sits below, when the dock is a conversation's.
    private var activeConversationOwner: ConversationOwner? {
        if case .conversation(let owner) = dock { return owner }
        return nil
    }

    /// A page on screen says nothing about a reload that fails. Only the ring shows that a slow
    /// one is on its way. A page the server no longer has gives way to the server's answer.
    private var pageWait: FileWait.Place? {
        guard !webReady else { return nil }
        guard pageDrawn else { return wait.place }
        switch wait.place {
        case .ring, .noAnswer: return .ring
        case .notServed: return .notServed
        case nil, .failed, .lost: return nil
        }
    }

    var body: some View {
        ScreenTextEntryScope { textEntry in artifactContent(textEntry: textEntry) }
    }

    private func artifactContent(textEntry: ScreenTextEntryContext) -> some View {
        VStack(spacing: 0) {
            if let htmlURL {
                htmlContent(htmlURL)
            } else if let document {
                content(document)
                    .environment(\.openURL, OpenURLAction { url in follow(url, textEntry: textEntry); return .handled })
            } else { Color.clear }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        // An HTML page has its own wait, below its width control.
        .fileWait($wait, place: document == nil && htmlURL == nil ? wait.place : nil, name: pageName) { reloadPreview() }
        .modifier(ArtifactDockSurface(dock: dock, conversationID: conversationID, textEntry: textEntry))
        .panelsScreen()
        .navigationTitle(pageName)
        .navigationBarTitleDisplayMode(.inline)
        // An HTML page has pages inside it, so Back steps through them before it closes the viewer.
        .navigationBarBackButtonHidden(isPage)
        .toolbar {
            // Read here, where the toolbar is built, so a change rebuilds the menu. The menu's
            // own items are built later and would keep a stale Forward.
            let canGoForward = browser.canGoForward
            if isPage {
                ToolbarItem(placement: .topBarLeading) {
                    Button { back() } label: { Image(systemName: "chevron.backward") }
                        .accessibilityLabel("Back")
                }
            }
            ToolbarItem(placement: .principal) {
                PanelsSelectableText(InlineMarkdown.label(pageName), font: .preferredFont(forTextStyle: .subheadline), color: UIColor(PanelsTheme.text), lineLimit: 1)
            }
            ToolbarItem(placement: .topBarTrailing) {
                ArtifactMenu(isPage: isPage, canGoForward: canGoForward, canRefresh: !isLoading,
                             canShare: (document != nil || htmlURL != nil) && !isPreparingShare,
                             forward: { browser.goForward() }, refresh: { reloadPreview() },
                             openInSafari: { UIApplication.shared.open(pageURL) },
                             copyLink: { UIPasteboard.general.url = pageURL; Haptics.play(.success) },
                             share: { Task { await share() } })
                    .equatable()
            }
        }
        .alert("Couldn’t share artifact", isPresented: Binding(
            get: { shareError != nil }, set: { if !$0 { shareError = nil } }
        )) {
            Button("OK", role: .cancel) { shareError = nil }
        } message: { Text(shareError ?? "").textSelection(.enabled) }
        .sheet(isPresented: $sharePresented) {
            if let shareDocument { ArtifactShareSheet(document: shareDocument).presentationDetents([.medium, .large]) }
            else if let shareURL { ArtifactURLShareSheet(url: shareURL).presentationDetents([.medium, .large]) }
        }
        .task(id: store.baseURL.absoluteString + "|" + String(describing: activeConversationOwner)) {
            guard let activeConversationOwner else { return }
            let generation = store.resources.admissionGeneration
            do {
                let resolved: String?
                switch activeConversationOwner {
                case .ticket(let id): resolved = try await store.resources.read(TicketResources.detail(id)).detail.conversationId
                case .manager(let id): resolved = try await store.resources.read(ManagerResources.detail(id)).manager.conversationId
                case .chief: resolved = try await store.client.chiefConversation().conversationId
                }
                guard !Task.isCancelled, generation == store.resources.admissionGeneration else { return }
                conversationID = resolved
            } catch {
                guard !Task.isCancelled, generation == store.resources.admissionGeneration else { return }
                conversationID = nil
            }
        }
        // A page on its copy goes back to the server's page once the connection is back.
        .onChange(of: store.serverConnection.state) { _, state in
            if state == .connected, pageSource != nil, let remote = try? store.client.artifactURL(target) { showServerPage(remote) }
        }
        // Until the server's file was read, the next connection reads again. A page keeps a load
        // that still runs, in `loadPage`. Another file keeps it through its wait.
        .task(id: "\(target.id)|\(loadVersion)|\(isFresh ? 0 : isPage ? store.connectionSession : wait.read)") { await load() }
    }

    private func htmlContent(_ url: URL) -> some View {
        VStack(spacing: 0) {
            Picker("Preview width", selection: Binding(get: { desktopPreview }, set: { desktopPreview = $0; Haptics.play(.selection) })) {
                Text("Phone width").tag(false)
                Text("Fit desktop").tag(true)
            }.pickerStyle(.segmented).padding(PanelsTheme.Space.md)
                .accessibilityIdentifier("artifact-preview-width")
            ArtifactWebView(url: pageSource?.pageURL ?? url, baseURL: store.baseURL, browser: browser, source: pageSource, desktopPreview: desktopPreview, reloadSignal: htmlReloadSignal, failed: { wait.fail(APIError(status: 0, message: $0)) }, arriving: { wait.answer(load: wait.load) }, textReady: { webReady = true; pageDrawn = true }, ready: { webReady = true; pageDrawn = true; if pageSource == nil { isFresh = true } }, reload: { reloadPreview() }, navigated: { currentHTMLURL = pageSource?.remote($0) ?? $0 }, openExternal: { UIApplication.shared.open($0) }, edgeSwipe: { back() },
                            pageFailed: { pageFailed($0) }, otherFailed: { otherFailed($0) }, processEnded: { pageStopped() }, loaded: { saveCopy(page: $0, files: $1) })
                .id(renderVersion)
                .fileWait($wait, place: pageWait, name: pageName, covers: true) { reloadPreview() }
        }
    }

    @ViewBuilder private func content(_ document: ArtifactDocument) -> some View {
        switch target.kind {
        case .markdown where document.text != nil:
            ArtifactMarkdownView(source: document.text!, baseURL: document.remoteURL).panelsRefreshable { await load() }
        case .text where document.text != nil:
            FileSourceView(text: document.text!).panelsRefreshable { await load() }
        case .image:
            if let image { ArtifactImageView(image: image).id(renderVersion) }
            else { fallback(document) }
        default: fallback(document)
        }
    }
    @ViewBuilder private func fallback(_ document: ArtifactDocument) -> some View {
        if target.kind == .pdf { ArtifactPDFView(url: document.localURL).id(renderVersion) }
        else if playable { ArtifactMediaView(url: document.localURL).id(renderVersion) }
        else if target.kind.offersQuickLook,
                QLPreviewController.canPreview(document.localURL as NSURL) { ArtifactSystemPreview(url: document.localURL, owner: document).id(renderVersion) }
        else {
            ContentUnavailableView {
                Label(document.localURL.lastPathComponent, systemImage: "doc")
            } description: { Text("Share this file to open it in another app.").textSelection(.enabled).quietOnPaper() } actions: {
                Button("Share file") { Task { await share() } }.buttonStyle(.bordered)
            }
        }
    }
    /// Back, and the swipe from the edge: a step back inside the page, or on its first page, close.
    private func back() { if browser.canGoBack { browser.goBack() } else { dismiss() } }
    /// A link in a Markdown or text artifact. A Panels screen opens in the app, on top of
    /// the artifact, so Back returns to it. A Review link, with or without a Ticket, opens Review.
    private func follow(_ url: URL, textEntry: ScreenTextEntryContext) {
        let url = url.absoluteURL, baseURL = store.baseURL
        let pageFile = ArtifactLink.pageFile(url, baseURL: baseURL)
        if pageFile == nil, let screen = ArtifactLink.screen(url, baseURL: baseURL) {
            let route: AppRoute
            switch screen {
            case .ticket(let id): route = .ticket(id)
            case .orchestrator(let id): route = .orchestrator(id)
            case .chief: route = .chief
            case .review:
                // Review is a destination, not a page: it opens as a notification opens it.
                guard let server = NotificationRouting.origin(baseURL.absoluteString) else { UIApplication.shared.open(url); return }
                textEntry.endEditingBeforeNavigation {
                    NotificationController.shared.pendingOpen = NotificationOpen(id: UUID(), serverURL: server, destination: screen)
                }
                return
            }
            textEntry.endEditingBeforeNavigation { openRoute(route) }
        } else if let target = pageFile ?? ArtifactTarget.from(url, baseURL: baseURL) {
            if target.id != self.target.id { textEntry.endEditingBeforeNavigation { openRoute(.artifact(target, dock: dock)) } }
        } else if ArtifactLink.isWeb(url) || ArtifactLink.leavesViewer(url, baseURL: baseURL) { UIApplication.shared.open(url) }
    }
    private func share() async {
        isPreparingShare = true
        defer { isPreparingShare = false }
        do {
            shareDocument = nil; shareURL = nil
            if let currentHTMLURL, currentHTMLURL != htmlURL {
                if currentHTMLURL.query == nil, currentHTMLURL.fragment == nil,
                   let currentTarget = ArtifactTarget.from(currentHTMLURL, baseURL: store.baseURL) {
                    shareDocument = try await store.client.artifactDocument(currentTarget)
                } else { shareURL = currentHTMLURL }
            } else if let document, !document.previewOnly { shareDocument = document }
            else if pageSource != nil, let saved = await store.client.savedArtifactDocument(target) { shareDocument = saved }
            else { shareDocument = try await store.client.artifactDocument(target) }
            sharePresented = true
        } catch {
            shareError = ServerActionFailure.readMessage(error)
            Haptics.play(.error)
        }
    }
    private func reloadPreview() {
        if let htmlURL {
            // A page that never drew has no position to keep, and WebKit cannot reload it.
            if !pageDrawn, pageSource == nil { showServerPage(htmlURL); return }
            wait.start(); serverPageFailed = false; webReady = false; htmlReloadSignal += 1
            // A page on its copy also checks the server, which loads in its place if it changed.
            if pageSource != nil { loadVersion += 1 }
        } else { loadVersion += 1 }
    }
    private func load() async {
        isLoading = true
        defer { isLoading = false }
        do {
            // A page is fresh once the server's page draws, or its copy was checked whole.
            if target.kind == .html { try await loadPage(); return }
            htmlURL = nil; currentHTMLURL = nil
            wait.start()
            try await loadArtifact(target, client: store.client, shown: document, arriving: { [number = wait.load] in wait.answer(load: number) }) { result in
                let image = target.kind == .image ? await Task.detached(priority: .userInitiated) {
                    UIImage(contentsOfFile: result.localURL.path)
                }.value : nil
                let media = target.kind == .audio || target.kind == .video
                let canPlay = media ? (try? await AVURLAsset(url: result.localURL).load(.isPlayable)) : nil
                try Task.checkCancellation()
                playable = canPlay == true
                self.image = image
                document = result; webReady = false; renderVersion += 1
            }
            isFresh = true
        } catch {
            // The server no longer has this artifact: its answer replaces the copy.
            if (error as? APIError)?.status == 404 { document = nil; image = nil; isFresh = false }
            if !Task.isCancelled { wait.fail(error) }
        }
    }
    /// The page loads from the server exactly as before, and its copy is saved beside it.
    /// Only when that load cannot reach the server, or the app already knows it is offline,
    /// does a page with a copy open from it. Back online, the server's page takes over again.
    private func loadPage() async throws {
        document = nil
        let remote = try store.client.artifactURL(target)
        if pageSource != nil {
            if store.serverConnection.isConnected { showServerPage(remote) }
            return
        }
        if store.serverConnection.state == .lost, await openCopy() { return }
        // A server page still loading or already drawn is left alone.
        if htmlURL == remote, !serverPageFailed { return }
        showServerPage(remote)
    }
    private func showServerPage(_ remote: URL) {
        pageSource = nil; serverPageFailed = false; htmlURL = remote; currentHTMLURL = remote
        wait.start(); webReady = false; pageDrawn = false; renderVersion += 1
    }
    /// The artifact's own page did not load. A saved copy takes its place when the server could
    /// not be reached.
    private func pageFailed(_ error: any Error) {
        serverPageFailed = true
        if (error as? APIError)?.status == 404 {
            let server = LocalStore.server(store.baseURL), id = target.id
            Task { await ArtifactCopies.shared.remove(server: server, id: id) }
        }
        let load = wait.load
        Task {
            if ServerReadFailure.isPassing(error), await openCopy() { return }
            // A newer load has its own answer.
            guard wait.load == load else { return }
            // The connection returned while this load ran, and that left the load alone.
            if wait.fail(error) {
                if pageDrawn { webReady = true } else if let htmlURL { showServerPage(htmlURL) }
            }
        }
    }
    /// A link or a download took the place of the load. A page on screen stays, with no ring.
    private func otherFailed(_ error: any Error) {
        if pageDrawn { webReady = true } else { pageFailed(error) }
    }
    /// The system ended the page's process, so nothing is on screen.
    private func pageStopped() {
        serverPageFailed = true; webReady = false; pageDrawn = false
        wait.start(); wait.fail(APIError(status: 0, message: "The preview stopped. Try loading it again."))
    }
    /// Opens the page's saved copy, when there is one. True when it did.
    @discardableResult private func openCopy() async -> Bool {
        guard pageSource == nil, let remote = try? store.client.artifactURL(target),
              let source = ArtifactPageSource(client: store.client, target: target),
              await ArtifactCopies.shared.open(server: LocalStore.server(store.baseURL), id: target.id) != nil,
              pageSource == nil else { return false }
        pageSource = source; htmlURL = remote; currentHTMLURL = remote
        wait.start(); webReady = false; pageDrawn = false; renderVersion += 1
        return true
    }
    /// The server's page finished: save it and the files it loaded, off the main thread.
    private func saveCopy(page: URL, files: [URL]) {
        guard pageSource == nil, let remote = try? store.client.artifactURL(target), page.path == remote.path else { return }
        let client = store.client, target = target
        Task.detached(priority: .utility) { _ = await client.refreshPageCopy(target, files: files) }
    }
}

/// The file's "…" menu. Each live change from the home runs the viewer again, and a menu that
/// redraws while it is open can lose a tap. So it redraws only when an item turns on or off.
private struct ArtifactMenu: View, Equatable {
    let isPage: Bool
    let canGoForward: Bool
    let canRefresh: Bool
    let canShare: Bool
    let forward: () -> Void
    let refresh: () -> Void
    let openInSafari: () -> Void
    let copyLink: () -> Void
    let share: () -> Void

    nonisolated static func == (old: Self, new: Self) -> Bool {
        old.isPage == new.isPage && old.canGoForward == new.canGoForward
            && old.canRefresh == new.canRefresh && old.canShare == new.canShare
    }

    var body: some View {
        Menu {
            if isPage { Button("Forward", systemImage: "chevron.forward", action: forward).disabled(!canGoForward) }
            Button("Refresh", systemImage: "arrow.clockwise", action: refresh).disabled(!canRefresh)
            Button("Open in Safari", systemImage: "safari", action: openInSafari)
            Button("Copy link", systemImage: "link", action: copyLink)
            Button("Share", systemImage: "square.and.arrow.up", action: share).disabled(!canShare)
        } label: { Image(systemName: "ellipsis") }.accessibilityLabel("Artifact actions")
    }
}

struct FileSourceView: View {
    let text: String
    var body: some View {
        ScrollView {
            PanelsSelectableText(text, font: .monospacedSystemFont(ofSize: UIFont.preferredFont(forTextStyle: .footnote).pointSize, weight: .regular), color: UIColor(PanelsTheme.text))
                .frame(maxWidth: .infinity, alignment: .leading).padding(PanelsTheme.Space.lg)
        }
    }
}

struct ArtifactPDFView: UIViewRepresentable {
    let url: URL
    func makeUIView(context: Context) -> PDFView {
        let view = PDFView(); view.autoScales = true; view.displayMode = .singlePageContinuous
        view.backgroundColor = UIColor(PanelsTheme.surface); view.document = PDFDocument(url: url)
        return view
    }
    func updateUIView(_ view: PDFView, context: Context) {}
}
struct ArtifactMediaView: View {
    @State private var player: AVPlayer
    init(url: URL) { _player = State(initialValue: AVPlayer(url: url)) }
    var body: some View { VideoPlayer(player: player).background(.black).onDisappear { player.pause() } }
}

/// The dock below the artifact: the conversation's composer, or the Review card's own controls.
private struct ArtifactDockSurface: ViewModifier {
    let dock: ArtifactDock
    let conversationID: String?
    let textEntry: ScreenTextEntryContext
    @ViewBuilder func body(content: Content) -> some View {
        switch dock {
        case .conversation(let owner): content.conversationNavigation(owner: owner, conversationID: conversationID, textEntry: textEntry, passesKeyboard: false)
        case .ticketProposal(let id, let source):
            content.safeAreaInset(edge: .bottom, spacing: 0) { TicketArtifactDecision(ticketID: id, source: source) }
        case .reviewProposal(let itemID): content.modifier(ReviewArtifactDock(itemID: itemID, isMessage: false))
        case .reviewMessage(let itemID): content.modifier(ReviewArtifactDock(itemID: itemID, isMessage: true))
        }
    }
}
