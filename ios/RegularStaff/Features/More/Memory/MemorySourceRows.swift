import SwiftUI

/// The sheets of the list of sources. The page or the step that shows the list owns it, because the rows come and go.
@MainActor @Observable final class MemorySourceSheets {
    var connecting: ConnectRequest?
    var channels: MemoryAccount?
}

/// What self-improving staff learns from. The setup and the page show the same rows.
struct MemorySourceRows: View {
    /// A step of the setup shows the first services only.
    var isSetup = false
    let sheets: MemorySourceSheets
    @State private var more = false
    @State private var link = ""
    @State private var addsLink = false
    @State private var linkAction = SheetAction()
    @State private var removal = SheetAction()
    @State private var removing: String?
    @Environment(AppStore.self) private var store
    private var memory: StaffMemory { store.memory }
    private var catalog: ConnectionServiceIndex? { store.connectionCatalog.index }

    var body: some View {
        if let sources = memory.sources, let catalog {
            let offered = MemoryWords.offered.compactMap { catalog.byID[$0] }
            let missing = { (service: ConnectionService) in !sources.accounts.contains { $0.service == service.service } }
            let macs = sources.accounts.filter { $0.service == "imessage" }
            ForEach(sources.accounts.filter { $0.service != "imessage" }) { account($0) }
            ForEach(offered.prefix(MemoryWords.firstOffered).filter(missing)) { connect($0) }
            if macs.isEmpty { ForEach(MemoryMacSource.allCases) { mac($0, nil) } }
            ForEach(macs) { account in ForEach(MemoryMacSource.allCases) { mac($0, account) } }
            if !isSetup || more {
                ForEach(offered.dropFirst(MemoryWords.firstOffered).filter(missing)) { connect($0) }
                linkForm
                ForEach(sources.links) { link($0) }
            } else {
                Button("Show more") { withAnimation(RegularStaffTiming.move.animation) { more = true } }
                    .buttonStyle(.plain).foregroundStyle(RegularStaffTheme.text).frame(maxWidth: .infinity, minHeight: 44).contentShape(Rectangle())
            }
        } else {
            ConnectionPlaceholderRows(count: 4, error: memory.list.error ?? store.connectionCatalog.failure, words: "Could not load your accounts.") {
                async let sources: Void = memory.list.refreshNow()
                async let services: Void = store.connectionCatalog.load(using: store.client)
                _ = await (sources, services)
            }
        }
    }

    // MARK: Accounts

    @ViewBuilder private func account(_ account: MemoryAccount) -> some View {
        if account.state == "signed_out" {
            ConnectionRow(service: account.service, name: account.serviceName, title: account.serviceName, detail: "Signed out") {
                SignInAgainKey(name: account.label) { sheets.connecting = signInAgain(account) }
            }
        } else if account.needsSignIn {
            VStack(alignment: .leading, spacing: 2) {
                ConnectionRow(service: account.service, name: account.serviceName, title: account.serviceName, detail: account.name) {
                    Button("Sign in") {
                        var request = signInAgain(account)
                        request.withoutKey = true
                        sheets.connecting = request
                    }.buttonStyle(ConnectionKeyStyle()).accessibilityLabel("Sign in to \(account.label)")
                }
                Text("Connected with a key, so your staff cannot learn from it.").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
            }
        } else {
            MemorySwitchRow(title: account.serviceName, description: [account.name, account.notes].compactMap { $0 }.joined(separator: "\n"),
                            lead: AnyView(ConnectionIcon(service: account.service, name: account.serviceName).frame(minWidth: 24)),
                            isOn: account.learns, identifier: "memory.learn.\(account.accountId)") { .learn(account: account.accountId, $0) }
            if account.channels != nil, account.learns { MemoryChannelsRow(account: account, open: isSetup ? { sheets.channels = account } : nil) }
        }
    }
    private func signInAgain(_ account: MemoryAccount) -> ConnectRequest {
        let connected = store.resources.handle(ConnectionResources.accounts).value?.accounts.first { $0.accountId == account.accountId }
        guard let connected else { return .init(service: account.service, name: account.serviceName, ways: catalog?.byID[account.service]?.ways ?? []) }
        return .again(connected, in: catalog?.byID[account.service])
    }
    private func connect(_ service: ConnectionService) -> some View {
        ConnectionRow(service: service.service, name: service.name, title: service.name, detail: MemoryWords.cost(of: service.service)) {
            Button("Connect") {
                var request = ConnectRequest.new(service)
                request.withoutKey = MemoryWords.withoutKey.contains(service.service)
                sheets.connecting = request
            }
            .buttonStyle(ConnectionKeyStyle()).accessibilityLabel("Connect \(service.name)").accessibilityIdentifier("memory.connect.\(service.service)")
        }
    }

