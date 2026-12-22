import SwiftUI

struct SettingsView: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @Environment(AppStore.self) private var store
    private var section: String { store.settingsTab }
    @State private var notificationEditor = NotificationPreferenceEditor()
    @State private var dangerousModeEditor = DangerousModeEditor()
    private var workerResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var scheduleResource: ResourceHandle<SettingsSchedules> { store.resources.handle(SettingsResources.schedules) }
    private var notificationResource: ResourceHandle<SettingsNotifications> { store.resources.handle(SettingsResources.notifications) }
    private var dangerousModeResource: ResourceHandle<SettingsDangerousMode> { store.resources.handle(SettingsResources.dangerousMode) }
    private var workers: SettingsWorkers? { workerResource.value }
    private var skills: [ManagedSkill] { skillResource.value?.skills ?? [] }
    private var schedules: [SettingsSchedule]? { scheduleResource.value?.schedules }
    private var notifications: SettingsNotifications? { notificationResource.value }
    private var error: String? {
        switch section {
        case "Config": return workerResource.error ?? skillResource.error
        case "Scheduled": return scheduleResource.error
        default: return notificationResource.error
        }
    }
    @State private var showingServer = false

    var body: some View {
        List {
            SettingsPlaces()
            Section("Appearance") {
                Picker("Appearance", selection: $appearance) {
                    ForEach(PanelsAppearance.allCases, id: \.self) { choice in
                        Text(choice.rawValue.capitalized).tag(choice)
                    }
                }.accessibleSegmentedPicker()
            }.listRowBackground(PanelsTheme.raised)
            Section {
                Picker("Settings", selection: Binding(get: { store.settingsTab }, set: { store.settingsTab = $0 })) {
                    Text("Config").tag("Config")
                    Text("Scheduled").tag("Scheduled")
                    Text("Notifications").tag("Notifications")
                }.accessibleSegmentedPicker()
            }.listRowBackground(PanelsTheme.raised)
            // A first read that fails says why in the spinner's place.
            if !hasData { ReadPlaceholder(label: "Reading settings…", error: error) { await load() } }
            switch section {
            case "Config": configuration
            case "Scheduled": scheduled
            default: notificationPreferences
            }
            // A failed refresh keeps the rows on screen with no note, as on every other screen.
            Section {
                Button { showingServer = true } label: {
                    LabeledContent("Server", value: store.baseURL.host ?? store.baseURL.absoluteString)
                }.foregroundStyle(PanelsTheme.text).systemCopyText(store.baseURL.absoluteString)
            }.listRowBackground(PanelsTheme.raised)
        }
        .panelsNavigationTitle("Settings").panelsScreen()
        .resourceDemand(workerResource, active: section == "Config")
        .resourceDemand(skillResource, active: section == "Config")
        .resourceDemand(dangerousModeResource, active: section == "Config")
        .resourceDemand(scheduleResource, active: section == "Scheduled")
        .resourceDemand(notificationResource, active: section == "Notifications")
        .panelsRefreshable { await load() }
        .onChange(of: section) { _, _ in Haptics.play(.selection) }
        .onChange(of: store.baseURL) { _, _ in notificationEditor.resetError(); dangerousModeEditor.resetError() }
        .sheet(isPresented: $showingServer) {
            ServerAddressSheet(initialAddress: store.baseURL.absoluteString, save: store.changeTypedHome)
        }
    }
    private var hasData: Bool {
        switch section { case "Config": workers != nil; case "Scheduled": schedules != nil; default: notifications != nil }
    }
    private var configuration: some View {
        Group {
            if let workers {
                Section {
                    MoreSelectableValue("Legacy executor", value: store.executorHealth?.activityKnown == true ? "Connected" : "Activity unknown")
                    MoreSelectableText(store.executorHealth?.contactSentence ?? "Last contact: unknown.", style: .footnote, color: PanelsTheme.muted)
                }.listRowBackground(PanelsTheme.raised)
                Section {
                    NavigationLink {
                        SettingsAgentDetail(title: InlineMarkdown.label(workers.chiefOfStaff.label), configuration: workers.chiefOfStaff.launchDefaults, skill: workers.chiefOfStaff.skill).modifier(ServerConnectionBannerInset())
                    } label: { Text(InlineMarkdown.label(workers.chiefOfStaff.label)) }.systemCopyText(InlineMarkdown.label(workers.chiefOfStaff.label))
                    ForEach(skills.filter { ["panels-manager", "panels-worker"].contains($0.name) }, id: \.name) { skill in
                        NavigationLink(skill.name == "panels-manager" ? "Manager" : "Worker skill") { SettingsSkillDetail(skill: skill).modifier(ServerConnectionBannerInset()) }.systemCopyText(skill.name)
                    }
                } header: { MoreSelectableText("Staff", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
                Section {
                    ForEach(workers.workers.sorted { $0.label < $1.label }) { worker in
                        NavigationLink {
                            SettingsAgentDetail(title: InlineMarkdown.label(worker.label), configuration: worker.launchDefaults, skill: skills.first { $0.name == worker.specialistSkillName }).modifier(ServerConnectionBannerInset())
                        } label: {
                            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                                Text(InlineMarkdown.label(worker.label))
                                Text(worker.launchDefaults.employeeLaunchModel ?? store.backendLabel(worker.launchDefaults.employeeBackend))
                                    .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                            }
                        }.systemCopyText(InlineMarkdown.label(worker.label) + "\n" + (worker.launchDefaults.employeeLaunchModel ?? store.backendLabel(worker.launchDefaults.employeeBackend)))
                    }
                } header: { MoreSelectableText("Worker types", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            }
            if let dangerousMode = dangerousModeResource.value {
                Section {
                    Toggle(isOn: Binding(get: { dangerousMode.enabled }, set: { enabled in
                        Task { await dangerousModeEditor.save(enabled: enabled, using: store.client, resources: store.resources) }
                    })) {
                        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                            Text("Dangerous mode").font(PanelsTheme.TypeScale.itemTitle).foregroundStyle(PanelsTheme.error)
                            SettingsSwitchDetail(description: Self.dangerousModeWarning, failure: dangerousModeEditor.error,
                                                 retryIdentifier: "settings-dangerous-mode.retry") {
                                await dangerousModeEditor.retry(using: store.client, resources: store.resources)
                            }
                        }
                    }
                    .tint(PanelsTheme.error)
                    .systemCopyText(["Dangerous mode", dangerousModeEditor.error.map { "Not saved: " + $0 } ?? Self.dangerousModeWarning].joined(separator: "\n"))
                    .disabled(dangerousModeEditor.isSaving)
                    .accessibilityIdentifier("settings-dangerous-mode")
                } header: { MoreSelectableText("Permissions", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            }
        }
    }
    private static let dangerousModeWarning = "All staff get full access on every machine. Regular Staff allows every tool request without User permission. Nothing stops a harmful command. For staff who set access at startup, the change takes effect at the next message."
    private var scheduled: some View {
        Group {
            if let schedules {
                Section {
                    if schedules.isEmpty {
                        ContentUnavailableView {
                            Label { MoreUnavailableText(text: "No scheduled tasks") } icon: { Image(systemName: "calendar") }
                        }
                    }
                    ForEach(schedules) { schedule in
                        NavigationLink {
                            List {
                                Section {
                                    TicketMachineLabel(locale: schedule.locale, selectable: true)
                                    MoreSelectableValue("Status", value: schedule.enabled ? "Enabled" : "Disabled")
                                    MoreSelectableValue("Time", value: schedule.localTime)
                                    MoreSelectableValue("Cadence", value: schedule.cadence.replacingOccurrences(of: "_", with: " ").capitalized)
                                    MoreSelectableValue("Worker type", value: schedule.workerType.replacingOccurrences(of: "_", with: " ").capitalized)
                                }.listRowBackground(PanelsTheme.raised)
                                if !schedule.kickoffNote.isEmpty {
                                    Section {
                                        PanelsMarkdown(source: schedule.kickoffNote, baseURL: store.baseURL, textSize: .reading)
                                            .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
                                    } header: {
                                        MoreSelectableText("Kickoff Note", style: .footnote, color: Color(uiColor: .secondaryLabel))
                                    }.listRowBackground(PanelsTheme.raised)
                                }
                            }.panelsNavigationTitle(InlineMarkdown.label(schedule.title)).navigationBarTitleDisplayMode(.inline).panelsScreen().modifier(ServerConnectionBannerInset()).onAppear { Haptics.play(.tap) }
                        } label: {
                            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                                Text(InlineMarkdown.label(schedule.title)).font(PanelsTheme.TypeScale.itemTitle)
                                Text("\(schedule.localTime) · \(schedule.enabled ? "Enabled" : "Disabled")")
                                    .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                            }
                        }.systemCopyText(InlineMarkdown.label(schedule.title) + "\n" + schedule.localTime)
                    }
                } header: { MoreSelectableText("Scheduled Tasks", style: .footnote, color: Color(uiColor: .secondaryLabel)) } footer: { MoreSelectableText("Schedules follow the server’s local time. Manage schedules on the web.", style: .footnote, color: Color(uiColor: .secondaryLabel)) }
                .listRowBackground(PanelsTheme.raised)
            }
        }
    }
    private var notificationPreferences: some View {
        Group {
            NotificationDeviceSettings()
            if let notifications {
                ForEach(notifications.subjects, id: \.key) { subject in
                    Section {
                        ForEach(subject.types) { preference in
                            let failure = notificationEditor.failure(subjectKey: subject.key, type: preference.id)
                            Toggle(isOn: Binding(get: { preference.enabled }, set: { enabled in
                                let shown = notificationEditor.error
                                Task {
                                    await notificationEditor.save(subjectKey: subject.key, type: preference.id, enabled: enabled,
                                                                  using: store.client, resources: store.resources)
                                    // The switch plays its own tap; only a failed save adds one.
                                    Haptics.playError(shown: shown, now: notificationEditor.error)
                                }
                            })) {
                                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                                    Text(preference.label).font(PanelsTheme.TypeScale.itemTitle)
                                    SettingsSwitchDetail(description: preference.description, failure: failure,
                                                         retryIdentifier: "notification-preference-\(subject.key)-\(preference.id).retry") {
                                        await notificationEditor.retry(using: store.client, resources: store.resources)
                                    }
                                }
                            }
                            .tint(PanelsTheme.accent)
                            .systemCopyText(preference.label + "\n" + (failure.map { "Not saved: " + $0 } ?? preference.description))
                            .disabled(notificationEditor.isSaving)
                            .accessibilityIdentifier("notification-preference-\(subject.key)-\(preference.id)")
                        }
                    } header: { MoreSelectableText(subject.label, style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
                }
            }
        }
    }
    @MainActor private func load() async {
        switch section {
        case "Config":
            async let workers: Void = workerResource.refresh()
            async let skills: Void = skillResource.refresh()
            async let dangerousMode: Void = dangerousModeResource.refresh()
            _ = await (workers, skills, dangerousMode)
        case "Scheduled": await scheduleResource.refresh()
        default: await notificationResource.refresh()
        }
    }

}

/// A switch's grey description, or its failed save in the same space. The description stays
/// laid out underneath, so the row keeps its height and no row below it moves. A long reason
/// is cut to that space; VoiceOver and Copy carry it whole.
private struct SettingsSwitchDetail: View {
    let description: String
    let failure: String?
    let retryIdentifier: String
    let retry: () async -> Void

    var body: some View {
        // Full width, so a short description still leaves the failure the whole line.
        Text(description).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(failure == nil ? 1 : 0)
            .accessibilityHidden(failure != nil)
            .overlay(alignment: .topLeading) {
                if let failure {
                    HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.sm) {
                        Text("Not saved · \(failure)").foregroundStyle(PanelsTheme.error)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityLabel("Not saved. \(failure)")
                        // Borderless, so a tap on the rest of the row does not retry.
                        // The save clears the failure as it starts, so the description returns at once.
                        Button("Try again") { Task { await retry() } }
                            .buttonStyle(.borderless).foregroundStyle(PanelsTheme.Item.action).fixedSize()
                            .accessibilityIdentifier(retryIdentifier)
                    }.font(PanelsTheme.TypeScale.small)
                }
            }
    }
}

private struct SettingsAgentDetail: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @Environment(AppStore.self) private var store
    let title: String
    let configuration: EmployeeConfiguration
    let skill: ManagedSkill?
    var body: some View {
        List {
            Section {
                MoreSelectableValue("Backend", value: store.backendLabel(configuration.employeeBackend))
                MoreSelectableValue("Model", value: configuration.employeeLaunchModel ?? "Backend default")
                MoreSelectableValue("Reasoning", value: configuration.employeeLaunchReasoningEffort?.capitalized ?? "Backend default")
            } header: { MoreSelectableText("Launch Defaults", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            if let skill {
                Section { NavigationLink("Role skill") { SettingsSkillDetail(skill: skill).modifier(ServerConnectionBannerInset()) } }
                    .listRowBackground(PanelsTheme.raised)
            }
            Section { MoreSelectableText("Manage configuration on the web.", style: .footnote, color: PanelsTheme.faint) }
                .listRowBackground(PanelsTheme.raised)
        }.panelsNavigationTitle(title).panelsScreen().onAppear { Haptics.play(.tap) }
    }
}
private struct SettingsSkillDetail: View {
    @Environment(AppStore.self) private var store
    let skill: ManagedSkill
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.lg) {
                InlineProse(skill.description).font(.title3.weight(.medium)).textSelection(.enabled)
                PanelsMarkdown(source: skill.markdownBody, baseURL: store.baseURL, textSize: .reading, lazy: true)
            }.frame(maxWidth: .infinity, alignment: .leading).padding(PanelsTheme.Space.lg)
        }.modifier(ProseLinkNavigation(dock: .conversation(.chief)))
            .panelsNavigationTitle(skill.name).navigationBarTitleDisplayMode(.inline).panelsScreen().onAppear { Haptics.play(.tap) }
    }
}

