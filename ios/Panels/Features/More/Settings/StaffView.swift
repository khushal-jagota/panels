import SwiftUI

/// The skills that belong to a member of the staff, not to one Worker type.
private enum StaffSkill {
    static let manager = "panels-manager"
    static let worker = "panels-worker"
}

/// Settings › Staff: The Boss, the Managers and the skill of every Worker, then Dangerous mode.
struct StaffView: View {
    @Environment(AppStore.self) private var store
    @State private var dangerousModeEditor = DangerousModeEditor()
    private var workersResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillsResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var managerResource: ResourceHandle<EmployeeConfiguration> { store.resources.handle(SettingsResources.managerDefaults) }
    private var dangerousModeResource: ResourceHandle<SettingsDangerousMode> { store.resources.handle(SettingsResources.dangerousMode) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    var body: some View {
        List {
            if let boss = workersResource.value?.chiefOfStaff {
                Section {
                    member(.boss, title: InlineMarkdown.label(boss.label), configuration: boss.launchDefaults) {
                        FeltAvatarView(owner: .chief, size: 28, role: .settled)
                    }
                    if has(StaffSkill.manager) {
                        member(.manager, title: "Manager", configuration: managerResource.value) { SettingsRowIcon(symbol: "person") }
                    }
                    if has(StaffSkill.worker) {
                        member(.workerSkill, title: "Worker skill", configuration: nil) { SettingsRowIcon(symbol: "square.3.layers.3d") }
                    }
                }.listRowBackground(PanelsTheme.raised)
            } else {
                ReadPlaceholder(label: "Reading staff…", error: workersResource.error ?? skillsResource.error) { await load() }
            }
            if let dangerousMode = dangerousModeResource.value {
                Section {
                    SettingsSwitchRow(title: "Dangerous mode", description: Self.dangerousModeWarning, titleColor: PanelsTheme.error,
                                      tint: PanelsTheme.error, isOn: dangerousMode.enabled, failure: dangerousModeEditor.error,
                                      isSaving: dangerousModeEditor.isSaving, identifier: "settings-dangerous-mode") { enabled in
                        Task { await dangerousModeEditor.save(enabled: enabled, using: store.client, resources: store.resources) }
                    } retry: { await dangerousModeEditor.retry(using: store.client, resources: store.resources) }
                } header: { SettingsHeading("Permissions") }.listRowBackground(PanelsTheme.raised)
            }
        }
        .panelsNavigationTitle("Staff").panelsScreen()
        .resourceDemand(workersResource).resourceDemand(skillsResource).resourceDemand(managerResource)
        .resourceDemand(dangerousModeResource).resourceDemand(catalog)
        .panelsRefreshable { await load() }
        .onChange(of: store.baseURL) { _, _ in dangerousModeEditor.resetError() }
    }

    private func has(_ skill: String) -> Bool { skillsResource.value?.skills.contains { $0.name == skill } == true }

    private func member(_ member: StaffMember, title: String, configuration: EmployeeConfiguration?, @ViewBuilder lead: () -> some View) -> some View {
        let words = configuration.map { store.modelWords($0, in: catalog.value) }
        return SettingsLink(route: .settingsPage(.staffMember(member)), copies: [title, words?.text].compactMap { $0 }.joined(separator: "\n")) {
            SettingsRow(title: title, lead: lead) { if let words { SettingsModelValue(words: words) } }
        }
    }

    @MainActor private func load() async {
        async let workers: Void = workersResource.refreshNow()
        async let skills: Void = skillsResource.refreshNow()
        async let manager: Void = managerResource.refreshNow()
        async let dangerousMode: Void = dangerousModeResource.refreshNow()
        _ = await (workers, skills, manager, dangerousMode)
    }

    private static let dangerousModeWarning = "All staff get full access on every machine. Regular Staff grants every permission without User input. Nothing stops a harmful command. If a backend sets access at startup, the change takes effect at the next message."
}

/// The Boss, the Managers or the shared Worker skill: the model it starts with, then its skill.
struct StaffMemberView: View {
    let member: StaffMember
    @Environment(AppStore.self) private var store
    @State private var edit: SkillEdit?
    private var workersResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillsResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var managerResource: ResourceHandle<EmployeeConfiguration> { store.resources.handle(SettingsResources.managerDefaults) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    private var title: String {
        switch member {
        case .boss: InlineMarkdown.label(workersResource.value?.chiefOfStaff.label ?? "The Boss")
        case .manager: "Manager"
        case .workerSkill: "Worker skill"
        }
    }
    private var configuration: EmployeeConfiguration? {
        switch member {
        case .boss: workersResource.value?.chiefOfStaff.launchDefaults
        case .manager: managerResource.value
        case .workerSkill: nil
        }
    }
    private var skill: ManagedSkill? {
        let name: String
        switch member {
        case .boss: return workersResource.value?.chiefOfStaff.skill
        case .manager: name = StaffSkill.manager
        case .workerSkill: name = StaffSkill.worker
        }
        return skillsResource.value?.skills.first { $0.name == name }
    }
    private var skillError: String? { member == .boss ? workersResource.error : skillsResource.error }

    var body: some View {
        List {
            if let configuration {
                let words = store.modelWords(configuration, in: catalog.value)
                Section {
                    SettingsRow("Model", detail: member == .manager ? "Applies to new Managers." : nil) {
                        SettingsModelValue(words: words, backend: configuration.employeeBackend)
                    }.systemCopyText("Model\n" + words.text)
                }.listRowBackground(PanelsTheme.raised)
            }
            if let skill {
                Section {
                    MoreSelectableValue("Name", value: skill.name)
                    description(skill)
                } header: { SettingsHeading("Skill") }.listRowBackground(PanelsTheme.raised)
                Section {
                    PanelsMarkdown(source: skill.markdownBody, baseURL: store.baseURL, textSize: .reading, lazy: true)
                        .padding(.vertical, PanelsTheme.Space.sm)
                } header: { SettingsHeading("Instructions") } footer: {
                    MoreSelectableText("Manage configuration on the web.", style: .footnote, color: PanelsTheme.faint)
                }.listRowBackground(PanelsTheme.recessed)
            } else {
                ReadPlaceholder(label: "Reading the skill…", error: skillError) { await load() }
            }
        }
        .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
        .panelsNavigationTitle(title).panelsScreen()
        .resourceDemand(workersResource, active: member == .boss)
        .resourceDemand(skillsResource, active: member != .boss)
        .resourceDemand(managerResource, active: member == .manager)
        .resourceDemand(catalog, active: member != .workerSkill)
        .panelsRefreshable { await load() }
    }

    private func description(_ skill: ManagedSkill) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            HStack {
                MoreSelectableText("Description")
                Spacer()
                if edit == nil {
                    Button("Edit") { edit = SkillEdit(skill, .description) }.buttonStyle(.borderless)
                        .accessibilityLabel("Edit description").accessibilityIdentifier("staff.edit-description")
                }
            }
            if let edit, edit.field == .description {
                SkillDescriptionFields(edit: edit) { Task { await save(edit) } } cancel: { self.edit = nil }
            } else {
                InlineProse(skill.description).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted).textSelection(.enabled)
            }
        }.padding(.vertical, PanelsTheme.Space.xs)
    }

    @MainActor private func save(_ edit: SkillEdit) async {
        let saved = await edit.save(using: store.client)
        Haptics.play(saved ? .success : .error)
        guard saved else { return }
        await load()
        self.edit = nil
    }

    @MainActor private func load() async {
        switch member {
        case .boss: await workersResource.refreshNow()
        case .manager:
            async let skills: Void = skillsResource.refreshNow()
            async let defaults: Void = managerResource.refreshNow()
            _ = await (skills, defaults)
        case .workerSkill: await skillsResource.refreshNow()
        }
    }
}

