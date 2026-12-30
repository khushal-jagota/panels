import SwiftUI
import SwiftUIWebWeb
import Foundation

// Only the offline sample can supply content. No request goes to an app server.
extension EnvironmentValues {
    @Entry var artifactDock: ArtifactDock? = nil
}
extension APIClient {
    func messagePage(_ link: MessagePageLink) async throws -> FiledHTML {
        guard link.file.conversation == "demo", link.file.file == "page_1_0" else { throw APIError(status:404) }
        return FiledHTML()
    }
}
@Observable final class SealedFrame {
    enum Kind { case form }
    var answersKind: Kind? = nil
    var offersForm: Bool { answersKind != nil }
    var lockedAnswers: [String]?
    var height: CGFloat = 132
    enum Phase { case loading, ready, stopped(String), standard }
    var phase: Phase = .loading
    var document = ""
    var webView: SealedFrame? { document.isEmpty ? nil : self }
    var home: URL { URL(string:"https://demo.example.org")! }
    var placeHeight: CGFloat { height + 22 }
    var isShown: Bool { !document.isEmpty }
    var isPart = false
    var isAsleep = false
    var isCut = false
    var isWhole = true
    var asksToOpen:URL?
    var isFull:SwiftUI.Binding<Bool>?
    var openURL:OpenURLAction?
    var attempt=0
    var wakes=0
    var takesDrag:Bool?
    var windowHeight:Double?
    var leftOut: SealedPage.LeftOut?
    var answersScope:AnswersScope?
    var answersName=""
    func runAgain(){ attempt += 1 }
    func showStandard(){ phase = .standard }
    func follow(_ access:AgentsAskFirst?, read:() async throws -> FiledHTML) async {}
    func hold(_ value:Bool){}
    func touchBegan(){}
    func touch(){}
    func showPictures(at y:CGFloat){}
    func show(_ theme:SealedPage.Theme){ attempt += 1 }
    func run(title:String,holds:SealedPage.Holds,theme:SealedPage.Theme,size:Int,read:() async throws -> FiledHTML) async throws {
        do {
            let filed = try await read()
            let kind = holds == .page && !SealedPage.isWholePage(filed.text) ? SealedPage.Holds.part : holds
            let html = SealedPage.bundled.frame(filed.text,theme:theme,holds:kind,isClosed:true)
            // Keep the app's two style blocks and its closed, escaped fragment.
            // No executable part of the generated document leaves Swift.
            let blocks = html.components(separatedBy:"<style").dropFirst().prefix(2)
            let css = blocks.compactMap { part -> String? in
                guard let start=part.firstIndex(of:">") else { return nil }
                return String(part[part.index(after:start)...]).components(separatedBy:"</style>").first
            }.joined(separator:"\n")
            guard css.contains("--"),css.contains("button") else { phase = .stopped("has no button styles"); return }
            let pages = html.components(separatedBy:"<body data-page=\"")
            guard pages.count == 2, let fragment = pages.last?.components(separatedBy:"\"").first,
                  !fragment.isEmpty, fragment == escapedHTML(filed.text) else {
                phase = .stopped("⚠ Unsupported page in preview")
                return
            }
            let parts = html.hasPrefix("<!doctype html><html data-panels-parts") ? "parts:" : "plain:"
            document = parts + Data(fragment.utf8).base64EncodedString() + ":" + css
            phase = .ready
        } catch { phase = .stopped("is unavailable offline"); throw error }
    }
}
@Observable final class ChatPage {
    enum Place { case away, near, onScreen }
    static let firstHeight: CGFloat = 132
    let link: MessagePageLink
    let frame = SealedFrame()
    let scope = AnswersScope(server:"demo",ticketID:"demo",proposal:TicketProposal(field:"sketch",body:"",proposedBy:"Worker",createdAt:0,proposalID:1))
    var views: [UUID] = []
    var inReview = false
    var place = Place.away
    var answered: [String]?
    var answersTo: (ConversationOwner,APIClient)?
    var error: String?
    var isSaved: Bool { false }
    var form = false
    init(_ link:MessagePageLink,pages:ChatPages) {
        self.link=link
    }
    func readSaved(_ client:APIClient) async { answered=frame.lockedAnswers }
    func offerForm(_ active:Bool){ form=active }
}
extension ChatPages {
    enum Location { case bundled }
    func page(_ link:MessagePageLink,home:URL,in location:Location)->ChatPage {
        if let page=opened[link.address] {return page}
        let page=ChatPage(link,pages:self)
        opened[link.address]=page
        return page
    }
}
struct LiveHTMLHead:View {
    let label:String?,title:String,frame:SealedFrame
    @Binding var isFull:Bool
    var body:some View {
        HStack {
            Text(label ?? title).font(.headline)
            Spacer()
            Button(isFull ? "Collapse" : "⚠ Expand") { isFull.toggle() }
        }
    }
}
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
    let web: SealedFrame
    let holds: Bool
    var wakes = 0
    var height: CGFloat? = nil
    var fades = false
    var isShown = true
    var isWindow = false
    let touched: () -> Void
    @Environment(\.pageReply) private var reply
    @Environment(\.answersScope) private var scope
    @State private var problem = ""
    var body: some View {
        VStack(alignment:.leading,spacing:2) {
            if !problem.isEmpty { Unsupported(problem) }
            else if holds {
                ClosedDocument(key:(scope == nil || reply == nil || web.lockedAnswers != nil ? "readonly" : "form") + web.document, receive:receive)
                    .frame(maxWidth:.infinity)
                    .frame(height: max(1,web.height))
                Text("⚠ Offline form · Local answers only").font(.caption).foregroundStyle(.secondary)
            }
        }
    }
    private var frame: SealedFrame { web }
    private func receive(_ value:String) {
        if value.hasPrefix("height "),let size=Int(value.dropFirst(7)),(1...4096).contains(size) {
            let height=CGFloat(size)
            if frame.height != height {frame.height=height}
        } else if value=="form" {frame.answersKind = .form}
        else if value=="no-editor" {problem="No local reply field"}
        else if value=="failure" {problem="Page did not load"}
    }
}
