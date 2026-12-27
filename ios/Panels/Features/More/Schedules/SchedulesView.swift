import SwiftUI

struct SchedulesView: View {
    @Environment(AppStore.self) private var store
    @State private var editor = ScheduleEditor()
    private var schedules: ResourceHandle<[ScheduleGroup]> { store.resources.handle(ScheduleResources.all) }
    private var watches: ResourceHandle<WatchList> { store.resources.handle(WatchResources.all) }

    var body: some View {
        List {
            if let scheduled = schedules.value, let watched = watches.value {
                let groups = AutomationGroup.all(scheduled, watched.groups)
                if groups.isEmpty {
                    MoreSelectableText("No schedules are set up.", color: PanelsTheme.muted).listRowBackground(Color.clear)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.scripts) { ScriptRow(script: $0, editor: editor) }
                        ForEach(group.schedules, id: \.rowID, content: row)
                        ForEach(group.charts) { chart in
                            ScheduleRow(title: chart.name, tag: "Chart",
                                        description: chart.failed ? chart.line : chart.line + "\n" + chart.last,
                                        problem: chart.failed ? chart.last : nil, on: chart.on,
                                        change: ScheduleChange(kind: "chart", id: chart.id, revision: chart.revision, times: [chart.localTime]),
                                        zone: chart.zone, editor: editor)
                        }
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
        .id(store.baseURL)
        .onChange(of: store.baseURL) { _, _ in editor.resetError() }
    }

    @MainActor private func load() async {
        async let scheduled: Void = schedules.refreshNow()
        async let watched: Void = watches.refreshNow()
        _ = await (scheduled, watched)
    }

    private func row(_ schedule: SavedSchedule) -> some View {
        let last = schedule.last.map { $0 + " · 0¢" }
        let done = schedule.paused != true && schedule.nextAt == nil
        let change = schedule.id.map { ScheduleChange(kind: schedule.kind, id: $0, times: schedule.timing.times) }
        return ScheduleRow(title: schedule.name,
                           description: [schedule.line, schedule.next, schedule.failed ? nil : last].compactMap { $0 }.joined(separator: "\n"),
                           problem: schedule.failed ? last : nil, on: schedule.paused != true, change: done ? nil : change,
                           zone: schedule.timing.zone, editor: editor)
    }
}

private struct ScheduleRow: View {
    let title: String
    var tag: String?
    let description: String
    let problem: String?
    let on: Bool
    let change: ScheduleChange?
    let zone: String?
    let editor: ScheduleEditor
    var askDelete: (() -> Void)?

    @Environment(AppStore.self) private var store
    @State private var draft: ScheduleChange?
    @State private var minutes = ""

    var body: some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            if let change {
                let key = change.rowID
                let identifier = change.kind == "script" ? "watch-script-" + change.id : key
                SettingsSwitchRow(title: title, tag: tag, description: description, problem: problem,
                                  isOn: editor.isOn(key, saved: on), failure: draft == nil ? editor.failure(key) : nil,
                                  isSaving: editor.isSaving || draft != nil, identifier: identifier) { next in
                    save(ScheduleChange(kind: change.kind, id: change.id, revision: change.revision, on: next))
                } retry: { await editor.retry(using: store.client, resources: store.resources) }
                if let draft {
                    timing(draft)
                } else {
                    HStack(spacing: PanelsTheme.Space.lg) {
                        Button("Edit") {
                            editor.resetError()
                            minutes = change.everyMinutes.map { String($0) } ?? ""
                            draft = change
                        }
                        .accessibilityLabel("Edit " + title)
                        .accessibilityIdentifier(identifier + ".edit")
                        if let askDelete {
                            Button("Delete…", action: askDelete)
                                .foregroundStyle(PanelsTheme.error)
                                .accessibilityIdentifier(identifier + ".delete")
                        }
                    }.buttonStyle(.borderless).disabled(editor.isSaving)
                }
            } else {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    SettingsRowTitle(title: title, tag: tag)
                    Text(description).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                    if let problem { Text(problem).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
                }
                .accessibilityElement(children: .combine)
                .systemCopyText([title, description, problem].compactMap { $0 }.joined(separator: "\n"))
                if let askDelete {
                    Button("Delete…", action: askDelete).buttonStyle(.borderless).foregroundStyle(PanelsTheme.error)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    @ViewBuilder private func timing(_ value: ScheduleChange) -> some View {
        VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            if let times = value.times {
                ForEach(times.indices, id: \.self) { index in
                    DatePicker(zone ?? "Local time", selection: time(at: index, value: times[index]), displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
                }
            } else {
                TextField("Minutes between checks", text: $minutes).keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder).accessibilityLabel("Minutes between checks")
            }
            HStack(spacing: PanelsTheme.Space.lg) {
                Button("Save") {
                    var updated = value
                    if updated.times == nil { updated.everyMinutes = Int(minutes) }
                    save(updated)
                }.disabled(value.times == nil && (Int(minutes) ?? 0) < 1)
                Button("Cancel") { draft = nil; editor.resetError() }.foregroundStyle(PanelsTheme.muted)
            }.buttonStyle(.borderless)
            if let error = editor.failure(value.rowID) {
                Text(error).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error)
            }
        }.disabled(editor.isSaving)
    }

    // Use a fixed clock for the picker so travel and daylight saving cannot shift a stored time.
    private func time(at index: Int, value: String) -> Binding<Date> {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(secondsFromGMT: 0)
        format.dateFormat = "HH:mm"
        return Binding(get: { format.date(from: value) ?? Date(timeIntervalSince1970: 0) },
                       set: { draft?.times?[index] = format.string(from: $0) })
    }

    private func save(_ change: ScheduleChange) {
        let shown = editor.error
        Task {
            if await editor.save(change, using: store.client, resources: store.resources) { draft = nil }
            Haptics.playError(shown: shown, now: editor.error)
        }
    }
}

/// A script, from `web/src/components/settings/ScriptRow.svelte`. The User can delete it while it is off.
private struct ScriptRow: View {
    let script: WatchScript
    let editor: ScheduleEditor
    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var deletion = SheetAction()
    @State private var asking = false
    private static let question = "Delete this script? The script and what it remembers will be gone."
    private var identifier: String { "watch-script-\(script.id)" }

    var body: some View {
        if asking && !script.on { confirmation }
        else {
            let change = ScheduleChange(kind: "script", id: script.id, times: script.timing?.times,
                                        everyMinutes: script.timing == nil ? script.everySeconds / 60 : nil)
            ScheduleRow(title: script.name, tag: "Script", description: [script.line(), script.usageLine].compactMap { $0 }.joined(separator: "\n"),
                        problem: script.problem(), on: script.on, change: script.completedAt == nil ? change : nil,
                        zone: script.timing?.zone, editor: editor, askDelete: script.on ? nil : { asking = true })
        }
    }

    private var confirmation: some View {
        let buttons = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: PanelsTheme.Space.md))
            : AnyLayout(HStackLayout(spacing: PanelsTheme.Space.lg))
        return VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
            SettingsRowTitle(title: script.name, tag: "Script")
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