extension AppStore {
    /// For the address form: why the home did not change, or nil when it did.
    func changeTypedHome(_ home: URL) async -> String? {
        let current = baseURL
        guard case .kept(let problem) = await changeHome(to: home) else { return nil }
        return problem.text(for: home) + " This iPhone still uses \(HomeCheck.name(current))."
    }
}

struct ServerAddressSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State private var address: String
    @State private var error: String?
    @State private var saving: Task<Void, Never>?
    /// Why the address was not saved, or nil when it was.
    let save: (URL) async -> String?

    init(initialAddress: String, save: @escaping (URL) async -> String?) {
        _address = State(initialValue: initialAddress)
        self.save = save
    }
    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("https://machine.tailnet.ts.net", text: $address)
                        .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .accessibilityLabel("HTTPS address")
                    if let error { MoreSelectableText(error, color: PanelsTheme.error) }
                } header: {
                    MoreSelectableText("HTTPS Address", style: .footnote, color: Color(uiColor: .secondaryLabel))
                }.listRowBackground(PanelsTheme.raised)
            }.panelsNavigationTitle("Server").navigationBarTitleDisplayMode(.inline).panelsScreen().modifier(ServerConnectionBannerInset())
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Cancel") { saving?.cancel(); dismiss() } }
                    ToolbarItem(placement: .confirmationAction) {
                        if saving != nil { ProgressView() } else { Button("Save") {
                            guard let url = SettingsServerAddress.validated(address) else {
                                error = "Enter an HTTPS server address without a path."; Haptics.play(.error); return
                            }
                            error = nil
                            saving = Task {
                                error = await save(url)
                                saving = nil
                                guard !Task.isCancelled else { return }
                                Haptics.play(error == nil ? .success : .error)
                                if error == nil { dismiss() }
                            }
                        } }
                    }
                }
        }.presentationDragIndicator(.visible)
            // A sheet that was swiped away changes nothing later.
            .onDisappear { saving?.cancel() }
    }
}
