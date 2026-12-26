import SwiftUI

struct SchedulesView: View {
    @Environment(AppStore.self) private var store
    @State private var editor = WatchSwitchEditor()
    private var schedules: ResourceHandle<[ScheduleGroup]> { store.resources.handle(ScheduleResources.all) }
    private var watches: ResourceHandle<WatchList> { store.resources.handle(WatchResources.all) }

    var body: some View {
        List {
            if let scheduled = schedules.value, let watched = watches.value {
                let groups = AutomationGroup.all(scheduled, watched.groups)
                if groups.isEmpty {
                    MoreSelectableText("No tasks, Manager wakes or scripts are set up.", color: PanelsTheme.muted).listRowBackground(Color.clear)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.scripts) { ScriptRow(script: $0, editor: editor) }
                        ForEach(group.schedules, content: row)
                    } header: {
                        HStack(spacing: PanelsTheme.Space.sm) {
                            FeltAvatarView(owner: group.managerId == "chief" ? .chief : .manager(group.managerId), size: 28, role: .still)
                            SettingsHeading(InlineMarkdown.label(group.manager))
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
                if !watched.reads.isEmpty {
                    Section {
                        ForEach(watched.reads) { reads in
                            SettingsRow(title: reads.name, detail: reads.line) { ConnectionIcon(service: reads.service, name: reads.name) } ending: { EmptyView() }
                                .systemCopyText(reads.name + "\n" + reads.line)
                        }
                    } header: { SettingsHeading("Reads by scripts") }.listRowBackground(PanelsTheme.raised)
                }
            } else { ReadPlaceholder(label: "Reading schedules…", error: schedules.error ?? watches.error) { await load() } }
        }
        .panelsNavigationTitle("Schedules").panelsScreen()
        .resourceDemand(schedules).resourceDemand(watches)
        .panelsRefreshable { await load() }
        .onChange(of: store.baseURL) { _, _ in editor.resetError() }
    }

    @MainActor private func load() async {
        async let scheduled: Void = schedules.refreshNow()
        async let watched: Void = watches.refreshNow()
        _ = await (scheduled, watched)
    }

    private func row(_ schedule: SavedSchedule) -> some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
            VStack(alignment: .leading, spacing: 2) {
                Text(schedule.name).foregroundStyle(PanelsTheme.text)
                Text(schedule.line).foregroundStyle(PanelsTheme.muted).font(PanelsTheme.TypeScale.small)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(schedule.next).foregroundStyle(PanelsTheme.text)
                if let last = schedule.last { Text(last).foregroundStyle(schedule.failed ? PanelsTheme.error : PanelsTheme.muted) }
            }.font(PanelsTheme.TypeScale.small)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, PanelsTheme.Space.xs)
        .accessibilityElement(children: .combine)
        .systemCopyText([schedule.name, schedule.line, schedule.next, schedule.last].compactMap { $0 }.joined(separator: "\n"))
    }
}

/// A script, from `web/src/components/settings/ScriptRow.svelte`. The User can delete it while it is off.
private struct ScriptRow: View {
    let script: WatchScript
    let editor: WatchSwitchEditor
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var deletion = SheetAction()
    @State private var asking = false
    private static let question = "Delete this script? The script and what it remembers will be gone."
    private var identifier: String { "watch-script-\(script.id)" }

    var body: some View {
        if asking && !script.on { confirmation }
        else {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                SettingsSwitchRow(title: script.name, tag: "Script", description: script.line(), problem: script.problem(),
                                  isOn: editor.isOn(script), failure: editor.failure(script.id), isSaving: editor.isSaving,
                                  identifier: identifier) { on in
                    let shown = editor.error
                    Task {
                        await editor.save(script.id, on: on, using: store.client, resources: store.resources)
                        Haptics.playError(shown: shown, now: editor.error)
                    }
                } retry: { await editor.retry(using: store.client, resources: store.resources) }
                if !script.on {
                    Button("Delete…") { asking = true }
                        .buttonStyle(.borderless).foregroundStyle(PanelsTheme.error)
                        .disabled(editor.isSaving)
                        .accessibilityIdentifier(identifier + ".delete")
                }
            }
        }
    }

    private var confirmation: some View {
        let buttons = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: PanelsTheme.Space.md))
            : AnyLayout(HStackLayout(spacing: PanelsTheme.Space.lg))
        return VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.sm) {
                Text(script.name).foregroundStyle(PanelsTheme.text)
                Text("Script").font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            }
            Text(Self.question).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
            buttons {
                Button("Cancel") { asking = false; deletion = SheetAction() }
                    .foregroundStyle(PanelsTheme.muted)
                    .accessibilityIdentifier(identifier + ".cancel")
                Button(deletion.busy ? "Deleting…" : "Delete script") {
                    deletion.start {
                        try await store.client.deleteWatch(script.id)
                        await store.resources.handle(WatchResources.all).refreshNow()
                    } onSuccess: {}
                }
                .foregroundStyle(PanelsTheme.error)
                .accessibilityIdentifier(identifier + ".delete-confirm")
            }
            .buttonStyle(.borderless).disabled(deletion.busy)
            if let error = deletion.error { Text(error).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
