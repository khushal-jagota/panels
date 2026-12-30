import SwiftUI
import Foundation

enum ConversationOwner: Hashable { case chief, manager(String), ticket(String) }
struct APIError: Error { let status: Int; var message: String = "" }
struct TicketBackend {
    let id: String
    func label(in drivers: [String]?) -> String { id }
}
typealias EmployeeConfiguration = SettingsModelWords
extension SettingsModelWords { var employeeBackend: String { model } }
extension AppStore { var drivers: [String]? { [] } }
enum WorkerGroup: String { case yours = "Paired", agent = "Worker owned"
    var title: String { rawValue }
}
extension SettingsResources {
    static func workerType(_ name: String) -> WorkerTypeRecord {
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
enum LaunchModelOwner { case workerType(String) }
func LaunchModelSheet(_ owner: LaunchModelOwner, saved: EmployeeConfiguration) -> some View { Unsupported("Change model") }
extension EnvironmentValues {
    @Entry var openRoute: (AppRoute) -> Void = { _ in }
}
enum RegularStaffTiming {
    case move, state
    var animation: Animation { .easeInOut(duration: 0.25) }
}
extension RegularStaffTheme {
    static let well = raised, border = muted, strong = text
    static let wellRadius: CGFloat = 12
}
extension View {
    func regularStaffScaledFont(size: CGFloat, weight: Font.Weight = .regular) -> some View { font(.system(size:size, weight:weight)) }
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
struct FormattedTextEditor: View {
    @Binding var source: String
    let label: String, placeholder: String, changed: (Bool) -> Void
    @FocusState private var active: Bool
    var body: some View {
        VStack {
            Text("⚠ Plain text only").foregroundStyle(Color.orange)
            TextEditor(text: $source).focused($active).accessibilityLabel(label)
                .onChange(of: active) { _, flag in changed(flag) }.frame(minHeight: 128)
        }
    }
}
