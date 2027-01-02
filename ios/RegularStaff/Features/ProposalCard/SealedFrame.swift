import Observation
import SwiftUI
import WebKit

@MainActor @Observable final class SealedFrame {
    /// `standard`: a closed design cannot run, and the standard look stands in its place.
    enum Phase { case loading, running, standard, stopped(String) }

    private(set) var phase = Phase.loading
    private(set) var webView: WKWebView?
    private(set) var height: Double?
    /// False while a part has no height yet.
    private(set) var isShown: Bool { didSet { if isShown, !oldValue { onShown?() } } }
    @ObservationIgnored var onShown: (() -> Void)?
    /// It stays true at the height of the cut, because a page can measure its own window.
    private var isTall = false
    var isWhole = false
    private(set) var takesDrag: Bool?
    private(set) var isClosed = false
    private(set) var leftOut: SealedPage.LeftOut?
    /// The modes that the page was last read for.
    @ObservationIgnored private var access: AgentsAskFirst?
    private(set) var attempt = 0
    /// Values and not closures, because a closure of a view holds this frame, and then its HTML never ends.
    @ObservationIgnored var isFull: Binding<Bool>?
    @ObservationIgnored var openURL: OpenURLAction?
    /// Only a proposal that waits for a decision has somewhere to send answers.
    @ObservationIgnored var answersScope: AnswersScope?
    @ObservationIgnored var answersName = ""
    /// The buttons that this HTML draws.
    @ObservationIgnored var presses: ActionPresses?
    @ObservationIgnored var loadsAtOnce = 1

    /// A live page in a chat: a press on its button can send, or it needs a button that sends.
    enum AnswersKind: String { case press, form, review }
    private var reviewing = false
    var offersForm: Bool { answersKind == .form || (answersKind == .review && reviewing) }
    @ObservationIgnored var onReview: (() -> Void)?
    private(set) var answersKind: AnswersKind?
    /// What was sent from the page. Its forms show it and take no other answer.
    var lockedAnswers: [PageAnswers.Field]? {
        didSet {
            guard oldValue != lockedAnswers else { return }
            if lockedAnswers != nil {
                #if os(iOS)
                (webView as? SealedWebView)?.showMicrophones([], api: APIClient(baseURL: home))
                #endif
                lock()
            }
            else { webView?.callAsyncJavaScript("regularStaffLock(null, false)", in: nil, in: Self.world) }
        }
    }
    /// A direct press on a button of a question. It and the new answer of the page come on two ways, in any order.
    @ObservationIgnored private var pressed: (answer: PageAnswers.Press, at: ContinuousClock.Instant)?
    @ObservationIgnored private var changed: ContinuousClock.Instant?
    @ObservationIgnored var onAnswers: (() -> Void)?

    /// Off the screen. The page is out of the window, where WebKit stops it, and it keeps its state.
    private(set) var isAsleep = false
    private(set) var wakes = 0

    /// HTML in a part or a text has a limit to its height. A design is the whole card.
    static let partHeight = 640.0
    var isPart: Bool { address != nil }
    /// On a page, tall HTML scrolls in a window of this height and never shows whole.
    var windowHeight: Double?
    var isCut: Bool { isPart && windowHeight == nil && isTall && !isWhole }
    /// The height of its place.
    var placeHeight: Double {
        let whole = !isShown ? expected : isCut ? Self.partHeight : max(height ?? (isPart ? expected : 120), 1)
        return min(whole, windowHeight ?? .infinity)
    }

    @ObservationIgnored private let address: String?
    private var expected: Double
    @ObservationIgnored private var turn: LiveHTMLQueue.Turn?
    @ObservationIgnored private var settling: Task<Void, Never>?
    @ObservationIgnored private var grown: (over: Double, at: ContinuousClock.Instant)?
    @ObservationIgnored private var isWholePage = false
    @ObservationIgnored private let page: SealedPage
    @ObservationIgnored let home: URL
    @ObservationIgnored private let pictures: PictureSet?
    @ObservationIgnored private let door = Door()
    @ObservationIgnored private var theme: SealedPage.Theme?
    @ObservationIgnored private var answered = false
    @ObservationIgnored private var didRestart = false
    @ObservationIgnored private var asksAnswersKind = false
    @ObservationIgnored private var pressing = false
    @ObservationIgnored private var pendingHeight: Double?

    private static let answerSeconds = 8
    private static let askSeconds = 4
    /// No HTML on the card runs in this script world or sees it.
    private static let world = WKContentWorld.world(name: "regular-staff-card")
    private static let pageDoor = "sealedPage"
    fileprivate static let touchDoor = "sealedTouch"
    fileprivate static let fieldDoor = "sealedField"

