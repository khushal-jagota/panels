import SwiftUI
import Foundation

enum ManagerResources {}
extension RequestLimits {static let short=4.0,transfer=20.0,ticketMaintenance=60.0}
extension APIError {var isUpdateRequired:Bool {false}}
enum AgentPageLayout {static let gutter:CGFloat=16}
extension StageHeaderFit {static let sheetFaceSize:CGFloat=24}
extension RegularStaffTheme {static let lift=text}
extension ServerActionFailure {static let notConfirmed="Change unconfirmed"}
struct ConfirmedAction {
    let unconfirmed=false
    func run(recorded:()async throws->Bool,send:()async throws->Void)async throws {try await send()}
}
struct PaperSheet:ViewModifier {
    var isOn:Bool=true
    func body(content:Content)->some View {content.background(isOn ? RegularStaffTheme.surface : Color.clear)}
}
enum ContainerPlacement {case navigation}
extension View {func containerBackground(_ color:Color,for placement:ContainerPlacement)->some View {background(color)}}
extension Date.FormatStyle {
    init(locale:Locale,calendar:Calendar,timeZone:TimeZone){self=Date.FormatStyle().locale(Locale(identifier:"en-GB"))}
}
@Observable final class Archive {
    static let shared=Archive()
    var rows=[ArchivedManagers.Row(id:"lake",title:"Lake studio",archivedAt:Date().timeIntervalSince1970-172800,ticketNeeds:["done":2])]
}
extension Resources {
    @MainActor func handle(_ key:ResourceRegistration<ArchivedManagers>)->ResourceHandle<ArchivedManagers> {.init(value:.init(managers:Archive.shared.rows))}
}
extension AppStore {
    @MainActor func managerDeleted(_ id:String,ticketIDs:[String]) {
        Archive.shared.rows.removeAll{$0.id==id}
        deletedManager=DeletedManager(id:id,ticketIDs:ticketIDs)
    }
    @MainActor func restoreManager(_ id:String)async->String? {
        let failure=await client.restoreManager(id)
        if failure==nil {Archive.shared.rows.removeAll{$0.id==id}}
        return failure
    }
}
