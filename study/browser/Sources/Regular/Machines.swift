import Foundation
import SwiftUI
@Observable final class StudioMachines {
    static let shared=StudioMachines()
    var rows=[MachineCatalog.Machine(machineId:"studio",name:"Studio",icon:"server",available:true,isHome:true,color:"jade",runningWorkers:2),MachineCatalog.Machine(machineId:"laptop",name:"Sketchbook",icon:"laptop",available:false,isHome:false,color:"orchid",runningWorkers:0,waitingTickets:1)]
}
enum ChiefResources {
    @MainActor static var machines:MachineCatalog {.init(machines:StudioMachines.shared.rows)}
    static func executorHealth(_ id:String)->ExecutorHealth {.init(mode:id=="studio" ? "home":"remote",identity:nil,connectionState:"ready",lastContactAtMs:nil,presence:id=="studio" ? nil:"asleep")}
}
extension AppStore {
    @MainActor var machines:[MachineCatalog.Machine]{ChiefResources.machines.machines}
    struct Chief {let machineId="studio"}
    var chief:Chief? {.init()}
}
extension Resources {
    func handle(_ key:ResourceRegistration<ServerMoveAnswer>)->ResourceHandle<ServerMoveAnswer>{.init(value:.init(move:nil))}
    func handle(_ key:ResourceRegistration<WorkMoveTarget>)->ResourceHandle<WorkMoveTarget>{.init(value:.init(moveEverythingMachineId:nil))}
    func handle(_ key:ResourceRegistration<WorkMoveOperations>)->ResourceHandle<WorkMoveOperations>{.init(value:.init(operations:[]))}
}
extension APIClient {
    func reviewWrite<T:Encodable>(_ path:String,method:String="POST",body:T)async throws->Data {
        var request=try request(url(path))
        request.httpMethod=method
        request.httpBody=try JSONEncoder().encode(body)
        return try await data(for:request).0
    }
}
extension TicketDetail {var machineId:String? {"studio"};var title:String {id=="poster" ? "Lake poster":id}}
struct TicketIntegrityIssue:Codable {let reason:String}
enum ViewTicketValue {struct StageDisplay:Codable {let title:String}}
extension APIClient {func ticket(_ id:String)async throws->TicketDetail {throw APIError(status:501)}}
extension SettingsServerAddress {static func validated(_ value:String)->URL? {typed(value)}}
extension UserDefaults {
    func dictionary(forKey key:String)->[String:Any]? {nil}
    func set(_ value:[String:String],forKey key:String){}
}
struct RegularStaffSectionTitle: View {
    let title: String
    nonisolated init(_ title: String) { self.title = title }
    var body: some View { Text(title).quietOnPaper() }
}
struct LocalMachineChange:Decodable {let name:String;let icon:String;let color:String}
extension APIClient {
    @MainActor func editLocalMachine(_ id:String,_ body:Data)throws {
        let state=StudioMachines.shared
        guard let i=state.rows.firstIndex(where:{$0.machineId==id}) else{throw APIError(status:404)}
        let old=state.rows[i],edit=try Self.decoder().decode(LocalMachineChange.self,from:body)
        state.rows[i]=MachineCatalog.Machine(machineId:id,name:edit.name,icon:edit.icon,available:old.available,isHome:old.isHome,color:edit.color,runningWorkers:old.runningWorkers,waitingTickets:old.waitingTickets)
    }
}
