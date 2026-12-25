import SwiftUI
import UserNotifications

struct NotificationDeviceSettings: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationController.self) private var notifications
    @Environment(\.openURL) private var openURL
    let way: HomePushWay?

    private var allowed: Bool { [.authorized, .provisional, .ephemeral].contains(notifications.authorization) }
    private var on: Bool { allowed && !notifications.turnedOff }
    private var turningOff: Bool { notifications.changing && notifications.turnedOff }

    var body: some View {
        Section {
            row("Push notifications", detail: state) { pushButton }
            if (on && way != .off) || turningOff || notifications.homeStillNotifies {
                row("Connection", detail: connection, lines: notifications.waitsForPushService(store.baseURL) ? nil : 1) {
                    Button("Check") { Task { await notifications.refresh(using: store.client) } }
                        .disabled(turningOff).accessibilityLabel("Check connection")
                }
            }
            if allowed {
                row("iOS Settings", detail: "Sounds, banners and permission.") {
                    Button("Open", action: openSystemSettings).accessibilityLabel("Open iOS Settings")
                }
            }
        } header: { SettingsHeading("This device") } footer: {
            if way == .service {
                Text("Your notifications go through our push service. It cannot read their words. It sees which phone gets one, when, its size and if it is urgent, and the numbers on the Lock Screen card.")
            }
        }
            .listRowBackground(PanelsTheme.raised)
            .task { await notifications.refresh(using: store.client) }
    }

    private func row(_ title: String, detail: String, lines: Int? = nil, @ViewBuilder button: () -> some View) -> some View {
        SettingsRow(title, detail: detail, detailLines: lines) {
            button().buttonStyle(.bordered).foregroundStyle(PanelsTheme.text).fixedSize()
        }.systemCopyText(title + "\n" + detail)
    }

    private var state: String {
        if notifications.requestingPermission { return "Asking this iPhone for permission…" }
        if way == .off { return "This home sends no iPhone notifications." }
        if notifications.authorization == .denied { return "Off in iOS Settings." }
        if !on { return "Off. Turn on to get notifications while Regular Staff is closed." }
        return notifications.authorization == .provisional
            ? "Quietly gets the notifications chosen below while Regular Staff is closed."
            : "Gets the notifications chosen below while Regular Staff is closed."
    }

    private var connection: String {
        if turningOff { return "Asking your home to stop…" }
        if notifications.homeStillNotifies, notifications.waitsForPushService(store.baseURL) {
            return "Our push service did not answer yet. A notification can still arrive."
        }
        return notifications.homeStillNotifies ? "Your home did not answer yet. A notification can still arrive." : notifications.registrationMessage
    }

    @ViewBuilder private var pushButton: some View {
        if notifications.authorization == .denied {
            Button("iOS Settings", action: openSystemSettings).accessibilityLabel("Open iOS Settings")
        } else if on {
            Button("Turn off") { Task { await notifications.turnOff() } }
                .disabled(notifications.changing).accessibilityIdentifier("turn-off-notifications")
        } else {
            Button(notifications.changing && !notifications.turnedOff ? "Turning on…" : "Turn on") { Task { await notifications.turnOn() } }
                .disabled(notifications.changing).accessibilityIdentifier("allow-notifications")
        }
    }

    private func openSystemSettings() { openURL(URL(string: UIApplication.openSettingsURLString)!) }
}
