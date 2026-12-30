import UIKit
import SwiftUI
import Foundation

final class ConversationThreadPlace {typealias Row=(id:String,top:CGFloat);var now:(()->Row?)?,left:Row?;weak var reader:AnyObject?}
extension ConversationModel {
    var lenses:[ConversationLens] {ConversationLens.allCases}
    func selectLens(_ lens:ConversationLens){self.lens=lens}
    func resetWarning(takesMessage:Bool)->String{"Start a new local conversation?"}
    func didResetConversation(_ id:String){}
    func selectConversation(_ id:String?) {conversationID=id}
    func restore(owner:ConversationOwner,api:APIClient){}
}
extension AppStore {
    func archivedManager(of owner:ConversationOwner)->(managerID:String,at:Double)? {nil}
    var followsChanges:Bool {true}
}
extension APIClient {
    func currentConversation(_ owner:ConversationOwner)async throws->String? {"demo"}
    func resetConversation(_ owner:ConversationOwner)async throws {throw APIError(status:501)}
}
func AfterSidebarClose<C:View>(room:CGFloat,@ViewBuilder _ content:()->C)->C {content()}
extension DemoConnection {var isConnected:Bool {true};var lastFailure:APIError? {nil}}
enum ServerConnectionFailure {case unreachable;init(_ error:APIError){self = .unreachable}}
struct ConversationTailWaits {let statusUnknown=false;func next(applied:Bool,failed:Bool)->Duration{.seconds(3600)}}
extension PageFrame {func select(_ item:PageHolder){}}
extension RegularStaffTheme {static let dock=surface}
extension TicketDetail {var managerId:String? {"lake"};var managerTitle:String? {"Lake studio"};var locale:String? {nil}}
extension ComposerDraft {func reloadDraft(){};var persistenceOwner:ConversationOwner? {nil}}
extension ConversationModel {
    var readerGeneration:Int {0}
    var scopeRevision:Int {0}
    var retainedRanges:[Int] {[]}
    var tailAfterSequence:Int? {1}
    func tailAfterSequence(transcript:Bool)->Int? {tailAfterSequence}
    func beginTail(resuming:Bool)->Int {0}
    func endTail(generation:Int){}
    func reportReadFailure(_ error:Error,transcript:Bool=true){}
    func applyTail(_ frame:Int,transcript:Bool,generation:Int,using api:APIClient)async->Bool{true}
    func followConfiguration(_ owner:ConversationOwner,using api:APIClient,firstFrame:Bool,current:()->Bool){}
    func readConfiguration(_ owner:ConversationOwner,using api:APIClient,current:()->Bool)async{}
    func readLostParts(using api:APIClient)async{}
    func forgetLastKnownStatus(){}
    func saveDisplay(force:Bool){}
    func syncOutbox(){}
    func editFailed(_ words:String){composer.draft=words}
    var hasUnread:Bool {false}
    struct Last {var undelivered:Undelivered?}
    var latestMessage:Last? {nil}
    var heldPrompts:[ConversationConfiguration.HeldPrompt]{[]}
    var waitingPrompts:[ConversationConfiguration.HeldPrompt]{[]}
    var machineWaitingReason:String? {nil}
    var effectiveDeliveryMode:String {"send_now"}
    var connectionAsk:ConversationBody? {nil}
    var connectionDecision:ReviewAskDecision? {nil}
    var askReadRevision:Int {0}
    func offersQueueChange(_ change:ConversationQueueChange,changing:Bool)->Bool {false}
    func changeQueue(_ held:ConversationConfiguration.HeldPrompt,_ change:ConversationQueueChange,owner:ConversationOwner,using client:APIClient,done:()->Void)async {}
    func editQueued(_ held:ConversationConfiguration.HeldPrompt,owner:ConversationOwner,using client:APIClient,done:()->Void)async {}
}
extension Undelivered {var unconfirmed:Bool {false};enum Cause{case refused};var cause:Cause{.refused}}
extension APIClient {
    func conversationTail(_ id:String,lens:ConversationLens,transcript:Bool,ranges:[Int],after:Int?)async->AsyncThrowingStream<Int,Error>{
        AsyncThrowingStream { stream in stream.yield(1);stream.finish() }
    }
}
extension ConversationModel.Status {
    var activity:ConversationActivity? {.idle}
    struct Rest {var backgroundWork:ConversationStatus.BackgroundWork?,latestTurn:ConversationStatus.BackgroundWork?}
    var rest:Rest {.init()}
    var waitingWords:String {"Idle"}
    var diagnosticsExpired:Bool {false}
    var stoppedWithoutEnding:Bool {false}
}
extension AnyTransition {static var queueFold:Self{.opacity}}
enum ReviewAskState {
    struct Question {let questionId:String,takesWords:Bool}
    struct Input {var questions:[Question];var requestId:String}
}
final class ReviewAskDecision {
    let editors=[String:ComposerDraft]()
    var userInput:ReviewAskState.Input?,permission:String?,error:String?
    var loaded=false,saved=false,started=false,canDecline=false,unconfirmed=false,complete=false,available=false,chatQuestionIndex=0
    func loadChat(_ request:ConversationStatus.RequestIdentity,id:String,owner:ConversationOwner,api:APIClient)async{}
    func refreshOperation(){}
    struct Link {let isRunning:Bool,pendingPermissionAsk:String,pendingUserInput:String?}
    func loadConnection(_ link:Link,id:String,owner:ConversationOwner,api:APIClient){}
    func filesRefused(for question:ReviewAskState.Question)->Bool {false}
    func submitAnswer(api:APIClient,current:()->Bool,resolved:()->Void){}
    func boxSign(_ question:ReviewAskState.Question)->Undelivered?{nil}
    func wordsChanged(in question:ReviewAskState.Question){}
}
func AgentAskForm(decision:ReviewAskDecision,textLimit:CGFloat,recording:Bool=false,current:()->Bool,reload:()async->Void,resolved:()->Void,optionsMeasured:(CGFloat)->Void)->some View {Unsupported("Permission form")}
func ConversationQueueTray(model:ConversationModel,backend:TicketBackend?,keyboardUp:Bool,card:Bool,changingID:String?,change:(ConversationConfiguration.HeldPrompt,ConversationQueueChange)->Void,edit:(ConversationConfiguration.HeldPrompt)->Void)->some View {Unsupported("Queue")}
extension ResourceHandle {func acquire(){};func release(){}}
extension AppStore.Chief {var launchDefaults:EmployeeConfiguration {.init(model:"Birch",effort:nil)}}
extension ManagerDetail.Agent {var launchConfiguration:EmployeeConfiguration {.init(model:"Birch",effort:nil)}}
extension ChiefResources {static let settings=ChiefRoster()}
extension VoiceRecorder {var transcribing:Bool {false}}
extension TicketDetail {
    var employeeBackend:String {"Birch"}
    var employeeLaunchModel:String? {"Birch"}
    var employeeLaunchReasoningEffort:String? {nil}
    var employeeAccountId:String? {nil}
}
final class FocusReplyLayouts {
    struct Request:Hashable {let sources:Set<String>,baseURL:URL,conversationID:String?,width:CGFloat,scale:CGFloat}
    var previous:ConversationThreadLayout?
    var documents:[String:RegularStaffMarkdownMemo.Styled] {[:]}
    let measuredFor=0
    func display(_ current:ConversationThreadLayout,for request:Request)->ConversationThreadLayout{current}
    func prepare(_ request:Request,layout:ConversationThreadLayout)async->FocusReplyLayouts?{nil}
    func ready(for request:Request)->Bool {true}
}
extension ConversationModel {
    var threadLayout:ConversationThreadLayout {.init(rows:rows,lens:lens)}
    var projectionBuildCount:Int {rows.count}
}
extension Undelivered {var title:String {error}}
extension RegularStaffTheme.Item {static let quiet=RegularStaffTheme.muted}
enum UIResponder {case keyboardWillShowNotification,keyboardWillHideNotification}
extension NotificationCenter {func publisher(for event:UIResponder)->UIResponder{event}}
extension View {func onReceive(_ event:UIResponder,perform:(UIResponder)->Void)->Self{self}}
enum SampleChat {
    static let lines=[
        "Make a poster for the lake.",
        "I have two ideas. One shows a boat at dawn. The other shows the shore in the evening.",
        "Make it a morning scene.",
        "The sun will be just above the trees. A small boat will make the lake look wide.",
        "Leave out the birds.",
        "I kept the sky clear. Do you want the boat in red or white?",
        "White, with a red stripe.",
        "I tried both views with that stripe. The morning light gives the boat a longer shadow.",
        "Use the boat. Keep the sky pale.",
        "I put the boat on the left and left room for the title on the right.",
        "What size is the print?",
        "The print is 30 × 40 cm. It has a white border.",
        "Add a date under the title.",
        "I used 12 June. The small letters line up with the start of the title.",
        "Try a little more blue in the water.",
        "I kept the reflection light and made the far bank darker.",
        "Can I see the new version?",
        "The new lake poster is ready in Review."
    ]
    static var rows:[ConversationRow] {lines.enumerated().map { ConversationRow(id:"lake-\($0.offset)",text:$0.element,own:$0.offset%2==0,note:nil) }}
}
enum ConversationRetention {static let inlineByteLimit=1024*1024}
enum PendingWork {enum State:String {case waiting}}
extension ConnectionWait {var line:String {"Waiting"}}
extension ChatPages {func close(){recording=false}}
extension ConversationBody {var connectionPermission:String? {nil}}
extension ConversationModel.Status {
    var liveToolKey:String? {nil}
    var liveToolProgress:ConversationBodyReference? {nil}
    struct Background {let taskId:String}
    var backgroundTasks:[Background]{[]}
}
extension ConversationModel {
    enum ChatTitle:Equatable {case deleted,title(String)}
    struct PartFailure {let text:String,lost:Bool}
    var status:Status?{lastKnownStatus}
    var hasNewerHistory:Bool{false}
    var waitingForTrim:Bool{false}
    var showDeferredLatest:Bool{false}
    var hiddenWorkTurn:ConversationStatus.BackgroundWork?{nil}
    var items:[ConversationItem]{rows.compactMap{$0.item}}
    var openingWindow:Bool{false}
    var transcriptLoading:Bool{false}
    var transcriptReadFailed:Bool{false}
    var older:ConversationCursor?{nil}
    var loadingOlder:Bool{false}
    var preparingPhoto:Bool{composer.preparingPhoto}
    var expandedBodies:[String:ConversationBody]{[:]}
    var ticketTitles:[String:ChatTitle]{["lake":.title("Lake poster")]}
    struct Credentials {func clearSecrets(){}}
    var credentialDrafts:Credentials{.init()}
    func send(to owner:ConversationOwner)async->Bool {
        guard !composer.draft.trimmingCharacters(in:.whitespacesAndNewlines).isEmpty else{return false}
        rows.append(.init(id:"sent-\(ownSends)",text:composer.draft,own:true,note:nil))
        ownSends+=1
        composer.draft=""
        composer.focusedEditor?.displayDraft("")
        return true
    }
    func setVisibleRows(_ ids:Set<String>){visibleRows=ids}
    func setThreadMoving(_ value:Bool){moving=value}
    func dragStarted(){moving=true}
    func openReadBoundary(active:Bool)->ConversationReadBoundary?{nil}
    func showsWaitingRequest(in rows:[ConversationRow])->Bool{false}
    func isCurrentRequest(_ body:ConversationBody,rowKey:String)->Bool{false}
    func commandName(answeredBy item:ConversationItem)->String?{nil}
    func turnDuration(_ key:String)->Double?{nil}
    func scopeHasOlder(_ item:ConversationItem)->Bool{false}
    func loadOpening(using api:APIClient)async{}
    func returnToLatest(using api:APIClient)async{}
    func loadOlder(using api:APIClient)async{}
    func leaveOpenChat()async{}
    func acknowledgeOpenChat(active:Bool,using api:APIClient)async{}
    func resumeWindowIfReady(followingLatest:Bool){}
    func readTicketTitle(_ id:String,using resources:Resources)async{}
    func loadBody(_ item:ConversationItem,using api:APIClient)async{bodyErrors[item.key] = .init(text:"⚠ Offline preview",lost:false)}
    func loadScope(_ item:ConversationItem,using api:APIClient)async{await loadBody(item,using:api)}
    func toggleScope(_ item:ConversationItem,using api:APIClient)async{await loadBody(item,using:api)}
    func loadEarlierScope(_ item:ConversationItem,using api:APIClient)async{await loadBody(item,using:api)}
    func retry(_ id:String)async{composer.sendError="⚠ Offline preview"}
    func removeFailed(_ id:String){rows.removeAll{$0.messageID==id && $0.undelivered != nil}}
}
extension APIClient {
    func conversationToolDetail(_ id:String,sequence:Int)async throws->String?{throw APIError(status:501)}
    func conversationLiveText(_ id:String,reference:ConversationBodyReference)async throws->String{throw APIError(status:501)}
}
extension ReplyAnswers {static func split(_ source:String)->(words:String,tiles:[KeptAnswers.Summary]){(source,[])}}
extension ArrivingReply {var hasPage:Bool {MessagePageLink.isIn(words)}}
enum ChatPage {static let firstHeight:CGFloat=180}
func LiveHTMLSkeleton()->some View {Unsupported("Live page")}
extension ConversationTypography {static var metadataFont:UIFont{.preferredFont(forTextStyle:.footnote)}}
extension ConversationRow {func filedProposal(in id:String?)->String?{body?.text}}
@Observable final class FiledProposalDecisions {}
func FiledProposalDecisionHosts(model:ConversationModel,openedRows:ConversationOpenedRows,decisions:FiledProposalDecisions)->some View {EmptyView()}
func ConversationFiledProposal(filed:String)->some View {Unsupported("Filed proposal")}
func WorkerRestartButton(ticketID:String,label:String)->some View {Unsupported("Restart")}
func ConversationCredentialCard(request:ConversationBody,drafts:ConversationModel.Credentials,readOnly:Bool,threadOpen:Binding<Bool>)->some View {Unsupported("Credential request")}
func ConversationConnectionRow(row:ConversationBody,model:ConversationModel,readOnly:Bool,open:Binding<Bool>)->some View {Unsupported("Connection request")}
func ConversationFileTile(piece:ConversationBody.Piece,conversationID:String?)->some View {Unsupported(piece.fileName ?? "File")}
func CardHold(excludingLinks:Bool,present:@escaping()->Void)->some Gesture {LongPressGesture().onEnded{_ in present()}}
struct UndeliveredMark:ViewModifier {
    let undelivered:Undelivered?,message:String,signed:Bool
    @Binding var open:Bool
    let run:(Undelivered.Action)->Void
    func body(content:Content)->some View {
        content.overlay {if let undelivered,signed {UndeliveredSign(undelivered:undelivered,open:$open,run:run)}}
    }
}
extension EnvironmentValues {
    @Entry var wholeMessageCopy: (() -> Void)? = nil
}
extension Resources {func read(_ manager:ManagerDetail)async throws->ManagerDetail {manager}}
