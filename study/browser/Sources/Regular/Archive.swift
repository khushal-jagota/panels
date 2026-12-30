import SwiftUI
import Foundation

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
