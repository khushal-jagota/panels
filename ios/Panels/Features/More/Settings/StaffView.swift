import SwiftUI

private enum StaffSkill {
    static let manager = "panels-manager"
    static let worker = "panels-worker"
}

struct StaffView: View {
    @Environment(AppStore.self) private var store
    @State private var dangerousModeEditor = DangerousModeEditor()
    @State private var connectionsEditor = DangerousModeEditor.connections()
    @State private var programsEditor = AgentProgramsEditor()
    private var workersResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillsResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var managerResource: ResourceHandle<EmployeeConfiguration> { store.resources.handle(SettingsResources.managerDefaults) }
    private var dangerousModeResource: ResourceHandle<SettingsDangerousMode> { store.resources.handle(SettingsResources.dangerousMode) }
    private var connectionsResource: ResourceHandle<SettingsDangerousMode> { store.resources.handle(ConnectionResources.dangerousMode) }
    private var programsResource: ResourceHandle<AgentPrograms> { store.resources.handle(SettingsResources.agentPrograms) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    var body: some View {
        List {
            if let boss = workersResource.value?.chiefOfStaff {
                Section {
                    member(.boss, title: InlineMarkdown.label(boss.label), configuration: boss.launchDefaults) {
                        FeltAvatarView(owner: .chief, size: 28, role: .settled).padding(.horizontal, -2)
                    }
                    if has(StaffSkill.manager) {
                        member(.manager, title: RoleName.manager, configuration: managerResource.value) { SettingsRowIcon(symbol: "person") }
                    }
                    if has(StaffSkill.worker) {
                        member(.workerSkill, title: "Staff skill", configuration: nil) { SettingsRowIcon(symbol: "square.3.layers.3d") }
                    }
                }.listRowBackground(RegularStaffTheme.raised)
            } else {
                ReadPlaceholder(label: "Reading Managers and staff…", error: workersResource.error ?? skillsResource.error) { await load() }
            }
            if let dangerousMode = dangerousModeResource.value {
                Section {
                    SettingsSwitchRow(title: "Dangerous mode", description: Self.dangerousModeWarning, titleColor: RegularStaffTheme.error,
                                      tint: RegularStaffTheme.error, isOn: dangerousMode.enabled, failure: dangerousModeEditor.error,
                                      isSaving: dangerousModeEditor.isSaving, identifier: "settings-dangerous-mode") { enabled in
                        Task { await dangerousModeEditor.save(enabled: enabled, using: store.client, resources: store.resources) }
                    } retry: { await dangerousModeEditor.retry(using: store.client, resources: store.resources) }
                    ConnectionsDangerousModeRow(editor: connectionsEditor)
                } header: { SettingsHeading("Permissions") }.listRowBackground(RegularStaffTheme.raised)
            }
            AgentProgramsSection(editor: programsEditor)
        }
        .regularStaffNavigationTitle("Managers and staff").regularStaffScreen()
        .resourceDemand(workersResource).resourceDemand(skillsResource).resourceDemand(managerResource)
        .resourceDemand(dangerousModeResource).resourceDemand(connectionsResource).resourceDemand(programsResource).resourceDemand(catalog)
        .regularStaffRefreshable { await load() }
        .onChange(of: store.baseURL) { _, _ in dangerousModeEditor.resetError(); connectionsEditor.resetError(); programsEditor.reset() }
    }

    private func has(_ skill: String) -> Bool { skillsResource.value?.skills.contains { $0.name == skill } == true }

    private func member(_ member: StaffMember, title: String, configuration: EmployeeConfiguration?, @ViewBuilder lead: () -> some View) -> some View {
        let words = configuration.map { store.modelWords($0, in: catalog.value, namesAccount: true) }
        return SettingsLink(route: .settingsPage(.staffMember(member)), copies: [title, words?.text].compactMap { $0 }.joined(separator: "\n")) {
            SettingsRow(title: title, lead: lead) { if let words { SettingsModelValue(words: words) } }
        }
    }

    @MainActor private func load() async {
        async let workers: Void = workersResource.refreshNow()
        async let skills: Void = skillsResource.refreshNow()
        async let manager: Void = managerResource.refreshNow()
        async let dangerousMode: Void = dangerousModeResource.refreshNow()
        async let connections: Void = connectionsResource.refreshNow()
        async let programs: Void = programsResource.refreshNow()
        _ = await (workers, skills, manager, dangerousMode, connections, programs)
    }

    private static let dangerousModeWarning = "The Boss, all Managers and all staff get full access on every machine. Regular Staff grants every permission without asking you. Nothing stops a harmful command. If a backend sets access at startup, the change takes effect at the next message. Connected services have their own switch."
}

struct StaffMemberView: View {
    let member: StaffMember
    @Environment(AppStore.self) private var store
    @State private var edit: SkillEdit?
    @State private var choosingModel = false
    @State private var confirmsDiscard = false
    private var workersResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var skillsResource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var managerResource: ResourceHandle<EmployeeConfiguration> { store.resources.handle(SettingsResources.managerDefaults) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    private var title: String {
        switch member {
        case .boss: InlineMarkdown.label(workersResource.value?.chiefOfStaff.label ?? RoleName.boss)
        case .manager: RoleName.manager
        case .workerSkill: "Staff skill"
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
                Section { model(configuration) }.listRowBackground(RegularStaffTheme.raised)
            }
            if let skill {
                Section {
                    MoreSelectableValue("Name", value: skill.name)
                    description(skill)
                } header: { SettingsHeading("Skill") }.listRowBackground(RegularStaffTheme.raised)
                Section {
                    if let instructions {
                        FormattedTextEditor(source: Bindable(instructions).text, label: "Instructions")
                            .listRowInsets(EdgeInsets()).accessibilityIdentifier("staff.instructions")
                    } else {
                        RegularStaffMarkdown(source: FormattedTextSource.splitHeader(skill.markdownBody).body, baseURL: store.baseURL, textSize: .reading, lazy: true)
                            .padding(.vertical, RegularStaffTheme.Space.sm)
                    }
                } header: {
                    HStack {
                        SettingsHeading("Instructions")
                        Spacer()
                        if edit == nil {
                            Button("Edit") { edit = SkillEdit(skill, .instructions) }.font(.subheadline)
                                .accessibilityLabel("Edit instructions").accessibilityIdentifier("staff.edit-instructions")
                        }
                    }.textCase(nil)
                }.listRowBackground(RegularStaffTheme.recessed)
            } else {
                ReadPlaceholder(label: "Reading the skill…", error: skillError) { await load() }
            }
        }
        .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if let error = instructions?.error {
                MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error)
                    .frame(maxWidth: .infinity, alignment: .leading).padding(RegularStaffTheme.Space.lg).background(RegularStaffTheme.surface)
            }
        }
        // Without Back there is no edge swipe either, so only Cancel leaves a changed text.
        .navigationBarBackButtonHidden(instructions != nil || edit?.changed == true)
        .alert("Discard edit?", isPresented: $confirmsDiscard) {
            Button("Discard edit", role: .destructive) { edit = nil }
            Button("Keep editing", role: .cancel) {}
        }
        .toolbar {
            if let instructions {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel", action: cancel).disabled(instructions.isSaving) }
                ToolbarItem(placement: .confirmationAction) {
                    Button(instructions.isSaving ? "Saving…" : "Save") {
                        // A Japanese keyboard gives its last letters only when it closes.
                        UIApplication.shared.sendAction(#selector(UIResponder.resignFirstResponder), to: nil, from: nil, for: nil)
                        Task { await save(instructions) }
                    }
                        .disabled(!instructions.changed || instructions.isSaving).accessibilityIdentifier("staff.save-instructions")
                }
            }
        }
        // The open text belongs to the home that it came from.
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in edit = nil }
        .regularStaffNavigationTitle(title).regularStaffScreen()
        .resourceDemand(workersResource, active: member == .boss)
        .resourceDemand(skillsResource, active: member != .boss)
        .resourceDemand(managerResource, active: member == .manager)
        .resourceDemand(catalog, active: member != .workerSkill)
        .regularStaffRefreshable { await load() }
    }

    private var instructions: SkillEdit? { edit?.field == .instructions ? edit : nil }

    private func model(_ configuration: EmployeeConfiguration) -> some View {
        let words = store.modelWords(configuration, in: catalog.value, namesAccount: true)
        let backend = catalog.value?.backends.first { $0.id == configuration.employeeBackend }?.label(in: store.drivers) ?? store.backendLabel(configuration.employeeBackend)
        let detail = member == .manager ? "Applies to new Managers." : nil
        let said = ["Model", backend, words.text == backend ? nil : words.text, detail].compactMap { $0 }
        return Button { choosingModel = true } label: {
            SettingsRow("Model", detail: detail) {
                HStack(spacing: RegularStaffTheme.Space.sm) { SettingsModelValue(words: words, backend: configuration.employeeBackend); SettingsChevron() }
            }
        }
        .foregroundStyle(.primary).accessibilityLabel(said.joined(separator: ", ")).accessibilityIdentifier("staff.model")
        .systemCopyText(said.joined(separator: "\n"))
        .sheet(isPresented: $choosingModel) { LaunchModelSheet(member == .boss ? .boss : .manager, saved: configuration) }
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
                SkillDescriptionFields(edit: edit) { Task { await save(edit) } } cancel: { cancel() }
            } else {
                InlineProse(skill.description).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).textSelection(.enabled)
            }
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }

    @MainActor private func save(_ edit: SkillEdit) async {
        let saved = await edit.save(using: store.client)
        Haptics.play(saved ? .success : .error)
        guard saved else { return }
        await load()
        // By now there can be newer words, or another edit.
        if self.edit === edit, !edit.changed { self.edit = nil }
    }

    private func cancel() {
        if edit?.changed == true { confirmsDiscard = true } else { edit = nil }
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
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            TextField("Description", text: $edit.text, axis: .vertical).lineLimit(3...).focused($focused)
                .padding(RegularStaffTheme.Space.sm)
                .background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: 10))
                .accessibilityIdentifier("staff.description")
            if let error = edit.error { MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error) }
            HStack(spacing: RegularStaffTheme.Space.md) {
                Button(edit.isSaving ? "Saving…" : "Save", action: save).buttonStyle(.borderedProminent).tint(RegularStaffTheme.strong)
                    .foregroundStyle(RegularStaffTheme.surface).disabled(!edit.changed).accessibilityIdentifier("staff.save")
                Button("Cancel", action: cancel).foregroundStyle(RegularStaffTheme.muted)
            }
        }
        .buttonStyle(.borderless).disabled(edit.isSaving)
        .onAppear { focused = true }
    }
}

