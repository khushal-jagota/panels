import SwiftUI

struct NotificationSettingsView: View {
    @Environment(AppStore.self) private var store
    @State private var editor = NotificationPreferenceEditor()
    private var resource: ResourceHandle<SettingsNotifications> { store.resources.handle(SettingsResources.notifications) }

    var body: some View {
        List {
            NotificationDeviceSettings(way: resource.value?.iphonePush.flatMap(HomePushWay.init(rawValue:)))
            if let notifications = resource.value {
                ForEach(notifications.subjects, id: \.key) { subject in
                    Section {
                        ForEach(subject.types) { row($0, in: subject) }
                    } header: { SettingsHeading(subject.label) }.listRowBackground(RegularStaffTheme.raised)
                }
            } else {
                ReadPlaceholder(label: "Reading notifications…", error: resource.error) { await resource.refreshNow() }
            }
        }
        .regularStaffNavigationTitle("Notifications").regularStaffScreen()
        .resourceDemand(resource)
        .regularStaffRefreshable { await resource.refreshNow() }
        .onChange(of: store.baseURL) { _, _ in editor.resetError() }
    }

    private func row(_ preference: SettingsNotifications.Subject.Preference, in subject: SettingsNotifications.Subject) -> some View {
        SettingsSwitchRow(title: preference.label, description: preference.description, isOn: preference.enabled,
                          failure: editor.failure(subjectKey: subject.key, type: preference.id), isSaving: editor.isSaving,
                          identifier: "notification-preference-\(subject.key)-\(preference.id)") { enabled in
            let shown = editor.error
            Task {
                await editor.save(subjectKey: subject.key, type: preference.id, enabled: enabled, using: store.client, resources: store.resources)
                // The switch plays its own tap; only a failed save adds one.
                Haptics.playError(shown: shown, now: editor.error)
            }
        } retry: { await editor.retry(using: store.client, resources: store.resources) }
    }
}
