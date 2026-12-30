import SwiftUI
import WebKit

@MainActor @Observable final class ArtifactBrowser {
    private(set) var canGoBack = false
    private(set) var canGoForward = false
    @ObservationIgnored private weak var webView: WKWebView?
    @ObservationIgnored private var observations: [NSKeyValueObservation] = []

    func attach(_ view: WKWebView) {
        webView = view
        canGoBack = view.canGoBack; canGoForward = view.canGoForward
        observations = [
            view.observe(\.canGoBack, options: [.new]) { [weak self] view, _ in
                Task { @MainActor [weak self, weak view] in if let view, view === self?.webView { self?.canGoBack = view.canGoBack } }
            },
            view.observe(\.canGoForward, options: [.new]) { [weak self] view, _ in
                Task { @MainActor [weak self, weak view] in if let view, view === self?.webView { self?.canGoForward = view.canGoForward } }
            },
        ]
    }
    func goBack() { webView?.goBack() }
    func goForward() { webView?.goForward() }
}

struct ArtifactWebView: UIViewRepresentable {
    let url: URL
    let baseURL: URL
    let browser: ArtifactBrowser
    var source: ArtifactPageSource? = nil
    var desktopPreview = false
    var reloadSignal = 0
    let failed: (String) -> Void
    let arriving: () -> Void
    let textReady: () -> Void
    let ready: () -> Void
    let reload: () -> Void
    let navigated: (URL) -> Void
    let openExternal: (URL) -> Void
    /// Hiding the system Back button turns off the system edge swipe, so the page carries its
    /// own.
    let edgeSwipe: () -> Void
    /// Other navigations, such as a followed link, must never report here.
    var pageFailed: (any Error) -> Void = { _ in }
    var otherFailed: (any Error) -> Void = { _ in }
    var processEnded: () -> Void = {}
    var loaded: (URL, [URL]) -> Void = { _, _ in }
    /// A form in the page wants answers. It gives back what was kept for the page.
    var heard: (PageAnswers.Message, URL) -> [PageAnswers.Field]? = { _, _ in nil }
    /// A page from a message must not run with the access of the User. A home from before this has no
    /// seal for it.
    var needsSeal = false
    /// A person pressed a link to Regular Staff in a sealed page.
    var pressed: (SealedPage.Pressed) -> Void = { _ in }
    /// A link to another site in the page of an agent that asks first.
    var asksToOpen: (URL) -> Void = { _ in }

