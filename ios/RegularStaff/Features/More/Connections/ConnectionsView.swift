import SwiftUI

struct ConnectionsView: View {
    @Environment(AppStore.self) private var store
    @State private var editor = DangerousModeEditor.connections()
    @State private var connecting: ConnectRequest?
    @State private var search = ""
    @State private var lit = false
    @State private var chip: String?
    @State private var openKey: String?
    @Environment(PageFrame.self) private var frame: PageFrame?
    @State private var shown = Self.firstRows
    private static let firstRows = 5
    private var accounts: ResourceHandle<ConnectionAccounts> { store.resources.handle(ConnectionResources.accounts) }
    private var dangerousMode: ResourceHandle<SettingsDangerousMode> { store.resources.handle(ConnectionResources.dangerousMode) }
    private var catalog: ConnectionCatalog { store.connectionCatalog }

    var body: some View {
        List {
            LoginNotEndedNote()
            connected
            if dangerousMode.value != nil {
                Section { ConnectionsDangerousModeRow(editor: editor) }.listRowBackground(RegularStaffTheme.raised)
            }
            ConnectionKeysSection(open: $openKey)
            addService
        }
        .scrollDismissesKeyboard(.immediately)
        .regularStaffNavigationTitle("Connections").regularStaffScreen()
        .resourceDemand(accounts).resourceDemand(dangerousMode)
        .task(id: store.baseURL) { await catalog.load(using: store.client) }
        .regularStaffRefreshable {
            async let list: Void = accounts.refreshNow()
            async let mode: Void = dangerousMode.refreshNow()
            async let services: Void = catalog.load(using: store.client)
            _ = await (list, mode, services)
        }
        .task(id: catalog.showsStopped && accounts.value != nil) { await lightStopped() }
        .onDisappear {
            catalog.loginNotEnded = false
            // A secret does not stay in a page out of sight.
            if let frame, frame.place != .settings { openKey = nil }
        }
        .onChange(of: store.baseURL) { _, _ in editor.resetError(); connecting = nil }
        .sheet(item: $connecting) { ConnectSheet($0, store: store) }
    }

    private func lightStopped() async {
        guard catalog.showsStopped, accounts.value != nil else { return }
        try? await Task.sleep(for: .milliseconds(400))
        lit = true
        try? await Task.sleep(for: .milliseconds(1300))
        lit = false; catalog.showsStopped = false
    }

    private var connected: some View {
        Section {
            if let accounts = accounts.value?.accounts {
                let services = ConnectedService.group(accounts)
                if services.isEmpty { Text("Nothing is connected yet.").foregroundStyle(RegularStaffTheme.muted) }
                ForEach(services) { service in
                    NavigationLink(value: AppRoute.settingsPage(.connection(service: service.service))) {
                        ConnectionRow(service: service.service, name: service.name, title: service.name,
                                      detail: service.stopped != nil ? "Signed out" : service.withoutAccess != nil ? "No access" : nil) {
                            if let stopped = service.stopped {
                                SignInAgainKey(name: service.name) { connecting = .again(stopped, in: catalog.index?.byID[service.service]) }
                            } else if let account = service.withoutAccess {
                                AllowOnMacKey(name: service.name) { connecting = .again(account, in: catalog.index?.byID[service.service]) }
                            } else {
                                let value = service.accounts.count > 1 ? "\(service.accounts.count) accounts" : service.accounts[0].mac?.line ?? service.accounts[0].name
                                if let value { Text(value).font(.subheadline).foregroundStyle(RegularStaffTheme.faint).lineLimit(1).truncationMode(.middle) }
                            }
                        }
                    }
                    .listRowBackground(lit && service.stopped != nil ? RegularStaffTheme.selectedPart : RegularStaffTheme.raised)
                    .animation(RegularStaffTiming.move.animation, value: lit)
                    .accessibilityIdentifier("connection.\(service.service)")
                }
            } else {
                ConnectionPlaceholderRows(count: 4, error: accounts.error, words: "Could not load your connections.") { await accounts.refreshNow() }
            }
        } header: { SettingsHeading("Connected") } footer: {
            Text("Sign in once, and agents on every machine can use it. Disconnect signs them all out.")
                .font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
        }.listRowBackground(RegularStaffTheme.raised)
    }

