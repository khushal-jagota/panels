import Foundation
import SwiftUI
enum BrowserKeyboard {static func dismiss(){ /* Safari blurs on the toolbar pointer event. */ }}
@Observable final class StaffData {
    static let shared=StaffData()
    var preferences = SettingsNotifications(subjects:[.init(key:"studio",label:"Lake studio",types:[.init(id:"review",label:"Review",description:"A card needs a decision.",enabled:true)])])
    var models=[LaunchModelOwner:EmployeeConfiguration]()
    var settings=false
    var connections=false
    var skills:[ManagedSkill]=[
        ManagedSkill(name:"panels-chief",description:"Plan the work for the studio.",markdownBody:"Choose the next poster and send the brief to the Manager."),
        ManagedSkill(name:"panels-manager",description:"Keep the team on schedule.",markdownBody:"Ask for a **sketch** before the final artwork."),
        ManagedSkill(name:"panels-worker",description:"Complete one task.",markdownBody:"Read the brief and check the result."),
    ] + SampleType.samples.map{ManagedSkill(name:$0.label.lowercased(),description:$0.label+" for Lake studio",markdownBody:"Check the **lake poster** at phone size.")}
    var programs=AgentPrograms(programs:[AgentProgram(program:"birch",label:"Birch",modes:[.init(id:"ask",label:"Ask",detail:"Ask before edits."),.init(id:"edit",label:"Edit",detail:"Allow local edits.")],mode:"ask",detail:nil,installed:true,working:0,takesChange:"now",missingSandbox:[])])
}
extension Resources {
    @MainActor func handle(_ entry:ResourceRegistration<AgentPrograms>)->ResourceHandle<AgentPrograms>{.init(value:StaffData.shared.programs)}
}
extension ResourceHandle where Value==AgentPrograms {
    @MainActor func accept(_ saved:Value){StaffData.shared.programs=saved}
}
extension APIClient {
    @MainActor func reviewWrite(_ path:String,method:String,body:SaveSkillEdit)async throws {
        let data=StaffData.shared
        guard let i=data.skills.firstIndex(where:{path=="/api/skills/"+$0.name}) else{throw APIError(status:404)}
        let old=data.skills[i]
        data.skills[i]=ManagedSkill(name:old.name,description:body.key == .description ? body.text : old.description,
                                    markdownBody:body.key == .description ? old.markdownBody : body.text)
    }
}
struct LocalProgramChange:Decodable {let programs:[String:String]}
extension ResourceHandle where Value==SettingsNotifications {
    @MainActor func accept(_ saved:Value){StaffData.shared.preferences=saved}
}
extension ResourceHandle where Value==SettingsDangerousMode {
    @MainActor func accept(_ saved:Value){StaffData.shared.connections=saved.enabled}
}
