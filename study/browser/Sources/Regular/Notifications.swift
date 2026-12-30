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