    @ViewBuilder private var addService: some View {
        Section {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                Image(systemName: "magnifyingglass").foregroundStyle(RegularStaffTheme.faint).accessibilityHidden(true)
                TextField(prompt, text: $search, prompt: .regularStaffPrompt(prompt))
                    .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
                    .accessibilityLabel("Search services").accessibilityIdentifier("connections.search")
                if !search.isEmpty {
                    Button { search = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(RegularStaffTheme.faint).frame(width: 32, height: 32) }
                        .buttonStyle(.borderless).accessibilityLabel("Clear the search")
                }
            }
            .listRowBackground(RegularStaffTheme.recessed)
        } header: { SettingsHeading("Add a service") }
        Section {
            if let index = catalog.index {
                let found = results(index)
                if found.isEmpty { Text("No service has that name.").foregroundStyle(RegularStaffTheme.muted) }
                ForEach(found.prefix(shown)) { service in
                    ConnectionRow(service: service.service, name: service.name, title: service.name) {
                        Button(connectedServices.contains(service.service) ? "Add account" : "Connect") { connecting = .new(service) }
                            .buttonStyle(ConnectionKeyStyle())
                            .accessibilityLabel("\(connectedServices.contains(service.service) ? "Add account to" : "Connect") \(service.name)")
                            .accessibilityIdentifier("connect.\(service.service)")
                    }
                }
                if found.count > shown {
                    Button("Show more") { withAnimation(RegularStaffTiming.move.animation) { shown += 20 } }
                        .frame(maxWidth: .infinity).foregroundStyle(RegularStaffTheme.text)
                        .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
                }
                Button { connecting = .address } label: {
                    SettingsRow("Something else", symbol: "plus", detail: "By its MCP address").contentShape(Rectangle())
                }.foregroundStyle(RegularStaffTheme.text).accessibilityIdentifier("connect.address")
            } else {
                ConnectionPlaceholderRows(count: Self.firstRows, error: catalog.failure, words: "Could not load the services.") {
                    await catalog.load(using: store.client)
                }
            }
        } header: {
            if let index = catalog.index, search.isEmpty { chips(index).textCase(nil).listRowInsets(EdgeInsets()) }
        }.listRowBackground(RegularStaffTheme.raised)
        .onChange(of: search) { _, _ in shown = Self.firstRows * 4 }
    }

    private var prompt: String { catalog.index.map { "Search \($0.count.formatted()) services" } ?? "Search services" }
    private var connectedServices: Set<String> { Set(accounts.value?.accounts.map(\.service) ?? []) }
    private func results(_ index: ConnectionServiceIndex) -> [ConnectionService] {
        guard search.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return index.find(search) }
        return index.list(chip ?? index.chips.first ?? "", connected: connectedServices)
    }

    private func chips(_ index: ConnectionServiceIndex) -> some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                ForEach(index.chips, id: \.self) { name in
                    let isOn = name == (chip ?? index.chips.first)
                    Button { chip = name; shown = Self.firstRows; Haptics.play(.selection) } label: {
                        Text(name).regularStaffScaledFont(size: 13, relativeTo: .footnote, weight: isOn ? .semibold : .regular)
                            .foregroundStyle(isOn ? RegularStaffTheme.ink : RegularStaffTheme.muted)
                            .padding(.horizontal, 13).frame(minHeight: 32)
                            .background(isOn ? RegularStaffTheme.accent : RegularStaffTheme.raised, in: Capsule())
                            .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(isOn ? .isSelected : [])
                }
            }
            .animation(RegularStaffTiming.state.animation, value: chip)
        }
        .scrollClipDisabled()
    }
}

struct LoginNotEndedNote: View {
    @Environment(AppStore.self) private var store
    var body: some View {
        if store.connectionCatalog.loginNotEnded {
            Section {
                Text("GitHub is disconnected here, but GitHub did not confirm that the login ended. Remove \"GitHub CLI\" [on GitHub](https://github.com/settings/applications). That can also sign out gh in your own terminals.")
                    .font(.subheadline).foregroundStyle(RegularStaffTheme.muted)
            }.listRowBackground(RegularStaffTheme.raised)
        }
    }
}

/// The icon, the name and one thing at the end.
struct ConnectionRow<Ending: View>: View {
    let service: String
    let name: String
    let title: String
    var detail: String?
    @ViewBuilder let ending: Ending
    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            ConnectionIcon(service: service, name: name).frame(minWidth: 24)
            if typeSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) { words; ending }.frame(maxWidth: .infinity, alignment: .leading)
            } else {
                words.layoutPriority(1)
                Spacer(minLength: 0)
                ending
            }
        }.padding(.vertical, RegularStaffTheme.Space.xs)
    }
    private var words: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).lineLimit(typeSize.isAccessibilitySize ? 2 : 1).foregroundStyle(RegularStaffTheme.text)
            if let detail { Text(detail).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted) }
        }
    }
}

struct ConnectionPlaceholderRows: View {
    let count: Int
    let error: String?
    let words: String
    let retry: () async -> Void
    var body: some View {
        if error != nil {
            Text(words).foregroundStyle(RegularStaffTheme.muted)
            ScreenRetryButton(retry: retry).frame(maxWidth: .infinity)
        } else {
            ForEach(0..<count, id: \.self) { row in
                HStack(spacing: RegularStaffTheme.Space.md) {
                    RoundedRectangle(cornerRadius: 6).fill(RegularStaffTheme.Item.control).frame(width: 22, height: 22)
                    RoundedRectangle(cornerRadius: 4).fill(RegularStaffTheme.Item.control).frame(width: 110 + CGFloat(row * 37 % 80), height: 12)
                }
                .frame(minHeight: 32).accessibilityHidden(row > 0).accessibilityLabel("Loading")
            }
        }
    }
}
