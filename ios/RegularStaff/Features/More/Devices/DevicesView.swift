import SwiftUI

struct DevicesView: View {
    @Environment(AppStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var list: DevicesList?
    @State private var error: String?
    @State private var opened: DeviceEntry?
    @State private var removedName: String?

    var body: some View {
        List {
            if let list {
                Section {
                    HStack(spacing: RegularStaffTheme.Space.md) {
                        SettingsRowIcon(symbol: TicketMachine.symbol(icon: list.home.icon))
                        VStack(alignment: .leading, spacing: 2) {
                            MoreSelectableText(list.home.name)
                            MoreSelectableText("Your Regular Staff lives here", style: .footnote, color: RegularStaffTheme.muted)
                        }
                    }
                    .padding(.vertical, RegularStaffTheme.Space.xs)
                    .accessibilityIdentifier("devices.home")
                } header: { SettingsHeading("Your Regular Staff") }.listRowBackground(RegularStaffTheme.raised)
                Section {
                    ForEach(list.devices) { device in
                        Button { opened = device } label: {
                            SettingsRow(device.title, symbol: device.symbol, detail: device.line()) { SettingsChevron() }.contentShape(Rectangle())
                        }
                            .foregroundStyle(RegularStaffTheme.text)
                            .systemCopyText(device.title + "\n" + device.line())
                            .accessibilityIdentifier("devices.row.\(device.id)")
                    }
                } header: {
                    HStack(spacing: RegularStaffTheme.Space.sm) {
                        SettingsHeading("Devices")
                        if let removedName {
                            Text("\(removedName) removed").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                                .accessibilityIdentifier("devices.removed")
                        }
                    }
                }.listRowBackground(RegularStaffTheme.raised)
            } else { ReadPlaceholder(label: "Reading devices…", error: error) { await load() } }
        }
        .regularStaffNavigationTitle("Devices").regularStaffScreen()
        .navigationDestination(item: $opened) { device in
            DeviceDetailView(device: device) { removed in
                opened = nil
                removedName = removed.title
                list = list?.without(removed)
                Task { await load() }
            }
            .modifier(ServerConnectionBannerInset())
        }
        .task(id: "\(store.baseURL):\(scenePhase == .active):\(store.connectionSession)") {
            guard scenePhase == .active else { return }
            await load()
        }
        .regularStaffRefreshable { await load() }
    }

    @MainActor private func load() async {
        do {
            let result = try await store.client.devices()
            try Task.checkCancellation()
            list = result; error = nil
        } catch { if !Task.isCancelled { self.error = ServerReadFailure.note(error) } }
    }
}

struct DeviceDetailView: View {
    let device: DeviceEntry
    let removed: (DeviceEntry) -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var confirming = false
    @State private var removing = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                MoreSelectableValue("Kind", value: device.kindLabel)
                MoreSelectableValue("Added", value: DeviceTimes.day(device.added))
                MoreSelectableValue("Last used", value: device.lastUsedLabel)
            }.listRowBackground(RegularStaffTheme.raised)
            Section {
                if device.canRemove { removeRow } else {
                    VStack(alignment: .leading, spacing: 2) {
                        MoreSelectableText("Remove")
                        MoreSelectableText("This is the device you are using. To remove it, open Settings, Devices on another device.", style: .footnote, color: RegularStaffTheme.muted)
                    }.padding(.vertical, RegularStaffTheme.Space.xs)
                }
            }.listRowBackground(RegularStaffTheme.raised)
        }
        .regularStaffNavigationTitle(device.title).regularStaffScreen()
    }

    /// The explanation always shows. The question changes only the buttons, in their own place.
    private var removeRow: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            VStack(alignment: .leading, spacing: 2) {
                MoreSelectableText("Remove")
                MoreSelectableText("\(device.title) will no longer reach your Regular Staff. When it next connects, it erases what it kept and returns to its start. If you find it, you can add it again.",
                                   style: .footnote, color: RegularStaffTheme.muted)
                if let error { MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error) }
            }
            // Borderless and bordered buttons take their own taps, so the row itself does nothing.
            HStack(spacing: RegularStaffTheme.Space.sm) {
                if confirming {
                    Button("Cancel") { confirming = false }.disabled(removing)
                        .accessibilityIdentifier("devices.remove.cancel")
                    Button(role: .destructive) { Task { await remove() } } label: { Text(removing ? "Removing…" : "Remove from Regular Staff") }
                        .disabled(removing)
                        .accessibilityIdentifier("devices.remove.confirm")
                } else {
                    Button("Remove…", role: .destructive) { confirming = true; error = nil }
                        .accessibilityIdentifier("devices.remove")
                }
            }
            .buttonStyle(.bordered)
            .animation(reduceMotion ? nil : RegularStaffTiming.state.animation, value: confirming)
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }

    @MainActor private func remove() async {
        removing = true; error = nil
        defer { removing = false }
        do {
            try await store.client.removeDevice(device)
            Haptics.play(.success)
            removed(device)
        } catch { self.error = ServerActionFailure.message(error); confirming = false; Haptics.play(.error) }
    }
}

enum DeviceTimes {
    static func day(_ date: Date, now: Date = .now) -> String {
        let sameYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
        return date.formatted(sameYear ? .dateTime.day().month(.wide) : .dateTime.day().month(.wide).year())
    }
}
