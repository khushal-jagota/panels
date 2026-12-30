import SwiftUI
import Foundation

@Observable final class PageFrame { let beside=false }
extension EnvironmentValues {
    @Entry var reviewSession: ReviewSession? = nil
    @Entry var pageFrame: PageFrame? = nil
    @Entry var pageReply: PageReply? = nil
    @Entry var regularStaffTextSelectionChanged: (Bool) -> Void = { _ in }
    @Entry var pageSizes: [String:CGFloat] = [:]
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
    func resourceDemand<T>(_ handles:[ResourceHandle<T>]) -> Self { self }
    @ViewBuilder func screenLoadState(_ title:String,hasContent:Bool,error:String?,retry:@escaping ()async->Void)->some View {
        if let error, !hasContent { Button(error, action:{ Task { await retry() } }) } else { self }
    }
    func besideWidth(_ flag:Bool)->Self { self }
    func pagePlaceContent()->Self { self }
    func cardError(_ text:String)->some View { preference(key:CardErrors.self,value:[text]) }
}
extension ResourceHandle {
    struct Entry { let publication=1 }
    var entry: Entry { .init() }
    var isStale:Bool { false }
    func revalidate() async {}
}
extension ConversationKeyboard { var up:Bool{false} }
extension ScreenTextEntryContext {func endEditingBeforeNavigation(_ act:()->Void){endEditing();act()}}
extension RegularStaffTheme.Web {
    static let surface=RegularStaffTheme.surface, text=RegularStaffTheme.text, accent=RegularStaffTheme.accent
    static let composer=RegularStaffTheme.raised, errorText=error, errorSurface=error.opacity(0.1)
    static let bodySize:CGFloat=15
}
extension RegularStaffTheme { static let cardEdge=Web.border,accentText=accent,accentSurface=accent.opacity(0.12) }
extension ReviewSession { func retainLoaded() {} }
extension APIClient { func saveFiles(of proposal:TicketProposal) async {} }
struct KeepsPagePlace: ViewModifier { func body(content:Content)->some View {content} }
struct RecapMenu: ViewModifier { let target:Principal?; func body(content:Content)->some View {content} }
struct ProseLinkNavigation: ViewModifier { let dock: ArtifactDock; func body(content:Content)->some View {content} }
enum RoleName { static let boss="The Boss" }
func SaveErrorLine(shownOnCards:[String])->some View { ForEach(shownOnCards,id:\.self) { Text($0) } }
func ScreenLoadingView(title:String)->some View { ProgressView(title) }
func InlineProse(_ text:String)-> Text { Text(text) }
extension Text { static func regularStaffPrompt(_ text:String)->Text { Text(text) } }
func ReviewSummaryView(summary:ReviewSummary,workingCount:Int,isActive:Bool,waitingLine:String?,unavailableReason:String?,onPass:@escaping(ReviewPass)->Void)->some View {
    VStack(spacing:18) {
        Text(summary.result).font(.headline)
        Button("Return to card") { onPass(.new) }
        Text("Preview • local decisions only").font(.caption)
    }
}

// These branches have no fixture. Keep each gap visible when reached.
func AgentActionsSheet(target:Principal,settled:Bool?,refresh:() async->Void)->some View { Unsupported("Page actions") }
func TicketActionsSheet(ticketID:String,ticket:TicketDetail?,manifest:String?,client:APIClient,loadError:String?,onBacklogged:()->Void,onDeleted:()->Void,refresh:() async->Void)->some View { Unsupported("Task actions") }
func UnconfirmedBubble(message:String,run:(Undelivered.Action)->Void)->some View { Unsupported(message) }
func ConversationMediaViewer(name:String,opening:FileOpening,page:URL?,load:(()->Void) async throws->URL)->some View { Unsupported(name) }
struct DecisionSheet {}
typealias ExitHandler = ((()->Void)?)->Void
func ReviewAskCard(item:ReviewItem,isActive:Bool,decision:OtherDecision,onResolve:ExitHandler)->some View { Unsupported("Ask") }
func ReviewLateAnswerCard(item:ReviewItem,note:String,onResolve:ExitHandler)->some View { Unsupported("Late answer") }
func ReviewReturnedCard(item:ReviewItem,isActive:Bool,returned:ReturnedDecision?,onResolve:ExitHandler)->some View { Unsupported("Returned decision") }
struct ReviewProposalCard:View {
    let item:ReviewItem,isActive:Bool,savedWork:ReviewSavedWork,decision:OtherDecision,refusal:ReturnedDecision?,notice:ReviewQueue.Notice?
    let cardHeight:Binding<CGFloat>, onHold:()->Void, onReviewerClosed:()->Void, onResolve:ExitHandler, sheet:Binding<DecisionSheet?>,pinned:Bool,busyAction:Binding<String?>
    var dock:some View { Unsupported("Proposal actions") }
    var body:some View { Unsupported("Proposal") }
}
enum StageHeaderFit {
    static let faceGap:CGFloat=4,buttonFaceSize:CGFloat=24
    static func requiredWidth(label:String,hasMark:Bool,reviewWords:String?,dynamicTypeSize:DynamicTypeSize)->CGFloat { 0 }
}
struct StageKeyStyle:ButtonStyle {
    var reviewer=false,open=false
    func makeBody(configuration:Configuration)->some View { configuration.label }
}
enum ReviewerAvatar { case none; static func forReviewer(_ person:Principal?)->Self { .none } }
enum DecisionGuidance {
    static func draftIdentity(ticketID:String,proposal:TicketProposal)->String { ticketID }
    static func reviewerHeld(store:LocalStore,server:String,ticketID:String,proposal:TicketProposal)->Bool {false}
}
enum ReviewWords {static func waiting(_ person:Principal?)->String { "⚠ Reviewer" }}
func ReviewerFaceView(avatar:ReviewerAvatar,size:CGFloat,showDashForNone:Bool)->some View { Unsupported("Reviewer face") }
struct ProposalCard {}
struct ShownPage {}
extension Optional where Wrapped == [ShownPage] { var sizes:[String:CGFloat] { [:] } }
func ProposalCardView(card:ProposalCard,home:URL,files:[String],bleed:CGFloat)->some View { Unsupported("Proposal content") }
struct ApprovalWords { let ends:Bool; let action="Approve",saving="Saving" }

enum ReviewSwipe: Equatable {
    enum Region: Equatable {
        case strip(CGRect)
        case web(CGRect, answer: Answer?)
    }
    struct Answer: Equatable {
        let touch: UUID
        let ownsSwipe: Bool
    }
    case card, strip, web(UUID)

    init(start: CGPoint, regions: [Region]) {
        for region in regions {
            switch region {
            case .strip(let frame) where frame.contains(start): self = .strip; return
            case .web(let frame, _) where frame.contains(start): self = .web(UUID()); return
            default: continue
            }
        }
        self = .card
    }

    func movesCard(in regions: [Region]) -> Bool {
        switch self {
        case .card: return true
        case .strip: return false
        case .web(let touch):
            return regions.contains { region in
                guard case .web(_, let answer?) = region else { return false }
                return answer.touch == touch && !answer.ownsSwipe
            }
        }
    }
}
