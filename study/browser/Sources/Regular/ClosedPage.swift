import SwiftUI
import SwiftUIWebWeb
import Foundation

// Only the offline sample can supply content. No request goes to an app server.
private struct ClosedDocument:DOMViewRepresentable {
    let key:String
    let receive:(String)->Void
    func makeDOMView(context:Context)->DOMView {
        let view=DOMView(component:"closed-page",state:key)
        view.onMessage=receive
        return view
    }
    func updateDOMView(_ view:DOMView,context:Context) {
        view.onMessage=receive
        view.state=key
    }
}
// The UIKit web host is replaced only in the lowered browser module.
struct SealedWebHost: View {
    let web: WKWebView
    let holds: Bool
    var wakes = 0
    var height: CGFloat? = nil
    var fades = false
    var isShown = true
    var isWindow = false
    let touched: (Bool) -> Void
    @Environment(\.pageReply) private var reply
    @Environment(\.answersScope) private var scope
    @State private var problem = ""
    var body: some View {
        VStack(alignment:.leading,spacing:2) {
            if !problem.isEmpty { Unsupported(problem) }
            else if !web.issue.isEmpty { Unsupported(web.issue) }
            else if holds {
                ClosedDocument(key:(scope == nil || reply == nil || web.locked ? "readonly" : "form") + web.document, receive:receive)
                    .frame(maxWidth:.infinity)
                    .frame(height: max(1,web.points))
                Text("⚠ Offline form · Local answers only").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
    private func receive(_ value:String) {
        if value.hasPrefix("height "),let size=Int(value.dropFirst(7)),(1...4096).contains(size) {
            let height=CGFloat(size)
            web.measured(height+22)
        } else if value=="form" {web.form=true}
        else if value=="no-editor" {problem="No local reply field"}
        else if value=="failure" {problem="Page did not load"}
    }
}
