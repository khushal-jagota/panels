import SwiftUI

/// Settings → Devices: the home, which is not removable, then each app that reached it.
/// A device's page can remove it. The removed app erases itself when it next reaches the home.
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
                    Label {
                        VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                            MoreSelectableText(list.home.name)
                            MoreSelectableText("Your Regular Staff lives here", style: .footnote, color: PanelsTheme.muted)
                        }
                    } icon: { Image(systemName: "desktopcomputer") }
                    .padding(.vertical, PanelsTheme.Space.xs)
                    .accessibilityIdentifier("devices.home")
                }.listRowBackground(PanelsTheme.raised)
                Section {
                    ForEach(list.devices) { device in
                        Button { opened = device } label: { DeviceRow(device: device) }
                            .foregroundStyle(PanelsTheme.text)
                            .accessibilityIdentifier("devices.row.\(device.id)")
                    }
                } footer: {
                    if let removedName {
                        Text("\(removedName) removed").font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                            .accessibilityIdentifier("devices.removed")
                    }
                }.listRowBackground(PanelsTheme.raised)
            } else { ReadPlaceholder(label: "Reading devices…", error: error) { await load() } }
        }
        .panelsNavigationTitle("Devices").panelsScreen()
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
        .panelsRefreshable { await load() }
    }

    @MainActor private func load() async {
        do {
            let result = try await store.client.devices()
            try Task.checkCancellation()
            list = result; error = nil
        } catch { if !Task.isCancelled { self.error = ServerReadFailure.note(error) } }
    }
}

private struct DeviceRow: View {
    let device: DeviceEntry
    var body: some View {
        HStack(spacing: PanelsTheme.Space.md) {
            Label {
                VStack(alignment: .leading, spacing: PanelsTheme.Space.xs) {
                    Text(device.title)
                    Text(device.thisDevice ? "This iPhone" : "Last used \(DeviceTimes.used(device.lastUsed))")
                        .font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                }
            } icon: { Image(systemName: device.symbol) }
            Spacer(minLength: PanelsTheme.Space.sm)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(PanelsTheme.faint)
        }
        .padding(.vertical, PanelsTheme.Space.xs)
        .contentShape(Rectangle())
    }
}

/// One device: when it was added and last used, and Remove, which asks to confirm.
struct DeviceDetailView: View {
    let device: DeviceEntry
    let removed: (DeviceEntry) -> Void
    @Environment(AppStore.self) private var store
    @State private var confirming = false
    @State private var removing = false
    @State private var error: String?

    var body: some View {
        List {
            Section {
                MoreSelectableValue("Kind", value: device.kindLabel)
                MoreSelectableValue("Added", value: DeviceTimes.day(device.added))
                MoreSelectableValue("Last used", value: device.thisDevice ? "Now" : DeviceTimes.used(device.lastUsed))
            }.listRowBackground(PanelsTheme.raised)
            if !device.canRemove {
                Section {
                    MoreSelectableText("This is the device you are using. Remove it from another device.", style: .footnote, color: PanelsTheme.muted)
                }.listRowBackground(PanelsTheme.raised)
            } else {
                Section {
                    Button(role: .destructive) { confirming = true } label: {
                        Text(removing ? "Removing…" : "Remove from Regular Staff")
                    }
                    .disabled(removing)
                    .accessibilityIdentifier("devices.remove")
                    // On the button, so the confirm points at Remove where iOS shows a popover.
                    .confirmationDialog("Remove \(device.title)?", isPresented: $confirming, titleVisibility: .visible) {
                        Button("Remove from Regular Staff", role: .destructive) { Task { await remove() } }
                    } message: {
                        Text("It erases what it kept when it next connects.")
                    }
                    if let error { MoreSelectableText(error, style: .footnote, color: PanelsTheme.error) }
                } footer: {
                    Text("\(device.title) will no longer reach your Regular Staff. When it next connects, it erases what it kept and returns to its start. If you find it, you can add it again.")
                }.listRowBackground(PanelsTheme.raised)
            }
        }
        .panelsNavigationTitle(device.title).panelsScreen()
    }

    @MainActor private func remove() async {
        removing = true; error = nil
        defer { removing = false }
        do {
            try await store.client.removeDevice(device)
            Haptics.play(.success)
            removed(device)
        } catch { self.error = ServerActionFailure.message(error) }
    }
}

enum DeviceTimes {
    static func day(_ date: Date, now: Date = .now) -> String {
        let sameYear = Calendar.current.isDate(date, equalTo: now, toGranularity: .year)
        return date.formatted(sameYear ? .dateTime.day().month(.wide) : .dateTime.day().month(.wide).year())
    }
    static func used(_ date: Date, now: Date = .now) -> String {
        let minutes = Int(now.timeIntervalSince(date) / 60)
        if minutes < 5 { return "just now" }
        if minutes < 60 { return "\(minutes) minutes ago" }
        if Calendar.current.isDate(date, inSameDayAs: now) { return minutes / 60 == 1 ? "an hour ago" : "\(minutes / 60) hours ago" }
        if Calendar.current.isDateInYesterday(date) { return "yesterday" }
        return day(date, now: now)
    }
}
