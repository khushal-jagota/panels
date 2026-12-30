import SwiftUI
import Foundation

// Sample replies from the home. No connection or write goes to a service.
extension ChiefRosterEntry {
    init(){self.init(label:"The Boss",recap:"The poster is ready for review. Lake studio has the next draft.",conversationSignal:nil)}
}
extension AppStore.Chief {
    var label:String {ChiefRosterEntry().label}
    var recap:String {ChiefRosterEntry().recap}
    var recapRequestedAt:Double? {nil}
}
enum DemoManagers {
    static func detail(_ id:String)->ManagerDetail {
        .init(id:id,title:"Lake studio",project:nil,projectId:nil,
              recap:"The blue lake poster is ready. The team is checking the print size.",
              conversationSignal:nil,settled:false,
              manager:.init(agentKey:"studio",conversationId:"lake",launchConfiguration:.sample("Birch")),
              tickets:[],artifacts:[],conversationHistory:[])
    }
}
extension AppStore {
    var managers:[ManagerSummary]{[]}
    struct Work {let parentKind:String,parentId:String,group:String}
    var workingTickets:[Work]? {[]}
    func withLiveMarks(_ rows:[TicketSummary])->[TicketSummary]{rows}
    func chiefStamp()->String? {"chief"}
    func managerStamp(_ id:String)->String? {id}
    func executorHealth(_ id:String?)->ExecutorHealth? {nil}
}
enum DemoTickets {
    static func page(_ holder:PageHolder,filter:TicketFilter,offset:Int)->TicketsResponse {
        .init(tickets:[],page:.init(matchCount:0,returnCount:0,limit:30,offset:0,complete:true,nextOffset:nil))
    }
}
extension ActiveTickets {
    init(demo:Void) {
        let task=TicketSummary(machineId:"studio",machineName:"Studio",id:"poster",title:"Lake poster",workerType:"Design",stage:"needs_sketch",ticketStatus:"assigned",group:"assigned",isBacklogged:false,blocked:false,recapPreview:"Check the lake poster.",activityAt:0,projectId:nil,project:nil,manager:nil,managerId:nil,managerTitle:nil,awaitingReply:false,awaitingAnswer:false,awaitingApproval:false,awaitingAgentApproval:false,assigned:true,agentState:"idle",conversationSignal:nil)
        pages=[.yours:.init(total:1,tickets:[task],next:nil)]
    }
}
extension ReviewSavedWork {
}
struct PageSessionRoute {
    func holder(_ holder:PageHolder,api:APIClient,resources:Resources)->PageSession {.init()}
}
final class PageSession {
    var page:PageJSON?,readError:String?
    func acquire(){}
    func release(){}
    func readAfterFirst()async {}
    func refresh(afterServerChange:Bool=false)async {}
}
enum PageResources {
    static func holder(_ holder:PageHolder)->ResourceRegistration<HolderPage>{.init(key:"holder")}
    static func holderReadings(_ holder:PageHolder,part:Int)->ResourceRegistration<PageReadings>{.init(key:"readings")}
}
extension PagePresentation {
    static func drawn(_ blocks:[PageJSON])->[PageJSON]{blocks}
    static func standsAboveTickets(_ block:PageJSON)->Bool {false}
}
func PageBlocks(blocks:[PageJSON],session:PageSession)->some View {Unsupported("Document blocks")}
func PageSaveFailure(session:PageSession)->some View {Group {if let error=session.readError {Unsupported(error)}}}
func ButtonsAboveTickets<C:View>(@ViewBuilder _ content:()->C)->C {content()}
func AfterSidebarClose<C:View>(@ViewBuilder _ content:()->C)->C {content()}
struct PageActionAnswers:ViewModifier {func body(content:Content)->some View{content}}
extension View {
}
extension PageFrame {var openChat:ConversationOwner? {nil};var chats:[Int:ConversationOwner]{[:]};var turning:Bool{false};var openChatAt:Int? {nil};func closeChat(){}}
extension APIClient {
}
extension AvatarDrafts {
    func set(_ owner:AvatarOwner,_ draft:AvatarLook){drafts[owner]=draft}
    func clear(_ owner:AvatarOwner){drafts[owner]=nil}
}
extension APIClient {
    @MainActor func saveAvatar(_ owner:AvatarOwner,_ look:AvatarLook,entry:AvatarEntry)async throws {AvatarDrafts.shared.saved[owner]=look}
}
extension ReviewSavedWork {
    static let sample=ReviewSavedWork()
}
extension Environment where Value == ReviewSavedWork? {
    init(_ type:ReviewSavedWork.Type) {self.init(_embedded:{_ in ReviewSavedWork.sample})}
}
func ArtifactShareSheet(document:ArtifactDocument)->some View {Unsupported("Sharing")}
func ArtifactListView(owner:ArtifactOwner,count:Int)->some View {Unsupported("File list")}
extension APIClient {func artifactDocument(_ target:ArtifactTarget)async throws->ArtifactDocument{.init()}}
extension EnvironmentValues {
    @Entry var selectionMenuAction: UIAction? = nil
}
extension UIAction {
    struct Attribute:OptionSet {let rawValue:Int;static let disabled=Self(rawValue:1)}
    init(title:String,image:UIImage?,attributes:Attribute,handler:@escaping (UIAction)->Void){
        self.init(title:title,image:image.map{Icon(systemName:$0.name)},action:handler)
    }
}
extension String {
    func localizedCaseInsensitiveCompare(_ other:String)->ComparisonResult {
        let a=lowercased(),b=other.lowercased()
        return a==b ? .orderedSame : a<b ? .orderedAscending:.orderedDescending
    }
}
extension Font.TextStyle {static var title1:Self {.title}}
extension AvatarCatalog {
    static func shuffled(for owner:AvatarOwner,from avatar:Avatar,colour:String,in response:AvatarsResponse)->Avatar? {Avatar(character:AvatarCatalog.charactersShown.randomElement() ?? avatar.character,eyes:avatar.eyes)}
}
extension UIPasteboard {
    var url:URL? { get {string.flatMap {URL(string:$0)}} set {string=newValue?.absoluteString} }
}
enum ContextShape {case contextMenuPreview}
extension View {
    func contentShape<S:Shape>(_ kind:ContextShape,_ shape:S)->Self {self}
    func listRowSeparatorTint(_ color:Color)->Self {self}
}
extension APIClient {
    func artifactURL(_ target:ArtifactTarget)throws->URL {baseURL.appendingPathComponent(target.path)}
    func deleteTicketAfterQuestion(_ id:String,title:String)async->Bool {false}
}
extension AppStore {
    struct Archives {var leaving=Set<String>();var failures:[String:String]=[:]}
    var archives:Archives {.init()}
    func archivedAt(_ id:String)->Double? {nil}
    func archiveManager(_ id:String)async {}
}
enum ConnectQuestion {static func tell(_ title:String,_ message:String)async {}}
func StartingBranchSheet(current:String?,save:@escaping (String?)async throws->Void)->some View {Unsupported("Branch change")}
extension UIImage {init?(systemName:String) {self.init(local:systemName)}}
extension ResourceOwner {
    func handle<T>(_ seed:T)->ResourceHandle<T> {.init(value:seed)}
    func handle(_ key:ResourceRegistration<ChiefRoster>)->ResourceHandle<ChiefRoster>{
        .init(value:.init(chiefOfStaff:.init()))
    }
    func handle(_ key:ResourceRegistration<ManagerDetail>)->ResourceHandle<ManagerDetail>{
        .init(value:DemoManagers.detail("lake"))
    }
    func handle(_ key:ResourceRegistration<ManagerDocumentContent>)->ResourceHandle<ManagerDocumentContent>{
        .init(value:.init(recap:"The blue lake poster is ready. The team is checking the print size.",machineId:"studio"))
    }
    func handle(_ key:ResourceRegistration<MachineCatalog>)->ResourceHandle<MachineCatalog>{
        .init(value:DemoMachines.machines)
    }
    func handle(_ key:ResourceRegistration<ExecutorHealth>)->ResourceHandle<ExecutorHealth>{
        .init(value:DemoMachines.executorHealth(String(key.key.split(separator:"=").last ?? "")))
    }
    func handle(_ key:ResourceRegistration<ActiveTickets>)->ResourceHandle<ActiveTickets>{
        .init(value:ActiveTickets(demo:()))
    }
    func handle(_ key:ResourceRegistration<TicketsResponse>)->ResourceHandle<TicketsResponse>{
        .init(value:DemoTickets.page(.chief,filter:.active,offset:0))
    }
}