private struct SkillDescriptionFields: View {
    @Bindable var edit: SkillEdit
    let save: () -> Void
    let cancel: () -> Void
    @FocusState private var focused: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
            TextField("Description", text: $edit.text, axis: .vertical).lineLimit(3...).focused($focused)
                .padding(PanelsTheme.Space.sm)
                .background(PanelsTheme.recessed, in: RoundedRectangle(cornerRadius: 10))
                .accessibilityIdentifier("staff.description")
            if let error = edit.error { MoreSelectableText(error, style: .footnote, color: PanelsTheme.error) }
            HStack(spacing: PanelsTheme.Space.md) {
                Button(edit.isSaving ? "Saving…" : "Save", action: save).buttonStyle(.borderedProminent).tint(PanelsTheme.strong)
                    .foregroundStyle(PanelsTheme.surface).disabled(!edit.changed).accessibilityIdentifier("staff.save")
                Button("Cancel", action: cancel).foregroundStyle(PanelsTheme.muted)
            }
        }
        .buttonStyle(.borderless).disabled(edit.isSaving)
        .onAppear { focused = true }
    }
}

/// The text of one skill, to read.
struct SettingsSkillView: View {
    let name: String
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var skill: ManagedSkill? { resource.value?.skills.first { $0.name == name } }
    var body: some View {
        ScrollView {
            if let skill {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.lg) {
                    InlineProse(skill.description).font(.title3.weight(.medium)).textSelection(.enabled)
                    PanelsMarkdown(source: skill.markdownBody, baseURL: store.baseURL, textSize: .reading, lazy: true)
                }.frame(maxWidth: .infinity, alignment: .leading).padding(PanelsTheme.Space.lg)
            }
        }
        .screenLoadState("skill", hasContent: skill != nil, error: resource.error) { await resource.refreshNow() }
        .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
        .panelsNavigationTitle(name).navigationBarTitleDisplayMode(.inline).panelsScreen()
        .resourceDemand(resource)
    }
}

extension AppStore {
    /// A launch's model in words. Every settings page uses the home's own model list.
    func modelWords(_ configuration: EmployeeConfiguration, in catalog: TicketBackendCatalog?) -> SettingsModelWords {
        let backend = catalog?.backends.first { $0.id == configuration.employeeBackend }
        return SettingsModelWords(configuration, in: backend, backendLabel: backend?.label(in: drivers) ?? backendLabel(configuration.employeeBackend))
    }
}