    // MARK: Mac

    @ViewBuilder private func mac(_ source: MemoryMacSource, _ account: MemoryAccount?) -> some View {
        if let account, let mac = account.mac, account.state == "active", !mac.lacksAccess(source.right) {
            MemorySwitchRow(title: source.name, description: [mac.line, source == .imessage ? account.notes : nil].compactMap { $0 }.joined(separator: "\n"),
                            lead: AnyView(MemoryMacIcon(source: source).frame(minWidth: 24)),
                            isOn: source.learns(account), identifier: "memory.learn.\(source.id)") { source.change(account.accountId, $0) }
        } else {
            let mac = account?.state == "active" ? account?.mac : nil
            SettingsRow(title: source.name, detail: mac.map { "\($0.line), no access" }, lead: { MemoryMacIcon(source: source).frame(minWidth: 24) }) {
                Button(mac == nil ? "Connect" : "Allow") {
                    var request = account.map(signInAgain) ?? .init(service: "imessage", name: MemoryMacSource.imessage.name)
                    request.right = source.right
                    sheets.connecting = request
                }
                .buttonStyle(ConnectionKeyStyle()).accessibilityLabel((mac == nil ? "Connect " : "Allow ") + source.name)
                .accessibilityIdentifier("memory.connect.\(source.id)")
            }
        }
    }

    // MARK: Links

    private var linkForm: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
            SettingsRow("Your videos, podcasts and blogs", symbol: "link", detail: "Public links. No sign-in.") {
                if !addsLink {
                    Button("Add link") { withAnimation(RegularStaffTiming.move.animation) { addsLink = true } }.buttonStyle(ConnectionKeyStyle())
                        .accessibilityIdentifier("memory.add-link")
                }
            }
            if addsLink {
                ConnectField(label: "Link to a channel, a podcast or a blog", text: $link, pastes: true, keyboard: .URL).disabled(linkAction.busy)
                if let error = linkAction.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    Button("Cancel") { addsLink = false; link = "" }.buttonStyle(ConnectionButtonStyle(kind: .quiet))
                    Button("Add") {
                        let address = link.trimmingCharacters(in: .whitespacesAndNewlines)
                        linkAction.start({ try await memory.change(.addLink(address)) }, onSuccess: { addsLink = false; link = "" })
                    }
                    .buttonStyle(ConnectionButtonStyle()).disabled(link.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }.disabled(linkAction.busy)
            }
        }
    }
    private func link(_ link: MemoryLink) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            SettingsRow(link.shortAddress, symbol: "link", detail: link.detail) {
                Button("Remove") { removing = link.id; removal.start({ try await memory.change(.removeLink(link.id)) }, onSuccess: {}) }
                    .buttonStyle(ConnectionKeyStyle()).disabled(removal.busy).accessibilityLabel("Remove \(link.shortAddress)")
            }
            if removing == link.id, let error = removal.error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
        }
    }
}

