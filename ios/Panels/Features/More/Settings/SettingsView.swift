import SwiftUI

struct SettingsView: View {
    @AppStorage(PanelsAppearance.key) private var appearance = PanelsAppearance.system
    @Environment(AppStore.self) private var store
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }
    private func backend(_ configuration: EmployeeConfiguration) -> TicketBackend? {
        catalog.value?.backends.first { $0.id == configuration.employeeBackend }
    }

    private var section: String { store.settingsTab }
    @State private var notificationEditor = NotificationPreferenceEditor()
    @State private var dangerousModeEditor = DangerousModeEditor()
    private var workerResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var notificationResource: ResourceHandle<SettingsNotifications> { store.resources.handle(SettingsResources.notifications) }
    private var dangerousModeResource: ResourceHandle<SettingsDangerousMode> { store.resources.handle(SettingsResources.dangerousMode) }
    private var workers: SettingsWorkers? { workerResource.value }
    private var skills: [ManagedSkill] { skillResource.value?.skills ?? [] }
    private var notifications: SettingsNotifications? { notificationResource.value }
    private var error: String? {
        switch section {
        case "Config": return workerResource.error ?? skillResource.error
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
                    ForEach(SettingsTab.allCases, id: \.self) { tab in
                        Text(tab.rawValue).tag(tab.rawValue)
                    }
                }.accessibleSegmentedPicker()
            }.listRowBackground(PanelsTheme.raised)
            // A first read that fails says why in the spinner's place.
            if !hasData { ReadPlaceholder(label: "Reading settings…", error: error) { await load() } }
            switch section {
            case "Config": configuration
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
        .resourceDemand(catalog, active: section == "Config")
        .resourceDemand(workerResource, active: section == "Config")
        .resourceDemand(skillResource, active: section == "Config")
        .resourceDemand(dangerousModeResource, active: section == "Config")
        .resourceDemand(notificationResource, active: section == "Notifications")
        .panelsRefreshable { await load() }
        .onChange(of: section) { _, _ in Haptics.play(.selection) }
        .onChange(of: store.baseURL) { _, _ in notificationEditor.resetError(); dangerousModeEditor.resetError() }
        .sheet(isPresented: $showingServer) {
            ServerAddressSheet(initialAddress: store.baseURL.absoluteString, save: store.changeTypedHome)
        }
    }
    private var hasData: Bool {
        switch section { case "Config": workers != nil; default: notifications != nil }
    }
    private var configuration: some View {
        Group {
            if let workers {
                ForEach(store.joinedMachines, id: \.machineId) { machine in
                    let health = store.executorHealth(machine.machineId)
                    Section {
                        MoreSelectableValue(machine.name, value: health?.activityKnown == true ? "Connected" : "Activity unknown")
                        MoreSelectableText(health?.contactSentence ?? "Last contact: unknown.", style: .footnote, color: PanelsTheme.muted)
                    }.listRowBackground(PanelsTheme.raised)
                }
                Section {
                    NavigationLink {
                        SettingsAgentDetail(title: InlineMarkdown.label(workers.chiefOfStaff.label), configuration: workers.chiefOfStaff.launchDefaults, backend: backend(workers.chiefOfStaff.launchDefaults), skill: workers.chiefOfStaff.skill).modifier(ServerConnectionBannerInset())
                    } label: { Text(InlineMarkdown.label(workers.chiefOfStaff.label)) }.systemCopyText(InlineMarkdown.label(workers.chiefOfStaff.label))
                    ForEach(skills.filter { ["panels-manager", "panels-worker"].contains($0.name) }, id: \.name) { skill in
                        NavigationLink(skill.name == "panels-manager" ? "Manager" : "Worker skill") { SettingsSkillDetail(skill: skill).modifier(ServerConnectionBannerInset()) }.systemCopyText(skill.name)
                    }
                } header: { MoreSelectableText("Staff", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
                Section {
                    ForEach(workers.workers.sorted { $0.label < $1.label }) { worker in
                        let card = backend(worker.launchDefaults)
                        let subtitle = ModelName.display(worker.launchDefaults.employeeLaunchModel, in: card)
                            ?? card?.label(in: store.drivers) ?? store.backendLabel(worker.launchDefaults.employeeBackend)
                        NavigationLink {
                            SettingsAgentDetail(title: InlineMarkdown.label(worker.label), configuration: worker.launchDefaults, backend: backend(worker.launchDefaults), skill: skills.first { $0.name == worker.specialistSkillName }).modifier(ServerConnectionBannerInset())
                        } label: {
                            VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                                Text(InlineMarkdown.label(worker.label))
                                Text(subtitle)
                                    .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                            }
                        }.systemCopyText(InlineMarkdown.label(worker.label) + "\n" + subtitle)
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
                    .systemCopyText(["Dangerous mode", dangerousModeEditor.error.map { SettingsSwitchDetail.words($0, mark: ": ") } ?? Self.dangerousModeWarning].joined(separator: "\n"))
                    .disabled(dangerousModeEditor.isSaving)
                    .accessibilityIdentifier("settings-dangerous-mode")
                } header: { MoreSelectableText("Permissions", style: .footnote, weight: .medium, color: Color(uiColor: .secondaryLabel)) }.listRowBackground(PanelsTheme.raised)
            }
        }
    }
    private static let dangerousModeWarning = "All staff get full access on every machine. Regular Staff allows every tool request without User permission. Nothing stops a harmful command. For staff who set access at startup, the change takes effect at the next message."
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
                            .systemCopyText(preference.label + "\n" + (failure.map { SettingsSwitchDetail.words($0, mark: ": ") } ?? preference.description))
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
            async let workers: Void = workerResource.refreshNow()
            async let skills: Void = skillResource.refreshNow()
            async let dangerousMode: Void = dangerousModeResource.refreshNow()
            _ = await (workers, skills, dangerousMode)
        default: await notificationResource.refreshNow()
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

    /// The words for a lost connection already say what happened to the change.
    static func words(_ failure: String, mark: String) -> String {
        [ServerActionFailure.notDone, ServerActionFailure.notConfirmed].contains(failure) ? failure : "Not saved" + mark + failure
    }

    var body: some View {
        // Full width, so a short description still leaves the failure the whole line.
        Text(description).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            .frame(maxWidth: .infinity, alignment: .leading)
            .opacity(failure == nil ? 1 : 0)
            .accessibilityHidden(failure != nil)
            .overlay(alignment: .topLeading) {
                if let failure {
                    HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.sm) {
                        Text(Self.words(failure, mark: " · ")).foregroundStyle(PanelsTheme.error)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .accessibilityLabel(Self.words(failure, mark: ". "))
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
    let backend: TicketBackend?
    let skill: ManagedSkill?
    var body: some View {
        List {
            Section {
                MoreSelectableValue("Backend", value: backend?.label(in: store.drivers) ?? store.backendLabel(configuration.employeeBackend))
                MoreSelectableValue("Model", value: ModelName.display(configuration.employeeLaunchModel, in: backend) ?? "Backend default")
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
