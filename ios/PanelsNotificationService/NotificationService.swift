import UserNotifications

/// The alert is opened at once, so iOS never reaches its time limit. It shows the fixed words
/// itself if this process fails.
final class NotificationService: UNNotificationServiceExtension {
    override func didReceive(_ request: UNNotificationRequest, withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void) {
        contentHandler(LockedAlert.shown(request.content))
    }
}
