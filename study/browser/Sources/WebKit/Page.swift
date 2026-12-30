import SwiftUIWebWeb

/// SwiftUIWeb's default iframe allows popups. Use the same seal as the app.
public final class WKWebView {
    public private(set) var source = ""
    public init() {}
    public func loadHTMLString(_ html: String, baseURL: String? = nil) {
        source = html
    }
}
public struct SealedBrowserPage: DOMViewRepresentable {
    let source: String
    public init(_ source: String) { self.source = source }
    public func makeDOMView(context: Context) -> DOMView {
        DOMView(component: "sealed-document", state: source)
    }
    public func updateDOMView(_ view: DOMView, context: Context) { view.state = source }
}
