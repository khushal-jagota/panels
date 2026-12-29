import SwiftUI
import UIKit.UIGestureRecognizerSubclass
import WebKit

struct SealedHTMLView<Instead: View>: View {
    @Bindable var frame: SealedFrame
    let title: String
    /// Names its answers, when the page has no title.
    var answersName: String? = nil
    let holds: SealedPage.Holds
    var files: Set<String> = []
    var size = 0
    @Binding var isFull: Bool
    /// False in a row that another row has replaced. Only one place can hold the web view.
    var isHere = true
    let read: (SealedPage.Theme) async throws -> FiledHTML
    @ViewBuilder let instead: Instead
    /// The web view stands in the full screen until that has closed.
    @State private var inFull = false
    @State private var wait = FileWait()
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @Environment(\.inReviewCard) private var inCard
    @Environment(\.reviewWebTouch) private var webTouch
    @Environment(\.cardStrip) private var inStrip
    @Environment(\.answersScope) private var answersScope
    @Environment(\.pageReply) private var pageReply

    private var access: AgentsAskFirst? { PageAccess.shared.heard(LocalStore.server(frame.home)) }
    private var isStandard: Bool { if case .standard = frame.phase { true } else { false } }
    private var stopped: String? { if case .stopped(let reason) = frame.phase { reason } else { nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if frame.isPart {
                if stopped != nil || hasFailed { failure } else { place }
            } else if isStandard {
                LeftOutLine(leftOut: .scripts)
            } else if let stopped {
                HStack(spacing: 10) {
                    Text("The design \(stopped).").foregroundStyle(PanelsTheme.Web.tertiary)
                    Button("Run it") { frame.runAgain() }.foregroundStyle(PanelsTheme.Web.strong).frame(minHeight: 44)
                }.panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
            } else {
                place
            }
            if stopped != nil || isStandard || (frame.webView == nil && hasFailed) { instead }
        }
        .task(id: "\(frame.attempt)|\(wait.read)|\(frame.wakes)") {
            if frame.isAsleep { return }
            if frame.webView == nil { wait.start() }
            do { try await frame.run(title: title, holds: holds, theme: .init(scheme), files: files, size: size) { try await read(.init(scheme)) } }
            catch is CardDesignSource.StandardLook { frame.showStandard() }
            catch { if !Task.isCancelled { wait.fail(error) } }
        }
        .task(id: access) { await frame.follow(access) { try await read(.init(scheme)) } }
        .asksToOpen(Binding(get: { inFull ? nil : frame.asksToOpen }, set: { frame.asksToOpen = $0 })) { openURL($0) }
        .onAppear {
            frame.isFull = $isFull
            frame.openURL = openURL
            frame.answersName = answersName ?? title
        }
        .onChange(of: answersScope, initial: true) { _, scope in frame.answersScope = scope }
        .onChange(of: frame.isCut && frame.isShown && !inFull) { _, held in frame.hold(held) }
        .onChange(of: scheme) { _, scheme in frame.show(.init(scheme)) }
        .onChange(of: isFull) { _, full in if full { inFull = true } }
        .onChange(of: stopped) { _, stopped in if stopped != nil { isFull = false } }
        .missingPage(missesPage(inFull: false))
        .fullScreenCover(isPresented: $isFull, onDismiss: { inFull = false }) {
            NavigationStack {
                VStack(alignment: .leading, spacing: 8) {
                    if let leftOut = frame.leftOut { LeftOutLine(leftOut: leftOut) }
                    if let web = frame.webView { SealedWebHost(web: web, holds: true, touched: frame.touchBegan) }
                }
                    .padding(.horizontal, 16)
                    .safeAreaInset(edge: .bottom) {
                        if frame.answersKind == .form, answersScope != nil { pageReply }
                    }
                    .background(PanelsTheme.surface)
                    .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { isFull = false } } }
                    .missingPage(missesPage(inFull: true))
            }
            .asksToOpen($frame.asksToOpen) { isFull = false; openURL($0) }
        }
    }

    /// The full screen covers the page, so each of them says it itself.
    private func missesPage(inFull: Bool) -> Binding<Bool> {
        Binding { frame.missesPage && isFull == inFull } set: { if !$0 { frame.missesPage = false } }
    }

    /// In the place of the page, so nothing moves.
    private var failure: some View {
        HStack(spacing: 10) {
            Text("Did not load.").foregroundStyle(PanelsTheme.Web.tertiary)
            Button { if stopped != nil { frame.runAgain() } else { wait.readAgain() } } label: { Text("Try again").underline().frame(minHeight: 44) }
                .buttonStyle(.plain).foregroundStyle(PanelsTheme.Web.strong)
        }
        .panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
        .frame(maxWidth: .infinity).frame(height: frame.placeHeight)
        .background(PanelsTheme.Web.inputHover, in: RoundedRectangle(cornerRadius: 8))
        // It reads the file again when the connection returns.
        .fileWait($wait, place: nil, name: title) { wait.readAgain() }
    }

    private var hasFailed: Bool {
        switch wait.place { case .noAnswer: !frame.isPart; case .failed, .lost, .notServed: true; case nil, .ring: false }
    }

    private var place: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let leftOut = frame.leftOut { LeftOutLine(leftOut: leftOut) }
            page
        }
    }

    private var page: some View {
        Group {
            if let web = frame.webView { SealedWebHost(web: web, holds: !inFull && !frame.isAsleep && isHere, wakes: frame.wakes, height: frame.placeHeight, fades: frame.isCut, isShown: frame.isShown, isWindow: frame.windowHeight != nil, touched: frame.touchBegan) }
            else { Color.clear }
        }
        .opacity(frame.isShown ? 1 : 0)
        .overlay { if !frame.isShown { LiveHTMLSkeleton().accessibilityElement().accessibilityLabel("Loading \(title)") } }
        .frame(height: frame.placeHeight)
        .fileWait($wait, place: frame.webView == nil && !frame.isPart ? wait.place : nil, name: title) { wait.readAgain() }
        .background { if inCard && !inStrip { swipeRegion } }
        .overlay(alignment: .bottom) {
            if frame.isCut && frame.isShown {
                Button("Show all") { frame.isWhole = true }
                    .panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.text)
                    .padding(.horizontal, 14).frame(minHeight: 32).background(PanelsTheme.Web.button, in: Capsule())
                    .padding(6).contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
    }

    private var swipeRegion: some View {
        GeometryReader { proxy in
            Color.clear.preference(key: ReviewSwipeRegions.self, value: [.web(proxy.frame(in: .named("review-card")), answer: webTouch.flatMap { touch in
                frame.takesDrag.map { ReviewSwipe.Answer(touch: touch, ownsSwipe: $0) }
            })])
        }
    }
}