    /// A part gives its address, and then it loads in its turn. A design gives the pictures that a press in it opens.
    init(page: SealedPage, home: URL, address: String? = nil, windowHeight: Double? = nil, firstHeight: Double = partHeight, pictures: PictureSet? = nil) {
        self.pictures = pictures
        self.page = page; self.home = home; self.address = address; self.windowHeight = windowHeight
        expected = address.flatMap(LiveHTMLHeights.last) ?? firstHeight
        isShown = address == nil
        door.frame = self
    }

    /// HTML that does not answer would run on, so it leaves the card.
    func run(title: String, holds: SealedPage.Holds, theme: SealedPage.Theme, size: Int = 0, read: () async throws -> FiledHTML) async throws {
        var limit = Self.answerSeconds
        if webView == nil {
            guard !isAsleep, case .loading = phase else { return }
            access = PageAccess.shared.heard(LocalStore.server(home))
            defer { if webView == nil { turn = nil } }
            // A page of unknown size can wait for its file, and then the others must not wait for it.
            let known = isPart && size == 0 ? try await read() : nil
            if isPart { turn = try await LiveHTMLQueue.shared.turn(size: known?.text.utf8.count ?? size, atOnce: loadsAtOnce) }
            let filed = if let known { known } else { try await read() }
            let html = filed.text, isClosed = filed.isClosed
            self.isClosed = isClosed; leftOut = nil
            asksAnswersKind = !isClosed && onAnswers != nil && html.contains("data-answers")
            // A long page needs more time before it can answer.
            limit += html.utf8.count / 1_000_000
            isWholePage = holds == .page && SealedPage.isWholePage(html)
            let document = await page.document(html, title: title, theme: theme, holds: holds == .page && !isWholePage ? .part : holds, isClosed: isClosed, films: filed.films)
            if isPart { try await LiveHTMLQueue.scrollEnds() }
            let view = try await makeView(isClosed: isClosed, films: filed.films)
            try Task.checkCancellation()
            guard !isAsleep else { return }
            self.theme = theme
            answered = false
            webView = view; phase = .running
            view.loadHTMLString(document, baseURL: nil)
        }
        while let view = webView, !isAsleep {
            guard try await hearsAnswer(within: limit) else {
                if webView === view, !isAsleep { stop("did not answer") }
                return
            }
            limit = Self.answerSeconds
            try await Task.sleep(for: .seconds(Self.askSeconds))
            guard webView === view, !isAsleep else { return }
            // The HTML and the relay share one thread, so the relay is silent when the HTML hangs.
            answered = false
            view.callAsyncJavaScript("return true", in: nil, in: Self.world) { [weak self, weak view] _ in
                if let self, view === self.webView { answered = true }
            }
        }
    }

    /// Counted in steps, because the time that the app sleeps does not count.
    private func hearsAnswer(within limit: Int) async throws -> Bool {
        var seconds = 0
        while !answered {
            if seconds == limit || isAsleep { return false }
            try await Task.sleep(for: .seconds(1))
            #if os(iOS)
            if UIApplication.shared.applicationState != .active { continue }
            #endif
            seconds += 1
        }
        return true
    }

    func sleep() {
        guard !isAsleep, isFull?.wrappedValue != true else { return }
        #if os(iOS)
        (webView as? SealedWebView)?.cancelDictation()
        #endif
        isAsleep = true
        // A page that still loads keeps the turn from the others.
        if isShown { webView?.removeFromSuperview() } else { close() }
    }
    func wake() {
        guard isAsleep else { return }
        isAsleep = false; answered = true; wakes += 1
    }
    /// Frees the memory of the page. It loads again at the same height.
    func close() {
        guard let webView else { return }
        let height = placeHeight
        webView.removeFromSuperview()
        stop("closed")
        expected = height; pressed = nil; changed = nil; phase = .loading
    }

    private func lock() {
        guard let lockedAnswers else { return }
        webView?.callAsyncJavaScript("regularStaffLock(fields, true)", arguments: ["fields": Optional(lockedAnswers).forPage], in: nil, in: Self.world)
    }
    /// Unlocking a refused answer can report the selection again before the press expires.
    func takePressedAnswer(named name: String) -> String? {
        guard let pressed, let changed, max(pressed.at.duration(to: .now), changed.duration(to: .now)) < .seconds(1),
              let answersScope, let address,
              let text = KeptAnswers.shared.answers(answersScope, page: address)?.text(after: pressed.answer, named: name) else { return nil }
        self.pressed = nil
        self.changed = nil
        return text
    }

    func runAgain() { didRestart = false; restart() }
    private func restart() { phase = .loading; attempt += 1 }
    func showStandard() { phase = .standard }

