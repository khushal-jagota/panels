import UIKit
import SwiftUI
import Foundation


extension View {func navigationDemand(_ key:String,selected:ViewOwner)->Self{self}}
extension PageFrame {var inReview:Bool{false}}
@Observable final class WorkerSample {
    static let shared=WorkerSample()
    nonisolated static let workflow:TicketWorkerType = {
        let fields:[TicketWorkerType.Field]=[.init(id:"brief",label:"Brief"),.init(id:"sketch",label:"Sketch"),.init(id:"proof",label:"Proof"),.init(id:"print",label:"Print")]
        return .init(workerType:"design",label:"Design",stages:fields.map{.init(id:$0.id,label:$0.label,gatingField:$0.id,isTerminal:false,ownershipMode:"worker")},fields:fields)
    }()
    static func fieldBody(_ field:String) -> TicketFieldBody {
        let wire = ["ticketId":"poster","field":field,"revision":"demo","value":shared.results[field] ?? ""]
        return try! APIClient.decoder().decode(TicketFieldBody.self,from:JSONEncoder().encode(wire))
    }
    var results=["brief":"Draw a **lake poster** with a white boat and a red stripe."]
}
extension Resources {
    func handle(_ entry: ResourceRegistration<TicketRead>) -> ResourceHandle<TicketRead> {
        let wire = #"{"locale":"vps","machineId":"studio","machineName":"Studio","id":"poster","title":"Lake poster","workerType":"design","employeeBackend":"Birch","employeeLaunchModel":"Birch","employeeConfigurationEditable":false,"stage":"sketch","ticketStatus":"assigned","isBacklogged":false,"blocked":false,"ceiling":"sketch","ceilingHolder":{"kind":"chief","id":"chief"},"manager":{"kind":"manager","id":"lake"},"managerId":"lake","managerTitle":"Lake studio","conversationId":"demo","recap":"Check the lake poster.","recordSha256":"sample","fieldValues":{"brief":"Draw a **lake poster** with a white boat and a red stripe."},"fieldApprovals":{"brief":{"method":"approved","principal":{"kind":"chief","id":"chief"},"displayLabel":"Approved"}}}"#
        return .init(value:try! APIClient.decoder().decode(TicketRead.self, from:Data(wire.utf8)))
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
        return .init(value:WorkerSample.fieldBody(field))
    }
}
extension APIClient {
}
@Observable final class TicketDecisionState {let noteAttachments=ComposerDraft();let noteFocused=false,pending=false;var busyAction:String?}
struct TicketDecisionHost:ViewModifier {
    let presentation:TicketPresentation,decision:TicketDecisionState,refresh:()async->Void
    func body(content:Content)->some View{content}
}
extension EnvironmentValues {
}
func ReviewMoveSheet(ticket:TicketDetail,save:(TicketDetail,Principal,String)async throws->Void,found:(TicketDetail,Principal?)async->Void)->some View {Unsupported("Review move")}
func StageReviewerSheet(ticket:TicketDetail,stage:String,save:(TicketDetail,Principal?)async throws->Void,found:(TicketDetail,Principal?)async->Void)->some View {Unsupported("Reviewer change")}
func TicketActionsSheet(ticketID:String,ticket:TicketDetail,manifest:TicketWorkerType?,client:APIClient,onDeleted:()->Void,refresh:()async->Void)->some View {Unsupported("Worker actions")}
func CommandApprovalStep(ticket:TicketDetail)->some View {Group{if ticket.isCommandStage {Unsupported("Command approval")}}}
func TicketDecisionDock(presentation:TicketPresentation,proposal:TicketProposal,decision:TicketDecisionState)->some View {Unsupported("Worker decision")}
func TicketWorkerSetup(ticket:TicketDetail,refresh:()async->Void)->some View {Unsupported("Worker setup")}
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
