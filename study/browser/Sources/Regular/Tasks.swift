import SwiftUI
import Foundation

extension APIError {init(status:Int){self.init(status:status,message:"Offline sample")}}
typealias EmployeeConfiguration = SettingsModelWords
extension SettingsModelWords { var employeeBackend: String { model } }
extension AppStore { var drivers: DriverCatalog? {
    DriverCatalog(drivers:["Birch","Cedar","Ember"].map {
        DriverPresentation(workerOnly:false,driverKind:$0,label:$0,accentColor:"#4761a0")
    },defaultBackendInstanceId:"Birch")
} }
extension SettingsResources {
    static var saved=[String:WorkerTypeRecord]()
    static func workerType(_ name: String) -> WorkerTypeRecord {
        if let saved=saved[name] {return saved}
        let names = SettingsWorker.samples.first { $0.label == name }?.stages ?? []
        let stages: [PageJSON] = names.map { label in
            .object(["id": .string("needs_" + label.lowercased()), "label": .string(label),
                     "instructions": .string("Complete " + label.lowercased() + " for the lake poster."),
                     "ownership_mode": .string("worker"), "is_terminal": .bool(label == names.last)])
        }
        return .init(raw: .object(["label": .string(name), "stages": .array(stages),
                                    "profile": .object(["specialist_skill":.string(name.lowercased())])]))
    }
}
enum LaunchModelOwner:Hashable { case boss, manager, workerType(String) }
extension EnvironmentValues {
    @Entry var openRoute: (AppRoute) -> Void = { _ in }
}
enum RegularStaffTiming {
    case move, state
    var animation: Animation { .easeInOut(duration: 0.25) }
}
extension RegularStaffTheme {
    static let well = Color(hex: Paper.well), border = Web.border, strong = Web.strong
    static let wellRadius: CGFloat = 12
}
extension View {
    func regularStaffScaledFont(size: CGFloat, relativeTo: Font.TextStyle = .body, weight: Font.Weight = .regular) -> some View { font(.system(size:size, weight:weight)) }
}
func BarIcon(_ name: String, systemImage: String) -> some View { Image(systemName: systemImage).accessibilityLabel(name) }
extension ServerActionFailure {
    static func mayBeDone(_ error: Error) -> Bool { false }
    static func message(_ error: Error) -> String { String(describing:error) }
}
enum MenuOrder { case fixed }
enum SectionSpacing { case compact }
extension View {
    func menuOrder(_ order: MenuOrder) -> Self { self }
    func listSectionSpacing(_ spacing: SectionSpacing) -> some View { accessibilityIdentifier("compact-groups") }
}