    func makeCoordinator() -> Coordinator { Coordinator(baseURL: baseURL, failed: failed, arriving: arriving, textReady: textReady, ready: ready, reload: reload, navigated: navigated, openExternal: openExternal, edgeSwipe: edgeSwipe, pageFailed: pageFailed, otherFailed: otherFailed, processEnded: processEnded, loaded: loaded, heard: heard, needsSeal: needsSeal, pressed: pressed, asksToOpen: asksToOpen) }
    func makeUIView(context: Context) -> ArtifactWebContainer {
        let configuration = WKWebViewConfiguration()
        configuration.preferences.javaScriptCanOpenWindowsAutomatically = true
        configuration.allowsInlineMediaPlayback = true
        if let source { configuration.setURLSchemeHandler(source, forURLScheme: ArtifactPageSource.scheme) }
        // It runs in the app's own script world, so the page cannot see or call it.
        configuration.userContentController.addUserScript(WKUserScript(
            source: "webkit.messageHandlers.\(Coordinator.textMessage).postMessage(null)",
            injectionTime: .atDocumentEnd, forMainFrameOnly: true, in: .defaultClient))
        configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: Coordinator.textMessage)
        configuration.userContentController.addUserScript(WKUserScript(source: PageAnswers.script, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .page))
        configuration.userContentController.addUserScript(WKUserScript(source: PageAnswers.relay, injectionTime: .atDocumentStart, forMainFrameOnly: true, in: .defaultClient))
        configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: PageAnswers.door)
        if needsSeal {
            configuration.userContentController.addUserScript(WKUserScript(source: SealedPage.fileLinks(home: baseURL), injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
            configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: SealedPage.linkDoor)
        }
        configuration.userContentController.addUserScript(WKUserScript(source: ClosedFileLinks.script, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: .defaultClient))
        configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: ClosedFileLinks.door)
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.navigationDelegate = context.coordinator
        context.coordinator.observeNavigation(in: view)
        view.uiDelegate = context.coordinator
        view.scrollView.alwaysBounceVertical = true
        browser.attach(view)
        let refresh = UIRefreshControl()
        refresh.addTarget(context.coordinator, action: #selector(Coordinator.refresh(_:)), for: .valueChanged)
        view.scrollView.refreshControl = refresh
        let container = ArtifactWebContainer(webView: view)
        let edge = UIScreenEdgePanGestureRecognizer(target: context.coordinator, action: #selector(Coordinator.swipedFromEdge(_:)))
        edge.edges = .left
        edge.delegate = context.coordinator
        container.addGestureRecognizer(edge)
        return container
    }
    func updateUIView(_ container: ArtifactWebContainer, context: Context) {
        container.desktopPreview = desktopPreview
        if context.coordinator.url != url {
            context.coordinator.url = url
            context.coordinator.reloadSignal = reloadSignal
            context.coordinator.pageNavigation = container.webView.load(URLRequest(url: url))
        } else if context.coordinator.reloadSignal != reloadSignal {
            context.coordinator.reloadSignal = reloadSignal
            let view = container.webView
            context.coordinator.pageNavigation = view.url == url ? view.reload() : view.load(URLRequest(url: url))
        }
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate, WKScriptMessageHandler, UIGestureRecognizerDelegate {
        static let textMessage = "panelsTextReady"
        var url: URL?
        let baseURL: URL
        var reloadSignal = 0
        weak var pageNavigation: WKNavigation? { didSet { refusedPage = false } }
        /// The server refused the page, which was reported. WebKit then also reports the load as failed.
        private var refusedPage = false
        weak var mainView: WKWebView?
        private var urlObservation: NSKeyValueObservation?
        func observeNavigation(in view: WKWebView) {
            mainView = view
            urlObservation = view.observe(\.url, options: [.new]) { [weak self] _, change in
                guard let url = change.newValue ?? nil else { return }
                Task { @MainActor [weak self] in self?.navigated(url) }
            }
        }
        private var downloads: [ObjectIdentifier: URL] = [:]
        private weak var hostView: WKWebView?
        let failed: (String) -> Void
        let arriving: () -> Void
        let textReady: () -> Void
        let ready: () -> Void
        let reload: () -> Void
        let navigated: (URL) -> Void
        let openExternal: (URL) -> Void
        let edgeSwipe: () -> Void
        let pageFailed: (any Error) -> Void
        let otherFailed: (any Error) -> Void
        let processEnded: () -> Void
        let loaded: (URL, [URL]) -> Void
        let heard: (PageAnswers.Message, URL) -> [PageAnswers.Field]?
        let needsSeal: Bool
        let pressed: (SealedPage.Pressed) -> Void
        let asksToOpen: (URL) -> Void
        @objc func refresh(_ control: UIRefreshControl) { reload(); control.endRefreshing() }
        @objc func swipedFromEdge(_ gesture: UIScreenEdgePanGestureRecognizer) {
            guard gesture.state == .ended, let view = gesture.view else { return }
            let moved = gesture.translation(in: view), speed = gesture.velocity(in: view)
            guard moved.x > abs(moved.y) else { return }
            if moved.x > 60 || speed.x > 500 { edgeSwipe() }
        }
        /// The edge swipe starts only on a mostly sideways drag at the page's left edge, because
        /// a wide page scrolls sideways first.
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let edge = gestureRecognizer as? UIScreenEdgePanGestureRecognizer, let view = edge.view else { return true }
            let speed = edge.velocity(in: view)
            guard speed.x > abs(speed.y) else { return false }
            guard let scroll = mainView?.scrollView else { return true }
            return scroll.contentOffset.x <= -scroll.adjustedContentInset.left + 1
        }
        func gestureRecognizer(_ gestureRecognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool { true }
        init(baseURL: URL, failed: @escaping (String) -> Void, arriving: @escaping () -> Void, textReady: @escaping () -> Void, ready: @escaping () -> Void, reload: @escaping () -> Void, navigated: @escaping (URL) -> Void, openExternal: @escaping (URL) -> Void, edgeSwipe: @escaping () -> Void,
             pageFailed: @escaping (any Error) -> Void, otherFailed: @escaping (any Error) -> Void, processEnded: @escaping () -> Void, loaded: @escaping (URL, [URL]) -> Void,
             heard: @escaping (PageAnswers.Message, URL) -> [PageAnswers.Field]?, needsSeal: Bool, pressed: @escaping (SealedPage.Pressed) -> Void, asksToOpen: @escaping (URL) -> Void) {
            self.baseURL = baseURL; self.failed = failed; self.arriving = arriving; self.textReady = textReady; self.ready = ready; self.reload = reload; self.navigated = navigated; self.openExternal = openExternal; self.edgeSwipe = edgeSwipe
            self.pageFailed = pageFailed; self.otherFailed = otherFailed; self.processEnded = processEnded; self.loaded = loaded
            self.heard = heard; self.needsSeal = needsSeal; self.pressed = pressed; self.asksToOpen = asksToOpen
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationActionPolicy) -> Void) {
            let route = navigationAction.request.url.map {
                ArtifactLink.route($0, baseURL: baseURL, inPage: navigationAction.targetFrame?.isMainFrame ?? true,
                                   tapped: navigationAction.navigationType == .linkActivated)
            } ?? .stay
            if route != .stay {
                if route == .outside, let url = navigationAction.request.url { openExternal(url) }
                decisionHandler(.cancel)
            } else {
                decisionHandler(navigationAction.shouldPerformDownload ? .download : .allow)
            }
        }
        func webView(_ webView: WKWebView, decidePolicyFor navigationResponse: WKNavigationResponse,
                     decisionHandler: @escaping @MainActor @Sendable (WKNavigationResponsePolicy) -> Void) {
            if navigationResponse.isForMainFrame, let http = navigationResponse.response as? HTTPURLResponse,
               http.statusCode >= 400, http.statusCode != 426, http.url?.path == url?.path {
                refusedPage = true
                decisionHandler(.cancel)
                pageFailed(APIError(status: http.statusCode, message: "Server returned HTTP \(http.statusCode)."))
                return
            }
            if needsSeal, navigationResponse.isForMainFrame,
               (navigationResponse.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Security-Policy")?.hasPrefix("sandbox") != true {
                refusedPage = true
                decisionHandler(.cancel)
                pageFailed(APIError(status: 0, message: "Update Regular Staff on your home first."))
                return
            }
            decisionHandler(navigationResponse.canShowMIMEType ? .allow : .download)
        }
        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            if message.name == SealedPage.linkDoor {
                if case .link(let link)? = SealedPage.Message(message.body) { pressed(link) }
                return
            }
            if message.name == ClosedFileLinks.door {
                guard let url = (message.body as? String).flatMap(URL.init(string:)), ArtifactLink.isWeb(url) else { return }
                switch ArtifactLink.route(url, baseURL: baseURL, inPage: true, tapped: true) {
                case .outside: asksToOpen(url)
                case .stay: message.webView?.load(URLRequest(url: url))
                case .blocked: break
                }
                return
            }
            guard message.name == PageAnswers.door else { textReady(); return }
            guard message.frameInfo.isMainFrame, let view = message.webView, let page = view.url,
                  let answers = (message.body as? [String: Any]).flatMap(PageAnswers.Message.init) else { return }
            let kept = heard(answers, page)
            if answers.first { view.callAsyncJavaScript("panelsFill(fields)", arguments: ["fields": kept.forPage], in: nil, in: .defaultClient) }
        }
        func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
            hostView = webView
            download.delegate = self
        }
        func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
            hostView = webView
            download.delegate = self
        }
        func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                      suggestedFilename: String, completionHandler: @escaping @MainActor @Sendable (URL?) -> Void) {
            let folder = FileManager.default.temporaryDirectory.appendingPathComponent("artifact-download-\(UUID().uuidString)", isDirectory: true)
            do {
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                let destination = folder.appendingPathComponent((suggestedFilename as NSString).lastPathComponent)
                downloads[ObjectIdentifier(download)] = destination
                completionHandler(destination)
            } catch { failed(error.localizedDescription); completionHandler(nil) }
        }
        func downloadDidFinish(_ download: WKDownload) {
            guard let url = downloads.removeValue(forKey: ObjectIdentifier(download)),
                  let hostView, let presenter = presenter(for: hostView) else { return }
            let share = UIActivityViewController(activityItems: [url], applicationActivities: nil)
            share.popoverPresentationController?.sourceView = hostView
            share.completionWithItemsHandler = { _, _, _, _ in try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            presenter.present(share, animated: true)
        }
        func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
            if let url = downloads.removeValue(forKey: ObjectIdentifier(download)) { try? FileManager.default.removeItem(at: url.deletingLastPathComponent()) }
            Haptics.play(.error)
            failed(ServerActionFailure.readMessage(error))
        }
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            guard navigationAction.targetFrame == nil, let url = navigationAction.request.url else { return nil }
            switch ArtifactLink.route(url, baseURL: baseURL, inPage: true, tapped: navigationAction.navigationType == .linkActivated) {
            case .outside: openExternal(url)
            case .stay where ArtifactLink.isWeb(url): webView.load(navigationAction.request)
            case .stay, .blocked: break
            }
            return nil
        }
        private func presenter(for webView: WKWebView) -> UIViewController? {
            var current = webView.window?.rootViewController
            while let presented = current?.presentedViewController { current = presented }
            return current
        }
        func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable () -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(); return }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler() })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
                     initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping @MainActor @Sendable (Bool) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(false); return }
            let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(false) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(true) })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String,
                     defaultText: String?, initiatedByFrame frame: WKFrameInfo,
                     completionHandler: @escaping @MainActor @Sendable (String?) -> Void) {
            guard let presenter = presenter(for: webView) else { completionHandler(nil); return }
            let alert = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
            alert.addTextField { $0.text = defaultText }
            alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in completionHandler(nil) })
            alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in completionHandler(alert.textFields?.first?.text) })
            presenter.present(alert, animated: true)
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            pageFailure(navigation, error)
        }
        private func pageFailure(_ navigation: WKNavigation?, _ error: Error) {
            // A cancelled load gave way to a newer one, which has its own end.
            guard let navigation, (error as NSError).code != NSURLErrorCancelled else { return }
            if refusedPage { refusedPage = false }
            else if navigation === pageNavigation { pageFailed(error) }
            else { otherFailed(error) }
        }
        func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
            pageFailure(navigation, error)
        }
        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) { arriving() }
        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            if webView === mainView, let url = webView.url {
                navigated(url)
                let script = "performance.getEntriesByType('resource').filter(e => !['fetch', 'xmlhttprequest', 'beacon'].includes(e.initiatorType)).map(e => e.name)"
                webView.evaluateJavaScript(script) { [weak self] result, _ in
                    let files = (result as? [String] ?? []).compactMap(URL.init(string:))
                    self?.loaded(url, files)
                }
            }
            ready()
        }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { processEnded() }
    }
}

final class ArtifactWebContainer: UIView {
    let webView: WKWebView
    var desktopPreview = false { didSet { setNeedsLayout() } }
    init(webView: WKWebView) {
        self.webView = webView
        super.init(frame: .zero)
        clipsToBounds = true
        addSubview(webView)
    }
    required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }
    override func layoutSubviews() {
        super.layoutSubviews()
        let width = desktopPreview ? max(bounds.width, 1024) : bounds.width
        let scale = width > 0 ? bounds.width / width : 1
        webView.transform = .identity
        webView.frame = CGRect(x: 0, y: 0, width: width, height: scale > 0 ? bounds.height / scale : bounds.height)
        webView.layer.anchorPoint = CGPoint(x: 0, y: 0)
        webView.layer.position = .zero
        webView.transform = CGAffineTransform(scaleX: scale, y: scale)
    }
}
