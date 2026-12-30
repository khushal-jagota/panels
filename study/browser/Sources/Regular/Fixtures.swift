import SwiftUI
import Foundation

enum Haptics { case warning, success, error, tap, snap, selection, press
    static func play(_ value: Self) {}
}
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
