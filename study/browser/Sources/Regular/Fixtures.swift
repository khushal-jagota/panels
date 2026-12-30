import SwiftUI
import Foundation

@Observable
final class AppStore {
    @MainActor lazy var serverConnection = ServerConnection(server:URL(string:"https://demo.example.org")!)
    var reviewSkipStores=[String:ReviewSkipStore]()
    var restartingWorkers=Set<String>()
    enum Status { case opening, reopening, current }
    struct Update {
        var appSha = ""
        var settingsDetail: String?
        var state = "up_to_date"
        var settingsNeedsAttention = false
    }
    @MainActor lazy var memory=StaffMemory(resources:resources,client:{APIClient()})
    var deletedManager:DeletedManager?
    let viewState = Status.current
    @MainActor lazy var connectionCatalog=ConnectionCatalog()
    @MainActor lazy var updateActions=UpdateActionsState()
    var updateStatus:RegularStaffUpdateStatus?=nil
    var baseURL = URL(string: "https://demo.example.org")!
    enum Change { case kept(Problem), changed }
    struct Problem { func text(for url: URL) -> String { "Invalid server" } }
    func changeHome(to home: URL) async -> Change {
        baseURL = home
        return .changed
    }
    @MainActor lazy var resources = Resources(api:APIClient())
    nonisolated static var configuredBaseURL:URL? {URL(string:"https://demo.example.org")}
    @MainActor private lazy var editors = WorkerTypeEditors()
    @MainActor func workerTypeEditor(_ name: String) -> WorkerTypeEditor {
        editors.editor(name) { .init(read: { SettingsResources.sampleWorkerType(name) }, save: { record,_ in SettingsResources.saved[name]=record;return record }) }
    }
    func backendLabel(_ backend: String) -> String { backend }
    func modelCatalog(machineID: String?) -> ResourceHandle<TicketBackendCatalog> { .init(value: .init()) }
}
enum Haptics { case warning, success, error, tap, snap, selection, press
    static func play(_ value: Self) {}
}
enum HomeCheck { static func name(_ url: URL) -> String { url.absoluteString } }
extension TicketBackendCatalog {
    init() {
        self.init(backends:["Birch","Cedar","Ember"].map {
            TicketBackend(backendKey:$0,identity:nil,installed:true,
                          availableModels:[.init(modelId:$0,displayName:nil,enabled:true,reasoningEffortOptions:nil)],
                          reasoningEffortOptions:[],defaultModelId:$0,defaultReasoningEffort:nil)
        })
    }
}

struct SampleType {
    let label:String, stages:[String], model:String
    var effort:String?=nil
    static let samples:[SampleType] = [
        .init(label:"Writing",stages:["Brief","Draft","Publish"],model:"Ember",effort:"high"),
        .init(label:"Research",stages:["Brief","Findings"],model:"Cedar"),
        .init(label:"Design",stages:["Brief","Sketch","Test","Deliver"],model:"Birch")
    ]
}
extension EmployeeConfiguration {
    static func sample(_ model:String,_ effort:String?=nil) -> Self {
        .init(employeeBackend:model,employeeLaunchModel:model,employeeLaunchReasoningEffort:effort)
    }
}
@MainActor extension Resources {
    func handle(_ key:ResourceRegistration<SettingsWorkers>) -> ResourceHandle<SettingsWorkers> {
        let data=StaffData.shared
        let people=SampleType.samples.map { item in
            SettingsWorker(workerType:item.label,label:item.label,specialistSkillName:item.label.lowercased(),
                launchDefaults:data.models[.workerType(item.label)] ?? .sample(item.model,item.effort))
        }
        let boss=ChiefDetail(employeeId:"chief",label:"The Boss",recap:"",skill:data.skills[0],launchDefaults:data.models[.boss] ?? .sample("Birch"))
        return .init(value:.init(workers:people,chiefOfStaff:boss))
    }
    func handle(_ key:ResourceRegistration<SettingsWorkerTypes>) -> ResourceHandle<SettingsWorkerTypes> {
        .init(value:.init(workerTypes:SampleType.samples.map { t in .init(workerType:t.label,stages:t.stages.map{ _ in .init() }) }))
    }
    func handle(_ key:ResourceRegistration<EmployeeConfiguration>) -> ResourceHandle<EmployeeConfiguration> {
        .init(value:StaffData.shared.models[.manager] ?? .sample("Cedar"))
    }
    func handle(_ key:ResourceRegistration<SettingsSkills>) -> ResourceHandle<SettingsSkills> {
        .init(value:.init(skills:StaffData.shared.skills))
    }
    func handle(_ key:ResourceRegistration<SettingsNotifications>) -> ResourceHandle<SettingsNotifications> {
        .init(value:StaffData.shared.preferences)
    }
}
