import Observation
import SwiftUI
import WebKit

/// HTML of an agent or an author, live in its own web view. `SealedPage` says what it can reach.
@MainActor @Observable final class SealedFrame {
    enum Phase { case loading, running, stopped(String) }

    private(set) var phase = Phase.loading
    private(set) var webView: WKWebView?
    /// Nil until the HTML says it.
    private(set) var height: Double?
    /// Whether the thing under the finger moves sideways. Nil until the HTML says it.
    private(set) var takesDrag: Bool?
    /// Changes when the HTML must run. A view runs it in a task with this id.
    private(set) var attempt = 0
    /// Values and not closures, because a closure of a view holds this frame, and then its HTML never ends.
    @ObservationIgnored var isFull: Binding<Bool>?
    @ObservationIgnored var openURL: OpenURLAction?

    @ObservationIgnored private let page: SealedPage
    @ObservationIgnored fileprivate let home: URL
    @ObservationIgnored private let door = Door()
    @ObservationIgnored private var files: Set<String> = []
    @ObservationIgnored private var theme: SealedPage.Theme?
    @ObservationIgnored private var answered = false
    @ObservationIgnored private var didRestart = false
    @ObservationIgnored private var touched = ContinuousClock.now
    @ObservationIgnored private var shrink: Task<Void, Never>?

    private static let answerSeconds = 8
    private static let askSeconds = 4
    /// No HTML on the card runs in this script world or sees it.
    private static let world = WKContentWorld.world(name: "panels-card")
    private static let pageDoor = "sealedPage"
    fileprivate static let touchDoor = "sealedTouch"

    init(page: SealedPage, home: URL) {
        self.page = page; self.home = home
        door.frame = self
    }

    /// Runs the HTML once. HTML that does not answer would run on, so it leaves the card.
    func run(title: String, holds: SealedPage.Holds, theme: SealedPage.Theme, files: Set<String> = [], read: () async throws -> String) async throws {
        if webView == nil {
            guard case .loading = phase else { return }
            let html = try await read()
            let document = await page.document(html, title: title, theme: theme, holds: holds)
            let view = try await makeView()
            try Task.checkCancellation()
            self.files = files; self.theme = theme
            answered = false
            webView = view; phase = .running
            view.loadHTMLString(document, baseURL: nil)
        }
        while let view = webView {
            guard try await hearsAnswer() else {
                if webView === view { stop("did not answer") }
                return
            }
            try await Task.sleep(for: .seconds(Self.askSeconds))
            guard webView === view else { return }
            // The HTML and the relay share one thread, so the relay is silent when the HTML hangs.
            answered = false
            view.callAsyncJavaScript("return true", in: nil, in: Self.world) { [weak self, weak view] _ in
                if let self, view === self.webView { answered = true }
            }
        }
    }

    /// Counted in steps, because the time that the app sleeps does not count.
    private func hearsAnswer() async throws -> Bool {
        var seconds = 0
        while !answered {
            if seconds == Self.answerSeconds { return false }
            try await Task.sleep(for: .seconds(1))
            #if os(iOS)
            if UIApplication.shared.applicationState != .active { continue }
            #endif
            seconds += 1
        }
        return true
    }

    func runAgain() { didRestart = false; restart() }
    private func restart() { phase = .loading; attempt += 1 }

    func show(_ theme: SealedPage.Theme) {
        guard let webView, theme != self.theme else { return }
        self.theme = theme
        webView.callAsyncJavaScript("panelsTheme(css, scheme)", arguments: ["css": theme.css, "scheme": theme.scheme], in: nil, in: Self.world)
    }

    /// A finger came down, so the last answer is old.
    func touchBegan() { takesDrag = nil; touched = .now }

    private func makeView() async throws -> WKWebView {
        guard let store = WKContentRuleListStore.default(),
              let blocks = try await store.compileContentRuleList(forIdentifier: "proposal-card-home", encodedContentRuleList: SealedPage.blockList(home: home))
        else { throw CocoaError(.featureUnsupported) }
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.mediaTypesRequiringUserActionForPlayback = .all
        let content = configuration.userContentController
        content.add(blocks)
        content.add(door, contentWorld: Self.world, name: Self.pageDoor)
        content.add(door, contentWorld: Self.world, name: Self.touchDoor)
        content.addUserScript(WKUserScript(source: SealedPage.noDirectConnections, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .page))
        content.addUserScript(WKUserScript(source: SealedPage.relay(home: home), injectionTime: .atDocumentStart, forMainFrameOnly: true, in: Self.world))
        content.addUserScript(WKUserScript(source: SealedPage.touches, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: Self.world))
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        #endif
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 340, height: 120), configuration: configuration)
        // A long press on a link would load it for a preview.
        view.allowsLinkPreview = false
        view.navigationDelegate = door
        view.uiDelegate = door
        #if os(iOS)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
        return view
    }

    private func stop(_ reason: String) {
        webView = nil; height = nil; takesDrag = nil
        shrink?.cancel()
        phase = .stopped(reason)
    }

    fileprivate func hear(_ message: SealedPage.Message) {
        switch message {
        case .ready: answered = true
        case .close: isFull?.wrappedValue = false
        case .height(let height): fit(height)
        case .link(let link):
            if let url = SealedPage.target(of: link, home: home, files: files) {
                isFull?.wrappedValue = false
                openURL?(url)
            }
        }
    }

    fileprivate func hearTouch(_ takes: Bool) { takesDrag = takes }

    /// The place grows at once. It gets shorter only when nobody pressed in it for a second, so the
    /// buttons under it do not move into a press.
    private func fit(_ height: Double) {
        shrink?.cancel()
        guard let shown = self.height, height < shown else { self.height = height; return }
        shrink = Task {
            repeat { do { try await Task.sleep(for: .seconds(1)) } catch { return } }
            while touched.duration(to: .now) < .seconds(1)
            self.height = height
        }
    }

    /// iOS ends the page of an app in the background when it needs the memory. HTML that ends its
    /// own page can do so again and again, so it starts by itself only once.
    fileprivate func processEnded() {
        stop("stopped")
        if !didRestart { didRestart = true; restart() }
    }
}

/// What the web view asks the app. The answer to all but the page itself is no.
@MainActor private final class Door: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    weak var frame: SealedFrame?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        if message.name == SealedFrame.touchDoor { if let takes = message.body as? Bool { frame?.hearTouch(takes) } }
        else if message.frameInfo.isMainFrame, let heard = SealedPage.Message(message.body) { frame?.hear(heard) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        // A new window has no target.
        guard let frame, let target = action.targetFrame, !action.shouldPerformDownload else { return .cancel }
        return SealedPage.mayLoad(action.request.url, inMainFrame: target.isMainFrame, home: frame.home) ? .allow : .cancel
    }
    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse) async -> WKNavigationResponsePolicy {
        response.canShowMIMEType ? .allow : .cancel
    }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { frame?.processEnded() }
    func webView(_ webView: WKWebView, decideMediaCapturePermissionsFor origin: WKSecurityOrigin, initiatedBy frame: WKFrameInfo, type: WKMediaCaptureType) async -> WKPermissionDecision { .deny }
    #if os(iOS)
    func webView(_ webView: WKWebView, contextMenuConfigurationFor element: WKContextMenuElementInfo) async -> UIContextMenuConfiguration? { nil }
    #endif
}