struct SettingsSkillView: View {
    let name: String
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<SettingsSkills> { store.resources.handle(SettingsResources.skills) }
    private var skill: ManagedSkill? { resource.value?.skills.first { $0.name == name } }
    var body: some View {
        ScrollView {
            if let skill {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.lg) {
                    InlineProse(skill.description).font(.title3.weight(.medium)).textSelection(.enabled)
                    RegularStaffMarkdown(source: FormattedTextSource.splitHeader(skill.markdownBody).body, baseURL: store.baseURL, textSize: .reading, lazy: true)
                        .padding(RegularStaffTheme.Space.lg).background(RegularStaffTheme.well, in: .rect(cornerRadius: RegularStaffTheme.wellRadius))
                }.frame(maxWidth: .infinity, alignment: .leading).padding(RegularStaffTheme.Space.lg)
            }
        }
        .screenLoadState("skill", hasContent: skill != nil, error: resource.error) { await resource.refreshNow() }
        .modifier(ProseLinkNavigation(dock: .conversation(.chief)))
        .regularStaffNavigationTitle(name).navigationBarTitleDisplayMode(.inline).regularStaffScreen()
        .resourceDemand(resource)
    }
}

extension AppStore {
    /// `namesAccount`: a Worker type has no account of its own.
    func modelWords(_ configuration: EmployeeConfiguration, in catalog: TicketBackendCatalog?, namesAccount: Bool = false) -> SettingsModelWords {
        let backend = catalog?.backends.first { $0.id == configuration.employeeBackend }
        var words = SettingsModelWords(configuration, in: backend, backendLabel: backend?.label(in: drivers) ?? backendLabel(configuration.employeeBackend))
        if namesAccount { words.account = agentAccounts?.shownName(configuration.employeeAccountId, of: configuration.employeeBackend) }
        return words
    }
}
