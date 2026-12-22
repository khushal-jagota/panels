import SwiftUI
import UserNotifications

/// The "This device" card: whether this iPhone gets notifications, its connection to the home,
/// and the way to iOS Settings.
struct NotificationDeviceSettings: View {
    @Environment(AppStore.self) private var store
    @Environment(NotificationController.self) private var notifications
    @Environment(\.openURL) private var openURL

    private var allowed: Bool { [.authorized, .provisional, .ephemeral].contains(notifications.authorization) }
    private var on: Bool { allowed && !notifications.turnedOff }
    private var turningOff: Bool { notifications.changing && notifications.turnedOff }

    var body: some View {
        Section {
            row("Push notifications", detail: state) { pushButton }
            if on || turningOff || notifications.homeStillNotifies {
                // One line for every message, so a longer failure does not push the switches down.
                // VoiceOver and Copy carry a message that is cut short.
                row("Connection", detail: connection, lines: 1) {
                    Button("Check") { Task { await notifications.refresh(using: store.client) } }
                        .disabled(turningOff).accessibilityLabel("Check connection")
                }
            }
            if allowed {
                row("iOS Settings", detail: "Sounds, banners and permission.") {
                    Button("Open", action: openSystemSettings).accessibilityLabel("Open iOS Settings")
                }
            }
        } header: { SettingsHeading("This device") }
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
        if notifications.authorization == .denied { return "Off in iOS Settings." }
        if !on { return "Off. Turn on to get notifications while Regular Staff is closed." }
        return notifications.authorization == .provisional
            ? "Quietly gets the notifications chosen below while Regular Staff is closed."
            : "Gets the notifications chosen below while Regular Staff is closed."
    }

    private var connection: String {
        if turningOff { return "Asking your home to stop…" }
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
