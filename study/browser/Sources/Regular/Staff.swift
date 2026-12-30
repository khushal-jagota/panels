import Foundation
import SwiftUI
enum BrowserKeyboard {static func dismiss(){ /* Safari blurs on the toolbar pointer event. */ }}
@Observable final class StaffData {
    static let shared=StaffData()
    var preferences = SettingsNotifications(subjects:[.init(key:"studio",label:"Lake studio",types:[.init(id:"review",label:"Review",description:"A card needs a decision.",enabled:true)])])
    var models=[LaunchModelOwner:EmployeeConfiguration]()
    var skills:[ManagedSkill]=[
        ManagedSkill(name:"panels-chief",description:"Plan the work for the studio.",markdownBody:"Choose the next poster and send the brief to the Manager."),
        ManagedSkill(name:"panels-manager",description:"Keep the team on schedule.",markdownBody:"Ask for a **sketch** before the final artwork."),
        ManagedSkill(name:"panels-worker",description:"Complete one task.",markdownBody:"Read the brief and check the result."),
    ] + SampleType.samples.map{ManagedSkill(name:$0.label.lowercased(),description:$0.label+" for Lake studio",markdownBody:"Check the **lake poster** at phone size.")}
    var programs=AgentPrograms(programs:[AgentProgram(program:"birch",label:"Birch",modes:[.init(id:"ask",label:"Ask",detail:"Ask before edits."),.init(id:"edit",label:"Edit",detail:"Allow local edits.")],mode:"ask",detail:nil,installed:true,working:0,takesChange:"now",missingSandbox:[])])
}
// Keep the same handle across reads so ResourceHandle.accept publishes
// a local edit through the app's own resource cache.
@MainActor private enum StaffSamples {
    static let programs = ResourceHandle(value: StaffData.shared.programs, resourceKey: SettingsResources.agentPrograms.key)
    static let notifications = ResourceHandle(value: StaffData.shared.preferences, resourceKey: SettingsResources.notifications.key)
    static let settings = ResourceHandle(value: SettingsDangerousMode(enabled:false), resourceKey: SettingsResources.dangerousMode.key)
    static let connections = ResourceHandle(value: SettingsDangerousMode(enabled:false), resourceKey: ConnectionResources.dangerousMode.key)
}
extension ResourceOwner {
    func handle(_ key: ResourceRegistration<SettingsDangerousMode>) -> ResourceHandle<SettingsDangerousMode> {
        key.key == ConnectionResources.dangerousMode.key ? StaffSamples.connections : StaffSamples.settings
    }
    func handle(_ key: ResourceRegistration<AgentPrograms>) -> ResourceHandle<AgentPrograms> { StaffSamples.programs }
    func handle(_ key: ResourceRegistration<SettingsNotifications>) -> ResourceHandle<SettingsNotifications> { StaffSamples.notifications }
}
struct LocalProgramChange: Decodable { let programs: [String:String] }

@MainActor extension StaffData {
    func editSkill(path: String, data: Data) throws {
        guard let i = skills.firstIndex(where:{path == "/api/skills/" + $0.name}),
              let edit = try JSONSerialization.jsonObject(with:data) as? [String:Any],
              let previous = edit["edited_from"] as? [String:String] else { throw APIError(status:400) }
        let old = skills[i]
        let description = edit["description"] as? String
        let instructions = edit["markdown_body"] as? String
        guard (description != nil && previous["description"] == old.description) ||
              (instructions != nil && previous["markdown_body"] == old.markdownBody) else { throw APIError(status:409) }
        skills[i] = ManagedSkill(name:old.name, description:description ?? old.description, markdownBody:instructions ?? old.markdownBody)
    }
    func updatePreference(data:Data) throws -> Data {
        let enabled = try JSONDecoder().decode(SettingsDangerousMode.self, from:data).enabled
        preferences = SettingsNotifications(subjects:[.init(key:"studio",label:"Lake studio",types:[
            .init(id:"review",label:"Review",description:"A card needs a decision.",enabled:enabled)
        ])])
        return try JSONEncoder().encode(preferences)
    }
}