    /// After a change of the modes. The page starts again only when it opens or closes with it.
    func follow(_ now: AgentsAskFirst?, read: () async throws -> FiledHTML) async {
        guard let now, now != access else { return }
        switch phase {
        case .loading, .stopped: return
        case .standard: access = now; restart()
        case .running:
            let shown = webView
            guard let html = try? await read(), !Task.isCancelled, webView === shown else { return }
            access = now
            guard html.isClosed != isClosed else { return }
            stop("closed"); answersKind = nil; reviewing = false; restart()
        }
    }

    func show(_ theme: SealedPage.Theme) {
        guard let webView, theme != self.theme else { return }
        self.theme = theme
        webView.callAsyncJavaScript("regularStaffTheme(css, scheme)", arguments: ["css": theme.css(wholePage: isWholePage), "scheme": theme.scheme], in: nil, in: Self.world)
    }

    /// While the card cuts a page, a drag on the page scrolls the card.
    func hold(_ isHeld: Bool) {
        webView?.callAsyncJavaScript("regularStaffHold(held)", arguments: ["held": isHeld], in: nil, in: Self.world)
    }

    #if os(iOS)
    @ObservationIgnored private var hasPictures = false

    func showPictures(at y: CGFloat) {
        guard hasPictures, let webView, let window = webView.window else { return }
        webView.callAsyncJavaScript(
            "document.querySelector('iframe')?.contentWindow.postMessage({regularStaffWindow:[start,end]}, '*')",
            arguments: ["start": -y, "end": window.bounds.height - y], in: nil, in: Self.world)
    }
    #endif

    func touch(_ down: Bool) {
        pressing = down
        if down {
            takesDrag = nil
        } else if let pendingHeight {
            self.pendingHeight = nil
            fit(pendingHeight)
            // The first tap's measurement can arrive during the second press.
            grown = nil
        }
    }

    private func makeView(isClosed: Bool, films: [String]) async throws -> WKWebView {
        guard let store = WKContentRuleListStore.default(),
              let blocks = try await store.compileContentRuleList(forIdentifier: isClosed ? "closed-page" : "proposal-card-home", encodedContentRuleList: SealedPage.blockList(home: home, isClosed: isClosed, films: films))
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
        if onAnswers != nil {
            content.addUserScript(WKUserScript(source: SealedPage.formWarning, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: Self.world))
        }
        #if os(iOS)
        hasPictures = isPart && films.contains { $0.contains("/page-pictures/") }
        if hasPictures {
            content.addUserScript(WKUserScript(source: SealedPage.picturesInWindow, injectionTime: .atDocumentEnd, forMainFrameOnly: false, in: Self.world))
        }
        content.add(door, contentWorld: Self.world, name: Self.fieldDoor)
        content.addUserScript(WKUserScript(source: SealedPage.fields, injectionTime: .atDocumentStart, forMainFrameOnly: false, in: Self.world))
        configuration.allowsInlineMediaPlayback = true
        let view = SealedWebView(frame: CGRect(x: 0, y: 0, width: 340, height: 120), configuration: configuration)
        #else
        let view = WKWebView(frame: CGRect(x: 0, y: 0, width: 340, height: 120), configuration: configuration)
        #endif
        // A long press on a link would load it for a preview.
        view.allowsLinkPreview = false
        view.navigationDelegate = door
        view.uiDelegate = door
        #if os(iOS)
        view.returnWords = { [weak self] field, words in
            self?.sendVoice(["field": field, "words": words])
        }
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        #endif
        return view
    }

    func sendVoice(_ data: [String: Any]) {
        webView?.callAsyncJavaScript("regularStaffVoice(data)", arguments: ["data": data], in: nil, in: Self.world)
    }

    #if os(iOS)
    fileprivate func hearVoice(_ body: [String: Any], in view: SealedWebView) {
        guard view === webView else { return }
        let api = APIClient(baseURL: home)
        if let boxes = body["boxes"] as? [[String: Double]] {
            if lockedAnswers == nil { view.showMicrophones(boxes, api: api) }
        } else {
            Task { [weak self, weak view] in
                struct Setup: Decodable, Sendable { let configured: Bool }
                let setup: Setup? = try? await api.get("/api/conversation/voice-transcriptions")
                guard let self, let view, view === webView, setup?.configured == true else { return }
                sendVoice(["voiceEnabled": true])
            }
        }
    }
    #endif

    private func stop(_ reason: String) {
        #if os(iOS)
        (webView as? SealedWebView)?.cancelDictation()
        #endif
        webView = nil; height = nil; takesDrag = nil; turn = nil
        isTall = false; isShown = !isPart
        pendingHeight = nil; pressing = false; grown = nil; settling?.cancel()
        phase = .stopped(reason)
    }