/// Over a closed page that does not show all of itself.
struct LeftOutLine: View {
    let leftOut: SealedPage.LeftOut
    var body: some View {
        Text(leftOut.words).panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.tertiary)
            .fixedSize(horizontal: false, vertical: true).accessibilityIdentifier("page-left-out")
    }
}

extension View {
    /// The page of an agent that asks first can put a text in an address. So the person sees the whole address before it opens.
    func asksToOpen(_ link: Binding<URL?>, open: @escaping (URL) -> Void) -> some View {
        alert("Open \(link.wrappedValue?.host(percentEncoded: true) ?? "this link")?",
              isPresented: Binding(get: { link.wrappedValue != nil }, set: { if !$0 { link.wrappedValue = nil } }), presenting: link.wrappedValue) { url in
            Button("Open") { open(url) }
            Button("Cancel", role: .cancel) {}
        } message: { Text(OutsideLink.shown($0)) }
    }
}

struct LiveHTMLSkeleton: View {
    var body: some View {
        GeometryReader { proxy in
            VStack(alignment: .leading, spacing: 14) {
                ForEach(Array([0.38, 0.92, 0.84, 0.88, 0.56].enumerated()), id: \.offset) { index, width in
                    RoundedRectangle(cornerRadius: 4).fill(PanelsTheme.Web.border)
                        .frame(width: max(proxy.size.width - 40, 0) * width, height: index == 0 ? 16 : 12).padding(.bottom, index == 0 ? 6 : 0)
                }
            }.padding(20)
        }
        .clipped().background(PanelsTheme.Web.inputHover, in: RoundedRectangle(cornerRadius: 8))
    }
}

