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
                    MoreSelectableText("No schedules are set up.", color: RegularStaffTheme.muted).listRowBackground(Color.clear)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.scripts) { ScriptRow(script: $0, editor: editor) }
                        ForEach(group.schedules, id: \.rowID, content: row)
                        ForEach(group.charts) { chart in
                            ScheduleRow(title: chart.name, tag: "Chart",
                                        description: chart.line, details: chart.details,
                                        problem: chart.failed ? chart.result : nil, on: chart.on,
                                        change: ScheduleChange(kind: "chart", id: chart.id, revision: chart.revision, times: [chart.localTime]),
                                        zone: chart.zone, editor: editor)
                        }
                    } header: {
                        HStack(spacing: RegularStaffTheme.Space.sm) {
                            FeltAvatarView(owner: group.managerId == "chief" ? .chief : .manager(group.managerId), size: 28, role: .still)
                            SettingsHeading(InlineMarkdown.label(group.manager))
                        }
                    }.listRowBackground(RegularStaffTheme.raised)
                }
                if !watched.reads.isEmpty {
                    Section {
                        ForEach(watched.reads) { reads in
                            SettingsRow(title: reads.name, detail: reads.line) { ConnectionIcon(service: reads.service, name: reads.name) } ending: { EmptyView() }
                                .systemCopyText(reads.name + "\n" + reads.line)
                        }
                    } header: { SettingsHeading("Reads by scripts") }.listRowBackground(RegularStaffTheme.raised)
                }
            } else { ReadPlaceholder(label: "Reading schedules…", error: schedules.error ?? watches.error) { await load() } }
        }
        .regularStaffNavigationTitle("Schedules").regularStaffScreen()
        .resourceDemand(schedules).resourceDemand(watches)
        .regularStaffRefreshable { await load() }
        .id(store.baseURL)
        .onChange(of: store.baseURL) { _, _ in editor.resetError() }
    }

    @MainActor private func load() async {
        async let scheduled: Void = schedules.refreshNow()
        async let watched: Void = watches.refreshNow()
        _ = await (scheduled, watched)
    }

    private func row(_ schedule: SavedSchedule) -> some View {
        ScheduleRow(title: schedule.name, tag: schedule.kind == "wake" ? "Reminder" : "Worker",
                    description: schedule.line, details: schedule.details, problem: schedule.failed ? "Failed" : nil,
                    on: schedule.paused != true, change: schedule.change, zone: schedule.timing.zone, editor: editor)
    }
}

private struct ScheduleRow: View {
    let title: String
    var tag: String?
    let description: String
    var broken = false
    private var styledDescription: AttributedString {
        var line = AttributedString(description)
        if broken, let word = line.range(of: "Broken", options: .backwards) {
            line[word].foregroundColor = RegularStaffTheme.error
        }
        return line
    }
    let details: String
    let problem: String?
    let on: Bool
    let change: ScheduleChange?
    let zone: String?
    let editor: ScheduleEditor
    var askDelete: (() -> Void)?