extension View {
    func memorySourceSheets(_ sheets: MemorySourceSheets, isSetup: Bool = false) -> some View { modifier(MemorySourceSheetViews(sheets: sheets, isSetup: isSetup)) }
}
private struct MemorySourceSheetViews: ViewModifier {
    @Bindable var sheets: MemorySourceSheets
    let isSetup: Bool
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        content
            .resourceDemand(store.memory.list)
            .resourceDemand(store.resources.handle(ConnectionResources.accounts))
            .task(id: store.baseURL) { await store.connectionCatalog.load(using: store.client) }
            .sheet(item: $sheets.connecting) { request in
                ConnectSheet(request, store: store, ending: { AnyView(MemoryNowLearns(account: $0, source: request.right == .contacts ? .contacts : .imessage, hasChannels: request.service == "slack", isSetup: isSetup)) })
            }
            .sheet(item: $sheets.channels) { account in
                NavigationStack {
                    MemoryChannelsPage(account: account.accountId).toolbar {
                        ToolbarItem(placement: .confirmationAction) { Button("Done") { sheets.channels = nil } }
                    }
                }
            }
    }
}

/// The end of the connect sheet, when a screen of the memory opened it. The person connected the account for the memory, so its switch goes on here.
private struct MemoryNowLearns: View {
    let account: String
    /// Apple Contacts has a switch of its own. Every other account has one switch.
    let source: MemoryMacSource
    let hasChannels: Bool
    let isSetup: Bool
    @Environment(AppStore.self) private var store
    @State private var failure: String?
    @State private var isOn = false

    var body: some View {
        VStack(spacing: RegularStaffTheme.Space.md) {
            Text(words).font(.subheadline).foregroundStyle(failure == nil ? RegularStaffTheme.muted : RegularStaffTheme.error).multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
            if hasChannels, isOn {
                ScrollView { LazyVStack(spacing: 0) { MemoryChannelRows(account: account) } }.frame(height: 300)
            }
        }
        .task {
            do { try await store.memory.change(source.change(account, true)); isOn = true }
            catch { failure = ServerActionFailure.message(error) }
        }
    }
    private var words: String {
        if let failure { return "Self-improving staff does not learn from it yet. \(failure)" }
        if hasChannels { return "Choose the channels that your staff learns from." }
        return isSetup ? "Self-improving staff will learn from it after you turn it on." : "Self-improving staff now learns from it."
    }
}

// MARK: Channels

/// Opens the channels of one Slack account.
struct MemoryChannelsRow: View {
    let account: MemoryAccount
    /// Nil pushes the page.
    var open: (() -> Void)?
    var body: some View {
        let row = SettingsRow("Channels") {
            Text(account.channelsText).font(.subheadline).foregroundStyle(RegularStaffTheme.faint)
        }
        Group {
            if let open {
                Button(action: open) { HStack { row; SettingsChevron() }.contentShape(Rectangle()) }.buttonStyle(.plain)
            } else {
                NavigationLink(value: AppRoute.settingsPage(.memoryChannels(account: account.accountId))) { row }
            }
        }
        .padding(.leading, 36).accessibilityIdentifier("memory.channels.\(account.accountId)")
    }
}

struct MemoryChannelsPage: View {
    let account: String
    @Environment(AppStore.self) private var store
    var body: some View {
        let source = store.memory.sources?.accounts.first { $0.accountId == account }
        List { Section { MemoryChannelRows(account: account) } header: { if let source { SettingsHeading(source.label) } }.listRowBackground(RegularStaffTheme.raised) }
            .regularStaffNavigationTitle("Channels").navigationBarTitleDisplayMode(.inline).regularStaffScreen()
            .scrollDismissesKeyboard(.immediately)
            .resourceDemand(store.memory.list)
    }
}

/// Each press saves at once.
private struct MemoryChannelRows: View {
    let account: String
    @Environment(AppStore.self) private var store
    @State private var channels: [MemoryChannel]?
    @State private var chosen: Set<String> = []
    @State private var saved: Set<String> = []
    @State private var error: String?
    @State private var search = ""
    @State private var presses = 0