extension View {
    func missingPage(_ shows: Binding<Bool>) -> some View {
        alert("This link opens only on the web and on the Mac.", isPresented: shows) { Button("OK", role: .cancel) {} }
    }
}

extension EnvironmentValues {
    @Entry var cardStrip = false
    /// The bytes of each live page in a text, by its address.
    @Entry var pageSizes: [String: Int] = [:]
}

/// A page or picture above the text that the person reads can change its height when it shows. The
/// text stays where it is.
class ReadingPlaceView: UIView {
    /// The height and the scroll before the change.
    private var before: (height: CGFloat, offset: CGFloat)?

    private var scroll: UIScrollView? {
        var above = superview
        while let view = above, !(view is UIScrollView) { above = view.superview }
        // The chat list keeps the reader's place itself.
        return above is UICollectionView ? nil : above as? UIScrollView
    }

    /// iOS moves the scroll itself when the content gets shorter near its end, so the old place counts.
    func noteReadingPlace(next: CGFloat) {
        if next != bounds.height { before = scroll.map { (bounds.height, $0.contentOffset.y) } }
    }

    override func layoutSubviews() {
        super.layoutSubviews()
        guard let before, bounds.height != before.height else { return }
        self.before = nil
        guard let scroll else { return }
        let top = scroll.adjustedContentInset.top
        guard convert(bounds.origin, to: scroll).y < before.offset + top else { return }
        scroll.contentOffset.y = max(before.offset + bounds.height - before.height, -top)
    }
}

/// The web view moves to the full screen and back, so its page keeps its state.
private struct SealedWebHost: UIViewRepresentable {
    let web: WKWebView
    let holds: Bool
    /// A page that slept is out of its place, so the place takes it again.
    var wakes = 0
    var height: CGFloat? = nil
    var fades = false
    var isShown = true
    /// The HTML scrolls in its place on a page.
    var isWindow = false
    let touched: () -> Void

    func makeUIView(context: Context) -> Host { Host(touched) }
    func updateUIView(_ view: Host, context: Context) {
        if holds, web.superview !== view {
            view.subviews.forEach { $0.removeFromSuperview() }
            view.addSubview(web)
        }
        view.height = height
        if isShown, !view.isShown, let height { view.noteReadingPlace(next: height) }
        view.isShown = isShown
        view.fades = fades
        view.passesOn.isEnabled = isWindow
        view.setNeedsLayout()
    }

    final class Host: ReadingPlaceView {
        var height: CGFloat?
        var fades = false
        var isShown = true
        let passesOn = PassesOnDrag()
        private let fade = CAGradientLayer()

        init(_ touched: @escaping () -> Void) {
            super.init(frame: .zero)
            clipsToBounds = true
            fade.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
            addGestureRecognizer(TouchDown(touched))
            addGestureRecognizer(passesOn)
        }
        required init?(coder: NSCoder) { fatalError("init(coder:) has not been implemented") }

        override func layoutSubviews() {
            super.layoutSubviews()
            subviews.first?.frame = CGRect(x: 0, y: 0, width: bounds.width, height: height ?? bounds.height)
            fade.frame = bounds
            fade.locations = [0, NSNumber(value: Double(1 - 72 / max(bounds.height, 72))), 1]
            layer.mask = fades ? fade : nil
        }
    }

    /// WebKit keeps a drag on HTML that is at its end, and then the page would stand still. This
    /// takes that drag from the HTML, so that the scroll view around it gets it.
    final class PassesOnDrag: UIPanGestureRecognizer, UIGestureRecognizerDelegate {
        init() {
            super.init(target: nil, action: nil)
            delegate = self
            cancelsTouchesInView = false
        }