    @Environment(AppStore.self) private var store
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var expanded = false
    @State private var draft: ScheduleChange?
    @State private var minutes = ""

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            if let change {
                let key = change.rowID
                let identifier = change.kind == "script" ? "watch-script-" + change.id : key
                SettingsSwitchRow(title: title, tag: tag, description: description, styledDescription: styledDescription, problem: problem,
                                  isOn: editor.isOn(key, saved: on), failure: draft == nil ? editor.failure(key) : nil,
                                  isSaving: editor.isSaving || draft != nil, identifier: identifier) { next in
                    save(ScheduleChange(kind: change.kind, id: change.id, revision: change.revision, on: next))
                } retry: { await editor.retry(using: store.client, resources: store.resources) }
            } else {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
                    SettingsRowTitle(title: title, tag: tag)
                    Text(styledDescription).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                    if let problem { Text(problem).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
                }
                .accessibilityElement(children: .combine)
                .systemCopyText([title, description, problem].compactMap { $0 }.joined(separator: "\n"))
            }
            if let draft {
                timing(draft)
            } else {
                if change?.once != nil && !on {
                    Text(change?.kind == "script" ? "If the time has passed, set a new date before turning this on." : "If the time has passed, turning this on skips the run. Edit to set a new date.")
                        .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                }
                actions
            }
            if expanded {
                Text(details).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                    .systemCopyText(details)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private var actions: some View {
        let buttons = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RegularStaffTheme.Space.md))
            : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Space.lg))
        return buttons {
            if !details.isEmpty {
                Button(expanded ? "Hide" : "Details") { expanded.toggle() }
                    .accessibilityLabel((expanded ? "Hide details for " : "Details for ") + title)
            }
            if let change {
                let identifier = change.kind == "script" ? "watch-script-" + change.id : change.rowID
                if change.canEditTime {
                    Button("Edit") {
                        editor.resetError()
                        minutes = change.everyMinutes.map { String($0) } ?? ""
                        draft = change
                    }
                    .accessibilityLabel("Edit " + title)
                    .accessibilityIdentifier(identifier + ".edit")
                }
                if let askDelete {
                    Button("Delete…", action: askDelete)
                        .foregroundStyle(RegularStaffTheme.error)
                        .accessibilityIdentifier(identifier + ".delete")
                }
            } else if let askDelete {
                Button("Delete…", action: askDelete).foregroundStyle(RegularStaffTheme.error)
            }
        }.buttonStyle(.borderless).disabled(editor.isSaving)
    }

    @ViewBuilder private func timing(_ value: ScheduleChange) -> some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            if let once = value.once {
                DatePicker("Date", selection: picker(once), displayedComponents: .date)
                    .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
            }
            if let times = value.times {
                ForEach(times.indices, id: \.self) { index in
                    DatePicker(zone ?? "Local time", selection: picker(times[index], timeIndex: index), displayedComponents: .hourAndMinute)
                        .environment(\.timeZone, TimeZone(secondsFromGMT: 0)!)
                }
            } else {
                TextField("Minutes between checks", text: $minutes).keyboardType(.numberPad)
                    .textFieldStyle(.roundedBorder).accessibilityLabel("Minutes between checks")
            }
            HStack(spacing: RegularStaffTheme.Space.lg) {
                Button("Save") {
                    var updated = value
                    if updated.times == nil { updated.everyMinutes = Int(minutes) }
                    save(updated)
                }.disabled(value.times == nil && (Int(minutes) ?? 0) < 1)
                Button("Cancel") { draft = nil; editor.resetError() }.foregroundStyle(RegularStaffTheme.muted)
            }.buttonStyle(.borderless)
            if let error = editor.failure(value.rowID) {
                Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error)
            }
        }.disabled(editor.isSaving)
    }

    // Use a fixed clock for the picker so travel and daylight saving cannot shift a stored time.
    private func picker(_ value: String, timeIndex: Int? = nil) -> Binding<Date> {
        let format = DateFormatter()
        format.locale = Locale(identifier: "en_US_POSIX")
        format.timeZone = TimeZone(secondsFromGMT: 0)
        format.dateFormat = timeIndex == nil ? "yyyy-MM-dd" : "HH:mm"
        return Binding(get: { format.date(from: value) ?? Date(timeIntervalSince1970: 0) }, set: {
            if let timeIndex { draft?.times?[timeIndex] = format.string(from: $0) }
            else { draft?.once = format.string(from: $0) }
        })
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
            ScheduleRow(title: script.name, tag: "Script", description: [script.line(), script.hired?.label, script.hired != nil && !script.on ? HiredScriptState.warning : nil].compactMap { $0 }.joined(separator: " "), broken: script.broken != nil,
                        details: script.details(), problem: nil, on: script.on, change: script.change,
                        zone: script.schedule?.zone, editor: editor, askDelete: script.on ? nil : { asking = true })
        }
    }

    private var confirmation: some View {
        let buttons = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: RegularStaffTheme.Space.md))
            : AnyLayout(HStackLayout(spacing: RegularStaffTheme.Space.lg))
        return VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            SettingsRowTitle(title: script.name, tag: "Script")
            Text(Self.question).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
            buttons {
                Button("Cancel") { asking = false; deletion = SheetAction() }
                    .foregroundStyle(RegularStaffTheme.muted)
                    .accessibilityIdentifier(identifier + ".cancel")
                Button(deletion.busy ? "Deleting…" : "Delete script") {
                    deletion.start {
                        try await store.client.deleteWatch(script.id)
                        await store.resources.handle(WatchResources.all).refreshNow()
                    } onSuccess: {}
                }
                .foregroundStyle(RegularStaffTheme.error)
                .accessibilityIdentifier(identifier + ".delete-confirm")
            }
            .buttonStyle(.borderless).disabled(deletion.busy)
            if let error = deletion.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
