import SwiftUI
import UIKit.UIGestureRecognizerSubclass
import WebKit

/// HTML of an agent or an author on a card, with its wait, its full screen and its note when it
/// does not run. `SealedPage` says what the HTML can reach.
struct SealedHTMLView<Instead: View>: View {
    let frame: SealedFrame
    let title: String
    let holds: SealedPage.Holds
    var files: Set<String> = []
    @Binding var isFull: Bool
    let read: (SealedPage.Theme) async throws -> String
    /// Shown under the note in place of HTML that does not run.
    @ViewBuilder let instead: Instead
    /// The web view stands in the full screen until that has closed.
    @State private var inFull = false
    @State private var whole = false
    @State private var wait = FileWait()
    @Environment(\.colorScheme) private var scheme
    @Environment(\.openURL) private var openURL
    @Environment(\.inReviewCard) private var inCard
    @Environment(\.reviewWebTouch) private var webTouch
    @Environment(\.cardStrip) private var inStrip

    /// A part is cut at this height. One that is only a little taller stays whole.
    private static var partHeight: CGFloat { 640 }
    private var height: CGFloat { max(frame.height ?? 120, 1) }
    private var cut: Bool { holds == .part && !whole && height > Self.partHeight * 1.25 }
    private var stopped: String? { if case .stopped(let reason) = frame.phase { reason } else { nil } }

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            if let stopped {
                HStack(spacing: 10) {
                    Text("\(holds == .part ? "This HTML" : "The design") \(stopped).").foregroundStyle(PanelsTheme.Web.tertiary)
                    Button("Run it") { frame.runAgain() }.foregroundStyle(PanelsTheme.Web.strong).frame(minHeight: 44)
                }.panelsScaledFont(size: PanelsTheme.TypeScale.smallestSize)
            } else {
                place
            }
            if stopped != nil || (frame.webView == nil && hasFailed) { instead }
        }
        .task(id: "\(frame.attempt)|\(wait.read)") {
            if frame.webView == nil { wait.start() }
            do { try await frame.run(title: title, holds: holds, theme: .init(scheme), files: files) { try await read(.init(scheme)) } }
            catch { if !Task.isCancelled { wait.fail(error) } }
        }
        .onAppear {
            frame.isFull = $isFull
            frame.openURL = openURL
        }
        .onChange(of: scheme) { _, scheme in frame.show(.init(scheme)) }
        .onChange(of: isFull) { _, full in if full { inFull = true } }
        .onChange(of: stopped) { _, stopped in if stopped != nil { isFull = false } }
        .fullScreenCover(isPresented: $isFull, onDismiss: { inFull = false }) {
            NavigationStack {
                Group { if let web = frame.webView { SealedWebHost(web: web, holds: true, touched: frame.touchBegan) } }
                    .padding(.horizontal, 16)
                    .background(PanelsTheme.surface)
                    .navigationTitle(title).navigationBarTitleDisplayMode(.inline)
                    .toolbar { ToolbarItem(placement: .topBarTrailing) { Button("Done") { isFull = false } } }
            }
        }
    }

    private var hasFailed: Bool {
        switch wait.place { case .noAnswer, .failed, .lost, .notServed: true; case nil, .ring: false }
    }

    private var place: some View {
        Group {
            if let web = frame.webView { SealedWebHost(web: web, holds: !inFull, height: height, fades: cut, touched: frame.touchBegan) }
            else { Color.clear }
        }
        .frame(height: cut ? Self.partHeight : height)
        .fileWait($wait, place: frame.webView == nil ? wait.place : nil, name: title) { wait.readAgain() }
        .background { if inCard && !inStrip { swipeRegion } }
        .overlay(alignment: .bottom) {
            if cut {
                Button("Show all") { whole = true }
                    .panelsScaledFont(size: 13).foregroundStyle(PanelsTheme.Web.text)
                    .padding(.horizontal, 14).frame(minHeight: 32).background(PanelsTheme.Web.button, in: Capsule())
                    .padding(6).contentShape(Rectangle())
            }
        }
        .buttonStyle(.plain)
    }

    /// The card asks who has this drag. The HTML says so at the start of each touch.
    private var swipeRegion: some View {
        GeometryReader { proxy in
            Color.clear.preference(key: ReviewSwipeRegions.self, value: [.web(proxy.frame(in: .named("review-card")), answer: webTouch.flatMap { touch in
                frame.takesDrag.map { ReviewSwipe.Answer(touch: touch, ownsSwipe: $0) }
            })])
        }
    }
}

extension EnvironmentValues {
    /// True in a row that scrolls sideways. The row has every sideways drag then.
    @Entry var cardStrip = false
}

/// Holds the web view while `holds` is true. The web view moves to the full screen and back, so its
/// page keeps its state.
private struct SealedWebHost: UIViewRepresentable {
    let web: WKWebView
    let holds: Bool
    /// The height of the page, which can be more than the height of its place. Nil fills the place.
    var height: CGFloat? = nil
    var fades = false
    let touched: () -> Void

    func makeUIView(context: Context) -> Host { Host(touched) }
    func updateUIView(_ view: Host, context: Context) {
        if holds, web.superview !== view {
            view.subviews.forEach { $0.removeFromSuperview() }
            view.addSubview(web)
        }
        view.height = height
        view.fades = fades
        view.setNeedsLayout()
    }

    /// Cuts what is under its place, also for a touch.
    final class Host: UIView {
        var height: CGFloat?
        var fades = false
        private let fade = CAGradientLayer()

        init(_ touched: @escaping () -> Void) {
            super.init(frame: .zero)
            clipsToBounds = true
            fade.colors = [UIColor.black.cgColor, UIColor.black.cgColor, UIColor.clear.cgColor]
            addGestureRecognizer(TouchDown(touched))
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

    /// Hears each touch and takes none.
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
    /// The app carries the web card's own files.
    static let bundled = SealedPage(baseCSS: resource("insideFrame", "css"), script: resource("insideFrame", "js"))
    static let cardCSS = resource("card", "css")
    private static func resource(_ name: String, _ kind: String) -> String {
        try! String(contentsOf: Bundle.main.url(forResource: name, withExtension: kind)!, encoding: .utf8)
    }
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
            "page": css(web.cardFill), "accent": css(web.strong), "good": css(web.success), "bad": css(web.error),
            "series-1": series("sky"), "series-2": series("orange"), "series-3": series("teal"), "series-4": series("violet"),
        ])
    }
}
