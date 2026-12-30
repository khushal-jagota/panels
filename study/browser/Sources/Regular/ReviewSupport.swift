import SwiftUI
import Foundation

@Observable final class PageFrame { let beside=false }
extension EnvironmentValues {
    @Entry var reviewSession: ReviewSession? = nil
    @Entry var pageFrame: PageFrame? = nil
    @Entry var pageReply: PageReply? = nil
    @Entry var regularStaffTextSelectionChanged: (Bool) -> Void = { _ in }
}
extension Environment where Value == ReviewSession? {
    init(_ type: ReviewSession.Type) { self.init(_embedded: { $0.reviewSession }) }
}
extension Environment where Value == PageFrame? {
    init(_ type: PageFrame.Type) { self.init(_embedded: { $0.pageFrame }) }
}
struct ScreenTextEntryScope<Content:View>:View {
    @ViewBuilder let content:(ScreenTextEntryContext)->Content
    @State private var active:UUID?
    var body: some View {
        let entry=ScreenTextEntryContext(focus:$active)
        content(entry).environment(\.screenTextEntry,entry)
    }
}
extension View {
    func besideWidth(_ flag:Bool)->Self { self }
    func pagePlaceContent()->Self { self }
    func cardError(_ text:String)->some View { preference(key:CardErrors.self,value:[text]) }
}
extension ConversationKeyboard { var up:Bool{false} }
extension ScreenTextEntryContext {func endEditingBeforeNavigation(_ act:()->Void){endEditing();act()}}
extension APIClient { func saveFiles(of proposal:TicketProposal) async {} }
struct KeepsPagePlace: ViewModifier { func body(content:Content)->some View {content} }
struct ProseLinkNavigation: ViewModifier { let dock: ArtifactDock; func body(content:Content)->some View {content} }
func SaveErrorLine(shownOnCards:[String])->some View { ForEach(shownOnCards,id:\.self) { Text($0) } }

// These branches have no fixture. Keep each gap visible when reached.
func TicketActionsSheet(ticketID:String,ticket:TicketDetail?,manifest:String?,client:APIClient,loadError:String?,onBacklogged:()->Void,onDeleted:()->Void,refresh:() async->Void)->some View { Unsupported("Task actions") }
func ConversationMediaViewer(name:String,opening:FileOpening,page:URL?,load:(()->Void) async throws->URL)->some View { Unsupported(name) }
struct DecisionSheet {}
typealias ExitHandler = ((()->Void)?)->Void
func ReviewLateAnswerCard(item:ReviewItem,note:String,onResolve:ExitHandler)->some View { Unsupported("Late answer") }
func ReviewReturnedCard(item:ReviewItem,isActive:Bool,returned:ReturnedDecision?,onResolve:ExitHandler)->some View { Unsupported("Returned decision") }
struct ReviewProposalCard:View {
    let item:ReviewItem,isActive:Bool,savedWork:ReviewSavedWork,decision:ReviewDecision,refusal:ReturnedDecision?,notice:ReviewNotice?
    let cardHeight:Binding<CGFloat>, onHold:()->Void, onReviewerClosed:()->Void, onResolve:ExitHandler, sheet:Binding<DecisionSheet?>,pinned:Bool,busyAction:Binding<String?>
    var dock:some View { Unsupported("Proposal actions") }
    var body:some View { Unsupported("Proposal") }
}
enum StageHeaderFit {
    static let faceGap:CGFloat=4,buttonFaceSize:CGFloat=24
    static func requiredWidth(label:String,hasMark:Bool,reviewWords:String?,dynamicTypeSize:DynamicTypeSize)->CGFloat { 0 }
}
enum ReviewerAvatar { case none; static func forReviewer(_ person:Principal?)->Self { .none } }
func ReviewerFaceView(avatar:ReviewerAvatar,size:CGFloat,showDashForNone:Bool=false)->some View { Unsupported("Reviewer face") }
func ProposalCardView(card:ProposalCard,home:URL,files:[String],bleed:CGFloat)->some View { Unsupported("Proposal content") }
