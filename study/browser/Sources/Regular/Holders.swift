import SwiftUI
import Foundation

// Sample replies from the home. No connection or write goes to a service.
extension ChiefRosterEntry {
    init(){self.init(label:"The Boss",recap:"The poster is ready for review. Lake studio has the next draft.",conversationSignal:nil)}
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
func AfterSidebarClose<C:View>(@ViewBuilder _ content:()->C)->C {content()}
extension APIClient {
}
extension ReviewSavedWork {
    static let sample=ReviewSavedWork()
}
extension Environment where Value == ReviewSavedWork? {
    init(_ type:ReviewSavedWork.Type) {self.init(_embedded:{_ in ReviewSavedWork.sample})}
}
extension UIAction {
    struct Attribute:OptionSet {let rawValue:Int;static let disabled=Self(rawValue:1)}
    convenience init(title:String,image:UIImage?,attributes:Attribute,handler:@escaping (UIAction)->Void){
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
    func deleteTicketAfterQuestion(_ id:String,title:String)async->Bool {false}
}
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

// These are the offline readings for the same empty documents and the same
// staff portraits used for the phone captures. The app builds the rows.
extension ResourceOwner {
    func handle(_ registration: ResourceRegistration<AvatarsResponse>) -> ResourceHandle<AvatarsResponse> {
        let wizard = Avatar(character: "wizard", eyes: "deadpan")
        let sample = AvatarEntry(id: "lake", avatar: wizard, avatarDefault: wizard,
                                 colour: "colour-gold", colourDefault: "colour-gold")
        return .init(value: .init(chief: sample, managers: [sample]), resourceKey: registration.key)
    }

    func handle(_ registration: ResourceRegistration<HolderPage>) -> ResourceHandle<HolderPage> {
        .init(value: .init(page: nil, pageRevision: 0), resourceKey: registration.key)
    }

    func handle(_ registration: ResourceRegistration<PageReadings>) -> ResourceHandle<PageReadings> {
        .init(value: .init(pageId: "lake", revision: 0, status: "ready", statusDate: "2026-12-30",
                           nextRefreshAt: 0, values: [], sources: [], charts: [:]),
              resourceKey: registration.key)
    }
}
