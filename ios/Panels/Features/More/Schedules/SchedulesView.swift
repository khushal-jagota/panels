import SwiftUI

struct SchedulesView: View {
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<[ScheduleGroup]> { store.resources.handle(ScheduleResources.all) }

    var body: some View {
        List {
            if let groups = resource.value {
                if groups.isEmpty {
                    MoreSelectableText("No Tickets or Manager wakes are scheduled.", color: PanelsTheme.muted).listRowBackground(Color.clear)
                }
                ForEach(groups) { group in
                    Section {
                        ForEach(group.schedules, content: row)
                    } header: {
                        HStack(spacing: PanelsTheme.Space.sm) {
                            FeltAvatarView(owner: group.managerId == "chief" ? .chief : .manager(group.managerId), size: 28, role: .still)
                            SettingsHeading(InlineMarkdown.label(group.manager))
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
            } else { ReadPlaceholder(label: "Reading schedules…", error: resource.error) { await resource.refreshNow() } }
        }
        .panelsNavigationTitle("Schedules").panelsScreen()
        .resourceDemand(resource)
        .panelsRefreshable { await resource.refreshNow() }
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
