import UIKit
import SwiftUI
import Foundation


extension RegularStaffTheme.Web {static let pageTitleSize:CGFloat=26}
extension ViewOwner {init(kind:String,id:String){self.init()}}
extension View {func navigationDemand(_ key:String,selected:ViewOwner)->Self{self}}
extension PageFrame {var inReview:Bool{false}}
struct TicketBlocker {let ticketId:String,title:String;var archived:Bool?}
struct BlockerSummary {let blockedBy:[TicketBlocker]}
struct FieldApproval {
    let wasSentBack=false,commandFailed=false
    struct Returned {let filesWithoutCopy:[String]}
    var sentBack:Returned?
}
extension ReviewWords {static func passed(_ approval:FieldApproval,label:String?)->String{label ?? "Approved"}}
extension TicketDetail {
    var recordSha256:String{"sample"}
    var workerType:String?{"design"}
    var workflow:TicketWorkerType?{WorkerSample.workflow}
    var isCommandStage:Bool{false}
    var employeeConfigurationEditable:Bool{false}
    var machineName:String?{"Studio"}
    var managerArchivedAt:Double?{nil}
    var conversationId:String?{"demo"}
    var workerErrorReason:String?{nil}
    var githubWait:String?{nil}
    var blockerSummary:BlockerSummary?{nil}
    var recap:String{"Check the lake poster."}
    var recapRequestedAt:Double?{nil}
    var unresolvedDecisionFeedback:[String]?{nil}
    var stageReviewers:[String:Principal]?{nil}
    var fieldApprovals:[String:FieldApproval]{["brief":.init()]}
    var sentBackNotes:[String:String]?{nil}
    var approvalLabels:[String:String]?{nil}
    @MainActor var fieldValues:[String:String]{WorkerSample.shared.results}
    func restarted(since earlier:TicketDetail?,rerun:Bool)->Bool{false}
}
@Observable final class WorkerSample {
    static let shared=WorkerSample()
    nonisolated static let workflow:TicketWorkerType = {
        let fields:[TicketWorkerType.Field]=[.init(id:"brief",label:"Brief"),.init(id:"sketch",label:"Sketch"),.init(id:"proof",label:"Proof"),.init(id:"print",label:"Print")]
        return .init(workerType:"design",label:"Design",stages:fields.map{.init(id:$0.id,label:$0.label,gatingField:$0.id,isTerminal:false,ownershipMode:"worker")},fields:fields)
    }()
    var results=["brief":"Draw a **lake poster** with a white boat and a red stripe."]
}
struct TicketPresentation {
    let ticket:TicketDetail,manifest:TicketWorkerType,live:DemoPresentation.TaskRow?
    var currentField:String? {manifest.stages.first{$0.id==ticket.stage}?.gatingField}
    var runsCommand:Bool{false}
    func isComplete(_ field:String)->Bool {ticket.fieldApprovals[field] != nil}
    func currentMark(health:ExecutorHealth?)->TicketRowMark?{nil}
}
struct TicketFieldBody {let value:String;var card:ProposalCard?,pages:[ShownPage]?,editableText:String?}
extension Resources {
    func handle(_ entry: ResourceRegistration<TicketRead>) -> ResourceHandle<TicketRead> {
        .init(value:TicketRead())
    }
    func handle(_ entry: ResourceRegistration<TicketWorkerTypes>) -> ResourceHandle<TicketWorkerTypes> {
        .init(value:.init(workerTypes:[WorkerSample.workflow]))
    }
    // Read the same wire format with the app's complete models. Only the transport is offline.
    func handle(_ entry: ResourceRegistration<TicketCode>) -> ResourceHandle<TicketCode> {
        let wire = #"{"repositories":[{"name":"Lake studio","folder":null,"state":"ready","unpushedFiles":1,"pullRequests":[]}]}"#
        return .init(value:try! APIClient.decoder().decode(TicketCode.self, from: Data(wire.utf8)))
    }
    @MainActor func handle(_ entry: ResourceRegistration<TicketFieldBody>) -> ResourceHandle<TicketFieldBody> {
        let field=entry.key.split(separator:"/").last.map(String.init) ?? ""
        return .init(value:.init(value:WorkerSample.shared.results[field] ?? ""))
    }
}
extension TicketProposal {
    var proposalID:Int{1}
    var body:String{""}
    var field:String{"sketch"}
    var pages:[ShownPage]?{nil}
    var card:ProposalCard?{nil}
    var isBrief:Bool{false}
}
extension APIClient {
    @MainActor func ticketField(_ id:String,field:String)async throws->TicketFieldBody {
        .init(value:WorkerSample.shared.results[field] ?? "")
    }
}
struct WorkerErrorPresentation {
    let reason:String,feedback:[String],machine:String
    var explanation:String {reason}
    var line:String{reason}
    let uncertain=false
}
struct CommandErrorPresentation {
    let reason:String
    struct File {let href:String,label:String}
    var file:File?,ends:String?
    var explanation:String {reason}
    var line:String{reason}
}
@Observable final class TicketDecisionState {let noteAttachments=ComposerDraft();let noteFocused=false,pending=false;var busyAction:String?}
struct TicketDecisionHost:ViewModifier {
    let presentation:TicketPresentation,decision:TicketDecisionState,refresh:()async->Void
    func body(content:Content)->some View{content}
}
struct AnswersScope {let server:String,ticketID:String,proposal:TicketProposal}
extension EnvironmentValues {
    @Entry var answersScope: AnswersScope? = nil
}
struct DecisionScopeChange {func save(api:APIClient,ticket:TicketDetail,holder:Principal?,note:String)async throws {throw APIError(status:501)}}
func ReviewMoveSheet(ticket:TicketDetail,save:(TicketDetail,Principal?,String)async throws->Void,found:(TicketDetail,Principal?)async->Void)->some View {Unsupported("Review move")}
func StageReviewerSheet(ticket:TicketDetail,stage:String,save:(TicketDetail,Principal?)async throws->Void,found:(TicketDetail,Principal?)async->Void)->some View {Unsupported("Reviewer change")}
func TicketActionsSheet(ticketID:String,ticket:TicketDetail,manifest:TicketWorkerType?,client:APIClient,onDeleted:()->Void,refresh:()async->Void)->some View {Unsupported("Worker actions")}
func CommandApprovalStep(ticket:TicketDetail)->some View {Group{if ticket.isCommandStage {Unsupported("Command approval")}}}
func TicketDecisionDock(presentation:TicketPresentation,proposal:TicketProposal,decision:TicketDecisionState)->some View {Unsupported("Worker decision")}
func TicketWorkerSetup(ticket:TicketDetail,refresh:()async->Void)->some View {Unsupported("Worker setup")}
extension ResourceEntry {var revision:String? {"demo"}}
extension TicketDetail {var isBacklogged:Bool{false}}
extension RegularStaffTheme.Web {
    static let success=Color(hex:0x49772e),reviewerPressed=Color(hex:0x1f46e0),hover=Color(hex:Paper.hover)
}
extension View {
    func selectionDisabled(_ disabled:Bool)->some View {self.disabled(disabled)}
    func textLink()->some View {foregroundStyle(RegularStaffTheme.accent)}

}
extension Font { init(_ ui:UIFont){self=Font.system(size:ui.pointSize,weight:ui.weight)} }

extension Resources {
    func handle(_ key: ResourceRegistration<ArtifactPage>) -> ResourceHandle<ArtifactPage> {
        let file = ArtifactEntry(key: "lake", path: "Lake poster.md", label: "Lake poster.md",
                                 kind: "file", href: nil, directory: nil, childCount: 0)
        return .init(value: .init(revision: "demo", directory: "", offset: 0, total: 1, entries: [file]))
    }
}