    private var found: [MemoryChannel] {
        let wanted = search.trimmingCharacters(in: .whitespaces).drop { $0 == "#" }
        return wanted.isEmpty ? channels ?? [] : (channels ?? []).filter { $0.name.localizedCaseInsensitiveContains(wanted) }
    }

    var body: some View {
        if let channels {
            if let error { Text(error).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.error) }
            if channels.isEmpty { note("This account is in no channel yet.") }
            else {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    Image(systemName: "magnifyingglass").foregroundStyle(RegularStaffTheme.faint).accessibilityHidden(true)
                    TextField("Search channels", text: $search, prompt: .regularStaffPrompt("Search \(channels.count) channels"))
                        .textInputAutocapitalization(.never).autocorrectionDisabled().submitLabel(.search)
                }.frame(minHeight: 44)
                ForEach(found) { channel in
                    Button { toggle(channel.id) } label: {
                        HStack(spacing: RegularStaffTheme.Space.md) {
                            Text("#" + channel.name).lineLimit(1).foregroundStyle(RegularStaffTheme.text)
                            Spacer(minLength: 0)
                            if channel.private { Text("Private").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint) }
                            Image(systemName: "checkmark").foregroundStyle(RegularStaffTheme.accent).opacity(chosen.contains(channel.id) ? 1 : 0).accessibilityHidden(true)
                        }.frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain).accessibilityAddTraits(chosen.contains(channel.id) ? .isSelected : [])
                }
                if found.isEmpty { note("No channel has that name.") }
            }
            note("Direct messages are not read. Busy channels use more tokens.")
        } else {
            ReadPlaceholder(label: "Loading the channels…", error: error, retry: load).frame(minHeight: 88).task { await load() }
        }
    }
    private func note(_ text: String) -> some View {
        Text(text).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
    }
    private func load() async {
        error = nil
        do {
            let list = try await store.memory.channels(of: account)
            saved = Set(list.filter(\.chosen).map(\.id)); chosen = saved; channels = list
        } catch { self.error = ServerActionFailure.readMessage(error) }
    }
    private func toggle(_ id: String) {
        Haptics.play(.selection)
        chosen.formSymmetricDifference([id]); presses += 1; error = nil
        let next = chosen, press = presses
        Task {
            do { try await store.memory.change(.channels(account: account, next.sorted())); saved = next }
            catch { self.error = ServerActionFailure.unsaved(ServerActionFailure.message(error)); Haptics.play(.error) }
            // A later press has these channels too, so its own save decides.
            if press == presses { chosen = saved }
        }
    }
}

// MARK: Connections

/// The switch of self-improving staff on the page of one account.
struct LearnFromAccountSection: View {
    let account: ConnectionAccount
    @Environment(AppStore.self) private var store
    private var memory: StaffMemory { store.memory }
    var body: some View {
        if memory.isShown, let choices = memory.view?.choices, let source = memory.sources?.accounts.first(where: { $0.accountId == account.accountId }) {
            Section {
                let about = source.needsSignIn ? "It cannot, because the account is connected with a key."
                    : (choices.enabled ? "Self-improving staff only reads it." : "Reads nothing now, because self-improving staff is off.") + " All your agents can use what it learns."
                if let mac = source.mac {
                    ForEach(MemoryMacSource.allCases) { part in
                        MemorySwitchRow(title: "Learn from \(part.name)", description: mac.lacksAccess(part.right) ? "No access. Allow it in Mac permissions." : about,
                                        isOn: part.learns(source), identifier: "connection.learn.\(part.id)") { part.change(account.accountId, $0) }
                    }
                } else {
                    MemorySwitchRow(title: "Learn from this account",
                                    description: [about, MemoryWords.cost(of: account.service), "The permissions above do not change this."].compactMap { $0 }.joined(separator: " "),
                                    isOn: source.learns, identifier: "connection.learn") { .learn(account: account.accountId, $0) }
                }
                if source.channels != nil, source.learns, source.state == "active" { MemoryChannelsRow(account: source) }
            }.listRowBackground(RegularStaffTheme.raised)
        }
    }
}
