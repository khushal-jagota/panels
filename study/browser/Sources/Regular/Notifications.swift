import SwiftUI
import Foundation

extension UIApplication {static let openSettingsURLString="about:blank#device-settings"}
@Observable final class NotificationController {
    static let shared=NotificationController()
    var pendingOpen:NotificationOpen?
    enum Status {case authorized,provisional,ephemeral,denied,undetermined}
    var authorization=Status.undetermined
    var turnedOff=false
    var changing=false
    var requestingPermission=false
    var homeStillNotifies=false
    var registrationMessage="Local preview only"
    func turnOn() async {authorization = .authorized;turnedOff=false}
    func turnOff() async {turnedOff=true}
    func refresh(using client:APIClient) async {registrationMessage="Checked • Local preview only"}
}
@Observable final class NotificationPreferenceEditor {
    var error:String?
    var isSaving=false
    func failure(subjectKey:String,type:String)->String? {error}
    func resetError(){error=nil}
    func save(subjectKey:String,type:String,enabled:Bool,using client:APIClient,resources:Resources) async {
        SettingsResources.notifications.subjects[0].types[0].enabled=enabled
    }
    func retry(using client:APIClient,resources:Resources) async {error=nil}
}
@Observable final class SettingsNotifications {
    init(subjects:[Subject]) {self.subjects=subjects}
    struct Subject {
        struct Preference:Identifiable {let id:String,label:String,description:String;var enabled:Bool}
        let key:String,label:String
        var types:[Preference]
    }
    var subjects:[Subject]
}
extension SettingsResources {
    @MainActor static let notifications=SettingsNotifications(subjects:[.init(key:"studio",label:"Lake studio",types:[.init(id:"review",label:"Review",description:"A card needs a decision.",enabled:true)])])
}
