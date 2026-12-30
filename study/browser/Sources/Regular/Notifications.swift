import Foundation
import SwiftUI
import UserNotifications

// Invented device state. Never request permissions from the browser or start a service worker.
extension UIApplication {
    static let openSettingsURLString="about:blank#device-settings"
    func registerForRemoteNotifications(){}
    func unregisterForRemoteNotifications(){}
}
final class UNMutableNotificationContent {
    var body="",title="",userInfo:[String:String]=[:]
    enum Sound {case `default`}
    var sound:Sound?
}
struct UNNotificationRequest {
    let identifier:String,content:UNMutableNotificationContent,trigger:String?
}
final class UNUserNotificationCenter {
    private static let instance=UNUserNotificationCenter()
    static func current()->UNUserNotificationCenter {instance}
    private var notices:[String:UNNotificationRequest]=[:]
    var authorizationStatus:UNAuthorizationStatus = .notDetermined
    func notificationSettings() async->UNUserNotificationCenter{self}
    func requestAuthorization(options:UNAuthorizationOptions)async throws->Bool {
        authorizationStatus = .authorized
        return true
    }
    func add(_ request:UNNotificationRequest)async throws{notices[request.identifier]=request}
    func removePendingNotificationRequests(withIdentifiers ids:[String]){for id in ids{notices[id]=nil}}
    func removeDeliveredNotifications(withIdentifiers ids:[String]){removePendingNotificationRequests(withIdentifiers:ids)}
    func removeAllDeliveredNotifications(){notices.removeAll()}
    func removeAllPendingNotificationRequests(){notices.removeAll()}
    func setBadgeCount(_ count:Int,withCompletionHandler completion:((Error?)->Void)?){completion?(nil)}
}
private enum BrowserDictionaries {static var values:[String:[String:Any]]=[:]}
extension UserDefaults {
    func dictionary(forKey key:String)->[String:Any]? {BrowserDictionaries.values[key]}
    func set<T>(_ value:[String:T],forKey key:String){BrowserDictionaries.values[key]=value}
}
