import Foundation
import SwiftUI
extension RoleName {static let manager="Manager"}
enum HomeNeed {static let message="This action needs a newer home"}
extension ServerReadFailure {var status:Int? {nil}}
enum BrowserKeyboard {static func dismiss(){ /* Safari blurs on the toolbar pointer event. */ }}
struct ManagedSkill {let name:String;var description:String, markdownBody:String}
struct SettingsSkills {let skills:[ManagedSkill]}
struct SettingsDangerousMode:Codable {let enabled:Bool}
@Observable final class StaffData {
    static let shared=StaffData()
    var models=[LaunchModelOwner:EmployeeConfiguration]()
    var settings=false
    var connections=false
    var skills:[ManagedSkill]=[
        ManagedSkill(name:"panels-chief",description:"Plan the work for the studio.",markdownBody:"Choose the next poster and send the brief to the Manager."),
        ManagedSkill(name:"panels-manager",description:"Keep the team on schedule.",markdownBody:"Ask for a **sketch** before the final artwork."),
        ManagedSkill(name:"panels-worker",description:"Complete one task.",markdownBody:"Read the brief and check the result."),
    ] + SettingsWorker.samples.map{ManagedSkill(name:$0.label.lowercased(),description:$0.label+" for Lake studio",markdownBody:"Check the **lake poster** at phone size.")}
    var programs=AgentPrograms(programs:[AgentProgram(program:"birch",label:"Birch",modes:[.init(id:"ask",label:"Ask",detail:"Ask before edits."),.init(id:"edit",label:"Edit",detail:"Allow local edits.")],mode:"ask",detail:nil,installed:true,working:0,takesChange:"now",missingSandbox:[])])
}
extension SettingsWorkers {
    @MainActor struct Chief {var launchDefaults:SettingsModelWords {StaffData.shared.models[.boss] ?? .init(model:"Birch",effort:nil)};let label="The Boss",skill=StaffData.shared.skills[0]}
    @MainActor var chiefOfStaff:Chief {.init()}
}
extension SettingsResources {
    @MainActor static var managerDefaults:SettingsModelWords {StaffData.shared.models[.manager] ?? .init(model:"Cedar",effort:nil)}
    @MainActor static var skills:SettingsSkills {.init(skills:StaffData.shared.skills)}
    @MainActor static var dangerousMode:SettingsDangerousMode {.init(enabled:StaffData.shared.settings)}
}
extension SettingsModelWords {
    init(_ value:EmployeeConfiguration,in backend:TicketBackend?,backendLabel:String){self=value}
}
extension Resources {
    @MainActor func handle(_ entry:ResourceRegistration<AgentPrograms>)->ResourceHandle<AgentPrograms>{.init(value:StaffData.shared.programs)}
}
extension ResourceHandle where T==AgentPrograms {
    @MainActor func accept(_ saved:T){StaffData.shared.programs=saved}
}
extension APIClient {
    @MainActor func reviewWrite(_ path:String,method:String,body:SaveSkillEdit)async throws {
        let data=StaffData.shared
        guard let i=data.skills.firstIndex(where:{path=="/api/skills/"+$0.name}) else{throw APIError(status:404)}
        if body.key == .description {data.skills[i].description=body.text}
        else {data.skills[i].markdownBody=body.text}
    }
}
@MainActor @Observable final class DangerousModeEditor {
    var error:String?=nil
    var isSaving=false
    var connectionsOnly=false
    static func connections()->DangerousModeEditor {let edit=DangerousModeEditor();edit.connectionsOnly=true;return edit}
    func resetError(){error=nil}
    func save(enabled:Bool,using:APIClient,resources:Resources)async {
        if connectionsOnly {StaffData.shared.connections=enabled}
        else {StaffData.shared.settings=enabled}
    }
    func retry(using:APIClient,resources:Resources)async {}
}
extension RegularStaffTheme {static let selectedPart=accent.opacity(0.14)}
struct LocalProgramChange:Decodable {let programs:[String:String]}
