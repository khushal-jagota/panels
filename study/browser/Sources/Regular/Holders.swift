import SwiftUI
import Foundation

// Sample replies from the home. No connection or write goes to a service.
struct OpenedRead {}
final class ResourceEntry { let publication=1, server="demo" }
extension ResourceHandle {
    var answered:Bool {true}
    func open()->OpenedRead {.init()}
    func refreshAfterServerChange()async {}
}
struct ChiefRoster {let chiefOfStaff=ChiefRosterEntry()}
struct ChiefRosterEntry {
    let label="The Boss",recap="The poster is ready for review. Lake studio has the next draft."
    var recapRequestedAt:Double? {nil}
}
extension ChiefResources {static let roster=ChiefRoster()}
extension AppStore.Chief {
    var label:String {ChiefRosterEntry().label}
    var recap:String {ChiefRosterEntry().recap}
    var recapRequestedAt:Double? {nil}
}
struct ManagerDetail {
    let id:String
    var title:String {"Lake studio"}
    let recap="The blue lake poster is ready. The team is checking the print size."
    var recapRequestedAt:Double? {nil}
    let settled=false
    struct Agent {let conversationId="lake"}
    let manager=Agent(),artifacts=[ManagedArtifact]()
}
struct ManagerDocumentContent {var recap:String?,recapRequestedAt:Double?;let machineId="studio"}
extension ManagerResources {
    static func detail(_ id:String)->ManagerDetail {.init(id:id)}
    static func content(_ id:String)->ManagerDocumentContent {.init()}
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
enum TicketFilter:String {case backlogged,done,active}
enum HolderTicketResources {
    static func page(_ holder:PageHolder,filter:TicketFilter,offset:Int)->TicketsResponse {
        .init(tickets:[],page:.init(matchCount:0,returnCount:0,limit:30,offset:0,complete:true,nextOffset:nil))
    }
}
struct ActiveTickets {
    struct Page {let total:Int, rows:[TicketSummary];var next:String? {nil}}
    let pages:[WorkerGroup:Page]
    static func read(_ holder:PageHolder,group:WorkerGroup?=nil,after:String?=nil)->Self {
        let task=TicketSummary(machineId:"studio",machineName:"Studio",id:"poster",title:"Lake poster",workerType:"Design",stage:"needs_sketch",ticketStatus:"assigned",group:"assigned",isBacklogged:false,blocked:false,recapPreview:"Check the lake poster.",activityAt:0,projectId:nil,project:nil,manager:nil,managerId:nil,managerTitle:nil,awaitingReply:false,awaitingAnswer:false,awaitingApproval:false,awaitingAgentApproval:false,assigned:true,agentState:"idle",conversationSignal:nil)
        return Self(pages:[.yours:.init(total:1,rows:[task])])
    }
    static func rows(_ pages:[Page],retaining:[Page])->[TicketSummary]{pages.flatMap{$0.rows}}
}
extension ViewTicketValue.StageDisplay {var label:String{title}}
struct ManagerTicket {
    let id="poster",title="Lake poster",stage="needs_sketch",recapPreview="",agentState="idle"
    let awaitingApproval=false,awaitingAgentApproval=false,awaitingAnswer=false,assigned=true
    var machineId:String?,machineName:String?,locale:String?,group:String?,activityAt:Double?,conversationSignal:ConversationSignal?,stageDisplay:ViewTicketValue.StageDisplay?,integrityError:TicketIntegrityIssue?
}
extension ReviewSavedWork {
    static func decidedTickets(in items:[ReviewItem],decisions:[String])->Set<String>{[]}
    func decisions(_ home:String)->[String]{[]}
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
enum NavigationScope {case child;static func children(of holder:PageHolder)->Self{.child}}
extension View {
    func navigationDemand(_ key:String,selected:PageHolder?=nil,windows:[NavigationScope])->Self{self}
}
extension PageFrame {var openChat:ConversationOwner? {nil};var chats:[Int:ConversationOwner]{[:]};var turning:Bool{false};var openChatAt:Int? {nil};func closeChat(){}}
enum RecapWait {static let limit=60.0;static func label(requestedAt:Double,now:Date)->String?{nil}}
extension APIClient {
    struct Note {var recapNote:String?}
    func requestRecap(target:Principal)async throws->Note {.init(recapNote:"Local preview. No request sent.")}
}
extension AvatarDrafts {
    func set(_ owner:AvatarOwner,_ draft:AvatarLook){drafts[owner]=draft}
    func clear(_ owner:AvatarOwner){drafts[owner]=nil}
}
extension APIClient {
    @MainActor func saveAvatar(_ owner:AvatarOwner,_ look:AvatarLook,entry:AvatarEntry)async throws {AvatarDrafts.shared.saved[owner]=look}
}
extension ReviewSavedWork {
    static let sample=Self()
}
extension Environment where Value == ReviewSavedWork? {
    init(_ type:ReviewSavedWork.Type) {self.init(_embedded:{_ in ReviewSavedWork.sample})}
}
struct ArtifactDocument {}
func ArtifactShareSheet(document:ArtifactDocument)->some View {Unsupported("Sharing")}
func ArtifactListView(owner:ArtifactOwner,count:Int)->some View {Unsupported("File list")}
extension ArtifactTarget {
    static func from(entry:ArtifactEntry,owner:ArtifactOwner,baseURL:URL)->Self? {.init(title:entry.label,id:entry.path)}
    func previewURL(baseURL:URL)->URL{baseURL}
}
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
extension RegularStaffTheme.Web {
    static let raised=RegularStaffTheme.raised,faint=RegularStaffTheme.faint,selected=button,smallSize:CGFloat=13
}
extension RegularStaffTheme.PageKit {
    struct Palette {var fill:Color}
    static let avatarColours=AvatarCatalog.colours.map{_ in Palette(fill:RegularStaffTheme.Web.button)}
}
extension AvatarCatalog {
    static func shuffled(for owner:AvatarOwner,from avatar:Avatar,colour:String,in response:AvatarsResponse)->Avatar? {Avatar(character:AvatarCatalog.charactersShown.randomElement() ?? avatar.character,eyes:avatar.eyes)}
}
extension UIPasteboard {
    var url:URL? { get {string.flatMap {URL(string:$0)}} set {string=newValue?.absoluteString} }
}
extension ArtifactTarget.Kind {var symbol:String {"doc"}}
enum ContextShape {case contextMenuPreview}
extension View {
    func contentShape<S:Shape>(_ kind:ContextShape,_ shape:S)->Self {self}
    func listRowSeparatorTint(_ color:Color)->Self {self}
}
extension TicketDetail {var startingBranch:String? {nil}}
extension ManagerDocumentContent {var key:String {"manager"}}
extension APIClient {
    func artifactURL(_ target:ArtifactTarget)throws->URL {throw APIError(status:501)}
    func get(_ path:String)async throws->ManagerDocumentContent {.init()}
    func setTicketBacklogged(_ ticket:TicketDetail,backlogged:Bool)async throws {throw APIError(status:501,message:"Unsupported in preview")}
    func setManagerSettled(_ id:String,settled:Bool)async throws {throw APIError(status:501,message:"Unsupported in preview")}
    func recheckWorkerCleanup(_ id:String)async throws->String {"Unsupported in preview"}
    func deleteTicketAfterQuestion(_ id:String,title:String)async->Bool {false}
    func setStartingBranch(_ id:String,branch:String?)async throws {throw APIError(status:501)}
}
extension AppStore {
    struct Archives {var failures:[String:String]=[:]}
    var archives:Archives {.init()}
    func archivedAt(_ id:String)->Double? {nil}
    func archiveManager(_ id:String)async {}
}
enum ConnectQuestion {static func tell(_ title:String,_ message:String)async {}}
func StartingBranchSheet(current:String?,save:@escaping (String?)async throws->Void)->some View {Unsupported("Branch change")}
extension UIImage {init?(systemName:String) {self.init(local:systemName)}}
extension RegularStaffTheme.TypeScale {static let body=Font.body}
