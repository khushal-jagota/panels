import SwiftUI

/// The modes of each agent program, with the names of the program.
struct AgentProgramsSection: View {
    let editor: AgentProgramsEditor
    @Environment(AppStore.self) private var store
    @State private var showsRest = false
    private var resource: ResourceHandle<AgentPrograms> { store.resources.handle(SettingsResources.agentPrograms) }
    private var isDangerous: Bool { store.resources.handle(SettingsResources.dangerousMode).value?.enabled == true }

    var body: some View {
        if let value = resource.value {
            let programs = value.programs.map { $0.with(mode: editor.chosen[$0.program]) }
            let rest = programs.filter { !$0.installed }
            Section {
                ForEach(programs.filter(\.installed)) { AgentProgramRow(program: $0, editor: editor) }
                if !rest.isEmpty {
                    DisclosureGroup(isExpanded: $showsRest) {
                        ForEach(rest) { AgentProgramRow(program: $0, editor: editor) }
                    } label: {
                        SettingsRow("Not installed") {
                            Text(rest.count == 1 ? "1 program" : "\(rest.count) programs").font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
                        }
                    }.accessibilityIdentifier("settings-programs-not-installed")
                }
            } header: { SettingsHeading("Agent programs") } footer: {
                Text(isDangerous ? "Dangerous mode is on. Regular Staff says yes to each question of these programs. Their modes do not change."
                     : "Each program has its own modes. A mode that asks stops mistakes. It is not a wall.")
                    .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
            }.listRowBackground(RegularStaffTheme.raised)
        } else if let failure = resource.failure {
            let isOldHome = failure.status == 404
            Section {
                Text(isOldHome ? HomeNeed.message + "." : "Could not read the agent programs.")
                    .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                if !isOldHome { Button("Try again") { Task { await resource.refreshNow() } } }
            } header: { SettingsHeading("Agent programs") }.listRowBackground(RegularStaffTheme.raised)
        }
    }
}

private struct AgentProgramRow: View {
    let program: AgentProgram
    let editor: AgentProgramsEditor
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var copied: String?

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
            let line = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: RegularStaffTheme.Space.xs))
                : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Space.md))
            line {
                HStack(spacing: RegularStaffTheme.Space.md) {
                    ConversationBackendMark(backend: program.program).accessibilityHidden(true).frame(width: 24)
                    Text(program.label).foregroundStyle(RegularStaffTheme.text)
                }.frame(maxWidth: .infinity, alignment: .leading)
                if program.modes.isEmpty { Text("No modes").font(.subheadline).foregroundStyle(RegularStaffTheme.muted) } else { menu }
            }
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                if let detail = program.detail { Text(detail) }
                ForEach(program.sandboxNotes, id: \.computer) { missing in
                    Text(missing.words(for: program.label))
                    if let command = missing.installCommand {
                        Button(copied == command ? "Copied" : "Copy install command") { copy(command) }
                            .buttonStyle(.borderless).foregroundStyle(RegularStaffTheme.Item.action).frame(minHeight: 32)
                    }
                }
                if let note = editor.notes[program.program] { Text(note).accessibilityIdentifier("settings-program-note.\(program.program)") }
                if let error = editor.errors[program.program] { Text(error).foregroundStyle(RegularStaffTheme.error) }
            }
            .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).fixedSize(horizontal: false, vertical: true)
            .padding(.leading, typeSize.isAccessibilitySize ? 0 : 24 + RegularStaffTheme.Space.md)
        }
        .padding(.vertical, RegularStaffTheme.Space.xs)
        .accessibilityElement(children: .contain).accessibilityIdentifier("settings-program.\(program.program)")
    }

    private var menu: some View {
        Menu {
            ForEach(program.modes) { mode in
                Toggle(isOn: Binding(get: { mode.id == program.mode }, set: { _ in choose(mode.id) })) {
                    Text(mode.label)
                    Text(mode.detail)
                }
            }
        } label: {
            HStack(spacing: RegularStaffTheme.Space.xs) {
                Text(program.chosen?.label ?? "Another mode").multilineTextAlignment(.trailing)
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(RegularStaffTheme.faint)
            }
            .font(.subheadline).foregroundStyle(RegularStaffTheme.muted).frame(minHeight: 44).contentShape(Rectangle())
        }
        .accessibilityLabel("\(program.label) mode").accessibilityValue(program.chosen?.label ?? "Another mode")
        .accessibilityIdentifier("settings-program-mode.\(program.program)")
    }

    private func choose(_ mode: String) {
        guard mode != program.mode else { return }
        Haptics.play(.selection)
        Task { await editor.choose(program.program, mode: mode, using: store.client, resources: store.resources) }
    }
    private func copy(_ command: String) {
        UIPasteboard.general.string = command
        Haptics.play(.success)
        copied = command
        Task { try? await Task.sleep(for: .seconds(2)); if copied == command { copied = nil } }
    }
}
