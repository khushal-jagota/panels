import SwiftUI
import Foundation

extension APIError {init(status:Int){self.init(status:status,message:"Offline sample")}}
extension AppStore { var drivers: DriverCatalog? {
    // Match the two installed cards in the offline service response.
    DriverCatalog(drivers:["Birch","Cedar"].map {
        DriverPresentation(workerOnly:false,driverKind:$0,label:$0,accentColor:"#4761a0")
    },defaultBackendInstanceId:"Birch")
} }
extension SettingsResources {
    static var saved=[String:WorkerTypeRecord]()
    static func sampleWorkerType(_ name: String) -> WorkerTypeRecord {
        if let saved=saved[name] {return saved}
        let names = SampleType.samples.first { $0.label == name }?.stages ?? []
        let stages: [PageJSON] = names.map { label in
            .object(["id": .string("needs_" + label.lowercased()), "label": .string(label),
                     "instructions": .string("Complete " + label.lowercased() + " for the lake poster."),
                     "ownership_mode": .string("worker"), "is_terminal": .bool(label == names.last)])
        }
        return .init(raw: .object(["label": .string(name), "stages": .array(stages),
                                    "profile": .object(["specialist_skill":.string(name.lowercased())])]))
    }
}
extension EnvironmentValues {
    @Entry var openRoute: (AppRoute) -> Void = { _ in }
}
enum RegularStaffTiming {
    case move, state
    var animation: Animation { .easeInOut(duration: 0.25) }
}
func BarIcon(_ name: String, systemImage: String) -> some View { Image(systemName: systemImage).accessibilityLabel(name) }
enum MenuOrder { case fixed }
enum SectionSpacing { case compact }
extension View {
    func menuOrder(_ order: MenuOrder) -> Self { self }
    func listSectionSpacing(_ spacing: SectionSpacing) -> some View { accessibilityIdentifier("compact-groups") }
}
extension ResourceOwner {
    func handle(_ key:ResourceRegistration<WorkerTypeRecord>)->ResourceHandle<WorkerTypeRecord>{
        let name=String(key.key.split(separator:"/").last ?? "")
        return .init(value:SettingsResources.sampleWorkerType(name.removingPercentEncoding ?? name),resourceKey:key.key)
    }
}
