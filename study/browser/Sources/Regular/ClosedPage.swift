import SwiftUI
import SwiftUIWebWeb
import Foundation

// Only known offline pages can supply content. No request goes to an app server.
extension EnvironmentValues {
    @Entry var artifactDock: ArtifactDock? = nil
}
extension APIClient {
    func messagePage(_ link: MessagePageLink) async throws -> String {
        guard link.file.conversation == "demo", link.file.file == "page_1_0" else { throw APIError(status:404) }
        return "colors"
    }
}
@Observable final class SealedFrame {
    enum Kind { case form }
    var answersKind: Kind? = nil
    var offersForm: Bool { answersKind != nil }
    var lockedAnswers: [String]?
    var height: CGFloat = 132
    var onReview: (() -> Void)?
    var choice: String = ""
}
@Observable final class ChatPage {
    enum Place { case away, near, onScreen }
    static let firstHeight: CGFloat = 132
    let link: MessagePageLink
    let frame = SealedFrame()
    let scope = AnswersScope(server:"demo",ticketID:"demo",proposal:TicketProposal())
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
        frame.onReview = { [weak pages] in pages?.requestReply() }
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
            Button(isFull ? "Collapse" : "⚠ Expand inline") { isFull.toggle() }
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
struct SealedHTMLView<Instead:View>:View {
    enum Holds { case page }
    let frame:SealedFrame
    let title:String,answersName:String
    let holds:Holds
    @Binding var isFull:Bool
    let isHere:Bool
    let read:(Bool) async throws -> String
    @ViewBuilder let instead:Instead
    @Environment(\.pageReply) private var reply
    @Environment(\.answersScope) private var scope
    @Environment(\.conversationRowViewport) private var row
    @State private var document=""
    @State private var problem=""
    var body:some View {
        VStack(alignment:.leading,spacing:4) {
            if !problem.isEmpty {Unsupported(problem)}
            else if document.isEmpty {Text("Loading page…")}
            else {
                ClosedDocument(key:document+(scope == nil ? "-readonly":""), receive:receive)
                    .frame(maxWidth:.infinity)
                    .frame(height:isFull ? max(frame.height,420) : frame.height)
                    .onGeometryChange(for:CGFloat.self) { $0.frame(in:.named(ConversationRowViewport.space)).maxY } action:{ edge in
                        anchor(edge)
                    }
                Text("⚠ Sample page · Local answers only").font(.caption).foregroundStyle(.secondary)
            }
        }.task(id:title) {
            do {document=try await read(false)}
            catch {problem="Missing page • "+title}
        }
    }
    private func anchor(_ edge:CGFloat) {
        // ROW_ANCHOR
    }
    private func receive(_ value:String) {
        if value.hasPrefix("height "),let size=Int(value.dropFirst(7)),(1...4096).contains(size) {
            let height=CGFloat(size)
            // ROW_HEIGHT
            if frame.height != height {frame.height=height}
        } else if value=="form" {frame.answersKind = .form}
        else if value=="failure" {problem="Page did not load"}
        else if value.hasPrefix("review "),scope != nil,frame.lockedAnswers == nil {
            let choice=String(value.dropFirst(7))
            guard ["Blue","Green"].contains(choice) else {return}
            let composer:ComposerDraft
            switch reply {
            case .chat(let model):composer=model.composer
            case .review(_,_,let decision,_,_):composer=decision.composer
            default:problem="Reply unavailable";return
            }
            let answer="Lake color: "+choice
            let draft=composer.draft
            let previous="Lake color: "+frame.choice
            if draft.isEmpty || draft==previous {composer.draft=answer}
            else if draft.hasSuffix("\n"+previous) {composer.draft=String(draft.dropLast(previous.count))+answer}
            else {composer.draft=draft+"\n"+answer}
            frame.choice=choice
            composer.focusedEditor?.displayDraft(composer.draft)
            frame.onReview?()
        }
    }
}