    func hear(_ message: SealedPage.Message) {
        switch message {
        case .picture(let at): if let pictures, pictures.pictures.indices.contains(at) { pictures.opened = at }
        case .ready:
            answered = true; settle()
            guard asksAnswersKind else { return }
            webView?.callAsyncJavaScript("return regularStaffAnswersKind()", in: nil, in: Self.world) { [weak self] result in
                guard let self, case .success(let kind) = result else { return }
                answersKind = (kind as? String).flatMap(AnswersKind.init)
            }
        case .press(let answer, let age): pressed = (answer, .now - .milliseconds(age)); onAnswers?()
        case .close: isFull?.wrappedValue = false
        case .leftOut(let part): if isClosed, leftOut != .scripts { leftOut = part }
        case .answers(let answers):
            // Nothing goes to the agent from a press alone, so the person reads the words first.
            if isClosed, onAnswers != nil { answersKind = .form }
            if lockedAnswers != nil { return lock() }
            guard let answersScope else { return }
            let kept = KeptAnswers.shared.hear(answers, in: answersScope, page: address ?? "design", name: answersName)
            guard answers.first else { changed = .now; onAnswers?(); return }
            webView?.callAsyncJavaScript("regularStaffFill(fields, part)", arguments: ["fields": kept.forPage, "part": answers.part.map { $0 as Any } ?? NSNull()], in: nil, in: Self.world)
        // Two quick taps or edits can add the same number of lines.
        case .interaction(let edited):
            grown = nil
            if edited { reviewing = false }
        case .review:
            // Only the private press port can reveal a draft. Send belongs to the composer.
            guard lockedAnswers == nil, answersScope != nil, answersKind == .review || answersKind == .form else { return }
            reviewing = true
            onReview?()
        case .height(let height):
            guard isFull?.wrappedValue != true else { return }
            if isPart {
                let over = height - placeHeight
                // A page as high as its own window and a little more would grow with every answer.
                if over > 0, let grown, abs(over - grown.over) <= 1, grown.at.duration(to: .now) < .milliseconds(500) { return }
                grown = (over, .now)
            }
            if pressing { pendingHeight = height } else { fit(height) }
        case .act(var act):
            // An action button on a closed page asks before it runs.
            if isClosed { act.isDirect = false; act.isClosed = true }
            presses?.press(act)
        case .link(let url):
            isFull?.wrappedValue = false
            openURL?(url)
        }
    }

    /// The page shows once, when it has its height.
    private func settle() {
        guard !isShown else { return }
        settling?.cancel()
        settling = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(150)) } catch { return }
            self?.isShown = true
            self?.turn = nil
        }
    }

    fileprivate func hearTouch(_ takes: Bool) { takesDrag = takes }
    #if os(iOS)
    fileprivate func hearField(_ body: Any) {
        let place = body as? [String: Double]
        (webView as? SealedWebView)?.fieldMoved(to: place.flatMap { place in
            guard let left = place["left"], let top = place["top"], let width = place["width"], let height = place["height"] else { return nil }
            return CGRect(x: left, y: top, width: width, height: height)
        })
    }
    #endif

    private func fit(_ height: Double) {
        var animation: Animation?
        #if os(iOS)
        if isShown, self.height != nil, !UIAccessibility.isReduceMotionEnabled,
           let host = webView?.superview as? ReadingPlaceView, !host.isAboveReader {
            animation = RegularStaffTiming.move.animation
        }
        #endif
        withAnimation(animation) {
            if isPart { isTall = height > Self.partHeight * 1.25 || (isTall && height > Self.partHeight) }
            self.height = height
        }
        if let address { LiveHTMLHeights.keep(address, isTall ? Self.partHeight : height) }
        settle()
    }

    /// iOS ends the page of an app in the background when it needs the memory. HTML that ends its
    /// own page can do so again and again, so it starts by itself only once.
    fileprivate func processEnded() {
        stop("stopped")
        if !didRestart { didRestart = true; restart() }
    }
}

@MainActor private final class Door: NSObject, WKScriptMessageHandler, WKNavigationDelegate, WKUIDelegate {
    weak var frame: SealedFrame?

    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        #if os(iOS)
        if message.frameInfo.isMainFrame, let view = message.webView as? SealedWebView,
           let body = message.body as? [String: Any], let kind = body["kind"] as? String,
           kind == "voiceFields" || kind == "voiceBoxes" {
            frame?.hearVoice(body, in: view)
            return
        }
        if message.name == SealedFrame.fieldDoor { frame?.hearField(message.body); return }
        #endif
        if message.name == SealedFrame.touchDoor { if let takes = message.body as? Bool { frame?.hearTouch(takes) } }
        else if message.frameInfo.isMainFrame, let heard = SealedPage.Message(message.body) { frame?.hear(heard) }
    }
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
        // A new window has no target.
        guard let frame, let target = action.targetFrame, !action.shouldPerformDownload else { return .cancel }
        return SealedPage.mayLoad(action.request.url, inMainFrame: target.isMainFrame, home: frame.home, isClosed: frame.isClosed) ? .allow : .cancel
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
