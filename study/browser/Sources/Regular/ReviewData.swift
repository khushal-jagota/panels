import SwiftUI
import Foundation

struct ReviewStudy: View {
    @State private var session = ReviewSession()
    var body: some View {
        ReviewView(savedWork:ReviewSavedWork(),session:session)
            .environment(\.reviewSession, session)
    }
}
struct ReviewItem: Identifiable,Hashable {
    static let lateAnswerType="late",returnedType="returned"
    let id="lake",ticketId="demo",title="Lake poster",reviewItemType="message"
    var historyKey:String { id }
    var owner:ConversationOwner? { .chief }
    var conversationId:String? { "demo" }
    var isMessage:Bool { true }
    var isProposal:Bool { false }
    var recap:String? { nil }
    var recapTarget:Principal? { nil }
    var owningTicketID:String? { nil }
    var messageSequence:Int? { 1 }
    var ownerReadThroughSequence=0
    var addressCurrent=true
}
struct ReviewUnreadMessage:Identifiable {
    typealias Piece=ConversationBody.Piece
    let sequence=1
    let pieces=[Piece(piece:"text",text:"The lake poster is ready. Does the sky need more color?",fileName:nil),
                Piece(piece:"image",text:nil,fileName:"Lake poster",storedFileId:"lake",mediaType:"image/svg+xml")]
    var answeredPages:[String]? { nil }
    var id:Int {sequence}
}
struct ReviewSavedWork {
    struct Key:Equatable { let server:String,revision:Int }
    var key:Key? { Key(server:"https://demo.example.org",revision:0) }
    struct Waiting { func goes(_ wait:ConnectionWait) -> String? { nil } }
    let waiting=Waiting()
}
struct ReviewResponse {
    var items=[ReviewItem()]
    var unavailableReason:String? { nil }
}
struct ConnectionWait { init?(_ banner: DemoConnection.Banner?) { return nil } }
struct ReviewQueue {
    enum Coverage { case card,messages(through:Int) }
    struct Notice { let newVersion:String?,button:String }
    var notices:[String:Notice] { [:] }
    func revealAfterRemoval(visible:Set<String>) -> String? { nil }
}
struct ReviewVisit {
    let started=ContinuousClock.now
    mutating func confirm(_ review: ReviewResponse,on page:[ReviewItem]) {}
    func arrived(_ item:ReviewItem) -> Bool { false }
}
enum ReviewPass { case new,skipped }
struct ReviewSummary {
    let result:String
    func otherPass(from pass:ReviewPass) -> (pass:ReviewPass,title:String,shortTitle:String)? { nil }
}
struct ReturnedDecision {
    var text:String
    func title(ends:Bool)->String { text }
    func sign(draft:String,attachments:[ConversationSend.Piece])->Undelivered? { nil }
    func triesAgain(draft:String,attachments:[ConversationSend.Piece])->Bool { false }
}
struct UnsentAttempt { enum Status {case failed}; var state:Status }
extension Undelivered { init(decision:String,reason:String) { self.init(error:reason) } }
@Observable final class ReviewMessageDecision {
    let pages=ChatPages()
    let replyAnswers=ReplyAnswers()
    let messages=[ReviewUnreadMessage()]
    let composer=ComposerDraft()
    let loaded=true, busy=false, accepted=false
    var error:String? { nil }
    var sendError:String? { nil }
    var windowBound:Int? { nil }
    var attempt:UnsentAttempt? { nil }
    var returnedWords:ReturnedDecision? { nil }
    var unconfirmed:String? { nil }
    var acceptedReplyThrough:Int? { nil }
    var holdsDraft:Bool { composer.hasDraft }
    var markReadThrough:Int { 1 }
    var result=""
    func updateAddressCurrent(_ active:Bool) {}
    func dismissAttempt() {}
    func present(through:Int) {}
    func clearAcceptedDraft() { composer.draft="" }
    func load(item:ReviewItem,api:APIClient) async {}
    func sendAgain(_ complete:(Int)->Void) async {}
    func send(destinationIsCurrent:()->Bool,onSave:(Int)->Void) {
        guard destinationIsCurrent(),!composer.draft.isEmpty else { return }
        result="Reply saved locally • "+composer.draft
        onSave(1)
    }
}
@Observable final class ReviewMessageActions {
    typealias Resolution=(ReviewQueue.Coverage, (()->Void)?)->Void
    var capturing=false
    var finished=false
    func locks(_ decision:ReviewMessageDecision)->Bool { capturing || finished || decision.busy }
    func markRead(_ decision:ReviewMessageDecision,onResolve:Resolution,feedback:(Bool)->Void) {
        guard !decision.holdsDraft else { return }
        decision.result="Marked read"
        feedback(true)
        finish(onResolve:onResolve,coverage:.messages(through:1))
    }
    func finish(onResolve:Resolution,coverage:ReviewQueue.Coverage,afterExit:(()->Void)?=nil) {
        guard !finished else { return }
        finished=true
        onResolve(coverage,afterExit)
    }
}
@MainActor final class Messages {
    var current=ReviewMessageDecision()
    func decision(for item:ReviewItem,savedWork:ReviewSavedWork)->ReviewMessageDecision { current }
    func loaded(_ id:String)->ReviewMessageDecision? { current }
    func load(_ items:[ReviewItem],savedWork:ReviewSavedWork,api:APIClient,shownAt:ContinuousClock.Instant?=nil) async {}
    func refreshAttempts() {}
}
struct OtherDecision {
    let busy=false,preparing=false,loaded=false,isReadAhead=false
    var proposal:TicketProposal? { nil }
    func refreshVoiceDraft() {}
    func load(item:ReviewItem,api:APIClient,viewFreshAt:Int) async {}
    func load(item:ReviewItem,api:APIClient,resources:Resources) async {}
}
struct Decisions {
    let all:[OtherDecision]=[]
    func loaded(_ id:String)->OtherDecision? { nil }
    func decision(for item:ReviewItem)->OtherDecision { .init() }
}
@MainActor @Observable final class ReviewSession {
    let messageDecisions=Messages(), decisions=Decisions(), askDecisions=Decisions()
    let loaded=true,unavailable=false,pass=ReviewPass.new,queue=ReviewQueue()
    var exits=0
    var result=""
    var page:[ReviewItem] { result.isEmpty ? [ReviewItem()] : [] }
    var shown:ReviewItem? { page.first }
    var shownMessages:[ReviewItem] { page }
    var summary:ReviewSummary { .init(result:result) }
    var refusalNotes:[String:String] { [:] }
    func waitingCard(_ id:String)->ReviewItem? { nil }
    func returnedDecision(_ id:String)->ReturnedDecision? { nil }
    func upcoming(_ n:Int)->[ReviewItem] { page }
    func presents(_ item:ReviewItem,at n:Int)->Bool { n==exits }
    func close(_ item:ReviewItem) { result="Closed" }
    func noticeLine(for notice:ReviewQueue.Notice)->String { notice.button }
    func present(_ ids:[String]) {}
    func startPass(_ pass:ReviewPass) { messageDecisions.current=ReviewMessageDecision();result="" }
    func canMarkRead(_ item:ReviewItem)->Bool { !messageDecisions.current.holdsDraft }
    func markAllRead(_ items:[ReviewItem],api:APIClient) { result="Marked read" }
    func putAway(_ id:String) {}
    func skip(_ item:ReviewItem,store:AppStore) { result="Skipped";exits+=1 }
    func resolve(_ item:ReviewItem,coverage:ReviewQueue.Coverage = .card) {}
    func finishExit(_ item:ReviewItem) { result=messageDecisions.current.result; exits+=1 }
    func reviewerSheetClosed() {}
}
struct DemoPresentation {
    struct Manager { let settled:Bool;var title:String {"Lake studio"} }
    struct TaskRow { let managerTitle:String?; var managerId:String?,machineId:String?,locale:String?;let title="Lake poster",agentState="idle"; var stageDisplay:ViewTicketValue.StageDisplay? {nil} }
    var managersById:[String:Manager] { [:] }
    var ticketsById:[String:TaskRow] { [:] }
}
struct TicketDetail { var stage="sketch",id="";var pendingProposal:TicketProposal? }
struct TicketProposal {
    struct Run { var checkoutChanged=false;func recordPath(ticketID:String)->String { "" } }
    var commandRun:Run? { nil }
}
enum TicketResources {
    struct Entry { var detail=TicketDetail(id:"poster") }
    static func detail(_ id:String)->Entry { .init() }
}
extension ResourceHandle {
    func confirmed(since:ContinuousClock.Instant)->Bool { true }
    func refresh() async {}
}
extension AppStore {
    struct LoadError { let note:String }
    var reviewQueueResource:ResourceHandle<ReviewResponse> { .init(value:review) }
    var errors:[String:LoadError] { [:] }
    var viewFreshAt:Int { 0 }
    var runningWorkerCount:Int? { 0 }
    var presentation:DemoPresentation? { nil }
    var contentCovered:Bool { false }
    var review:ReviewResponse? { .init() }
    func currentConversationID(_ owner:ConversationOwner)->String? { "demo" }
    func refresh() async {}
    func pull() async {}
}
extension ChatPages {
    var revealAnswer:String? { nil }
    func add(answered:[String]) {}
    func readSent(server:String,conversationID:String?,store:LocalStore) {}
}
enum AnsweredPage { static func key(sequence:Int,place:String)->String { place } }
enum PageReply { case chat(ConversationModel);case review(ReviewItem,Bool,ReviewMessageDecision,ReviewMessageActions,ReviewMessageActions.Resolution) }
enum ArtifactDock { case ticketProposal(ticketID:String,source:TicketProposal),reviewProposal(itemID:String);case conversation(ConversationOwner), reviewMessage(itemID:String) }
extension Haptics {
    static func prepare(_ value:Self) {}
    static func playError(shown:String?,now:String?) {}
}
extension APIClient {
    var cardFiles:[String] { [] }
    func conversationFileURL(_ id:String, storedFileID:String) throws ->URL { baseURL }
    func downloadConversationFile(_ id:String,storedFileID:String,fileName:String,media:Bool,arriving:()->Void) async throws ->URL { throw APIError(status:404) }
}