        func gestureRecognizerShouldBegin(_ gesture: UIGestureRecognizer) -> Bool {
            guard let view else { return false }
            let moved = translation(in: view)
            return abs(moved.y) > abs(moved.x) && !Self.scrolls(in: view).contains { inner in
                guard inner.isScrollEnabled, inner.bounds.contains(location(in: inner)) else { return false }
                let end = inner.contentSize.height + inner.adjustedContentInset.bottom - inner.bounds.height
                return moved.y < 0 ? inner.contentOffset.y < end - 1 : inner.contentOffset.y > 1 - inner.adjustedContentInset.top
            }
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldBeRequiredToFailBy other: UIGestureRecognizer) -> Bool {
            guard let view, let scroll = other.view as? UIScrollView else { return false }
            return other === scroll.panGestureRecognizer && scroll.isDescendant(of: view)
        }
        func gestureRecognizer(_ gesture: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            guard let view, let around = other.view else { return false }
            return !around.isDescendant(of: view)
        }
        private static func scrolls(in view: UIView) -> [UIScrollView] {
            view.subviews.flatMap { [$0 as? UIScrollView].compactMap(\.self) + scrolls(in: $0) }
        }
    }

    private final class TouchDown: UIGestureRecognizer {
        private let touched: () -> Void
        init(_ touched: @escaping () -> Void) {
            self.touched = touched
            super.init(target: nil, action: nil)
            cancelsTouchesInView = false
        }
        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent) { touched(); state = .failed }
    }
}

extension SealedPage {
    static let bundled = SealedPage(baseCSS: resource("insideFrame", "css"), script: resource("insideFrame", "js") + PageAnswers.script,
                                    saysLeftOut: resource("says_left_out", "js"), withoutScripts: resource("without_scripts", "js"))
    static let cardCSS = resource("card", "css")
    fileprivate static func resource(_ name: String, _ kind: String) -> String {
        try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: kind)!, encoding: .utf8)
    }
}

extension PageAnswers {
    /// The web runs the same script.
    static let script = SealedPage.resource("htmlAnswers", "js")
    static let door = "panelsAnswers"
    /// The page tells itself, because nothing stands around it. This runs in the app's own script world.
    static let relay = """
    addEventListener("message", ({ source, data }) => {
      if (source !== window || data?.panels !== "answers") return;
      const { first, title, fields, initial, form, hidden } = data;
      try { webkit.messageHandlers.panelsAnswers.postMessage({ first: first === true, title, fields, initial, form, hidden }); } catch {}
    });
    // The home puts a closed page in a frame, and that page takes its answers only from around it.
    const inside = () => document.documentElement.hasAttribute("data-left-out") ? document.querySelector("iframe")?.contentWindow : null;
    globalThis.panelsFill = (fields) => (inside() ?? window).postMessage({ panels: "fill", fields }, "*");
    """
}

extension SealedPage.Theme {
    init(_ scheme: ColorScheme) {
        let traits = UITraitCollection(userInterfaceStyle: scheme == .dark ? .dark : .light)
        func css(_ color: Color) -> String {
            var red: CGFloat = 0, green: CGFloat = 0, blue: CGFloat = 0, alpha: CGFloat = 0
            UIColor(color).resolvedColor(with: traits).getRed(&red, green: &green, blue: &blue, alpha: &alpha)
            return "rgb(\(Int((red * 255).rounded())) \(Int((green * 255).rounded())) \(Int((blue * 255).rounded())) / \(alpha))"
        }
        let web = PanelsTheme.Web.self
        func series(_ name: String) -> String { css(PanelsTheme.PageKit.seriesColor(name, index: 0)) }
        self.init(isDark: scheme == .dark, colors: [
            "strong": css(web.strong), "text": css(web.text), "quiet": css(web.tertiary), "line": css(web.border), "fill": css(web.inputHover),
            "link": css(TextLink.ink), "link-underline": css(TextLink.underline),
            // A phone keeps `:hover` on a tapped link, so a hovered link looks as it does at rest.
            "link-hover": "transparent", "link-hover-ink": css(TextLink.ink),
            "page": css(web.cardFill), "accent": css(web.strong), "good": css(web.success), "bad": css(web.error),
            "series-1": series("sky"), "series-2": series("orange"), "series-3": series("teal"), "series-4": series("violet"),
        ])
    }
}
