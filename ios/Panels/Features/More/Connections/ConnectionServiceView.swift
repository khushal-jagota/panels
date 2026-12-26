import SwiftUI

/// Saves the permissions of one account. The screen shows a press at once.
@MainActor @Observable final class ConnectionPermissionEditor {
    private(set) var permission: ConnectionPermission?
    private(set) var choices: [String: ConnectionToolChoice] = [:]
    private(set) var error: String?
    @ObservationIgnored private var saves = 0
    @ObservationIgnored private var saving = false
    @ObservationIgnored private var last: Task<Void, Never>?

    func save(permission: ConnectionPermission? = nil, choices: [String: ConnectionToolChoice] = [:], account: String,
              using client: APIClient, refresh: @escaping () async -> Void, read: @escaping () -> Void) {
        if let permission { self.permission = permission }
        self.choices.merge(choices) { _, new in new }
        error = nil; saves += 1; saving = true
        let save = saves, before = last
        last = Task {
            await before?.value
            var failure: String?
            do { try await client.setConnectionPermission(account, permission: permission, choices: choices.isEmpty ? nil : choices) }
            catch { failure = ServerActionFailure.unsaved(ServerActionFailure.message(error)) }
            if let failure { error = failure; Haptics.play(.error) }
            guard save == saves else { return }
            await refresh()
            guard save == saves else { return }
            saving = false
            if failure != nil { self.permission = nil; self.choices = [:] } else { read() }
        }
    }
    /// The press stays on the screen until the home gives the account again.
    func read(permission: Bool = false, choices: Bool = false) {
        guard !saving else { return }
        if permission { self.permission = nil }
        if choices { self.choices = [:] }
    }
}

/// One service. With two or more accounts it lists them, and each opens this screen for itself.
struct ConnectionServiceView: View {
    let service: String
    let accountID: String?
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var connecting: ConnectRequest?
    private var resource: ResourceHandle<ConnectionAccounts> { store.resources.handle(ConnectionResources.accounts) }
    private var listed: ConnectionService? { store.connectionCatalog.index?.byID[service] }

    var body: some View {
        let accounts = resource.value?.accounts.filter { $0.service == service } ?? []
        let account = accountID.map { id in accounts.first { $0.accountId == id } } ?? (accounts.count == 1 ? accounts[0] : nil)
        let name = accounts.first?.serviceName ?? listed?.name ?? ""
        List {
            if !accounts.isEmpty {
                Section { } header: {
                    ConnectionHead(service: service, name: name, detail: account.map { $0.name } ?? "\(accounts.count) accounts")
                }
            }
            LoginNotEndedNote()
            if let account {
                ConnectionAccountSections(account: account, isOnlyAccount: accounts.count == 1,
                                          signInAgain: { connecting = .again(account, in: listed) }, addAccount: addAccount) {
                    if accountID != nil || accounts.count == 1 { dismiss() }
                }.id(account.accountId)
            } else if accountID == nil, !accounts.isEmpty {
                Section {
                    ForEach(accounts) { account in
                        NavigationLink(value: AppRoute.settingsPage(.connectionAccount(service: service, account: account.accountId))) {
                            SettingsRow(account.label, detail: account.isStopped ? "Signed out" : ConnectionPermission(rawValue: account.permission)?.label) {
                                if account.isStopped { SignInAgainKey(name: account.label) { connecting = .again(account, in: listed) } }
                            }
                        }.accessibilityIdentifier("connection-account.\(account.accountId)")
                    }
                }.listRowBackground(PanelsTheme.raised)
                if listed != nil {
                    Section { Button("Add account", action: addAccount).frame(maxWidth: .infinity).foregroundStyle(PanelsTheme.text) }
                        .listRowBackground(PanelsTheme.raised)
                }
            }
        }
        .panelsNavigationTitle(accountID == nil ? name : account?.label ?? name).navigationBarTitleDisplayMode(.inline).panelsScreen()
        .screenLoadState(name.isEmpty ? "this service" : name, hasContent: resource.value != nil, error: resource.error) { await resource.refreshNow() }
        .overlay {
            if resource.value != nil, accounts.isEmpty || (accountID != nil && account == nil) {
                ContentUnavailableView { MoreUnavailableText(text: "This is not connected.") }
            }
        }
        .resourceDemand(resource)
        .task(id: store.baseURL) { await store.connectionCatalog.load(using: store.client) }
        .sheet(item: $connecting) { ConnectSheet($0, store: store) }
    }

    private func addAccount() { if let listed { connecting = .new(listed) } }
}

struct ConnectionHead: View {
    let service: String
    /// The name behind the letter of a service without an icon, when `name` says more.
    var iconName: String?
    let name: String
    let detail: String?
    var compact = false
    var body: some View {
        VStack(spacing: PanelsTheme.Space.xs) {
            ConnectionIcon(service: service, name: iconName ?? name, size: compact ? 48 : 52).padding(.bottom, PanelsTheme.Space.sm)
            Text(name).panelsScaledFont(size: compact ? 22 : 28, relativeTo: .title, weight: .semibold).foregroundStyle(PanelsTheme.strong)
            if let detail { Text(detail).font(.subheadline).foregroundStyle(PanelsTheme.faint).textSelection(.enabled) }
        }
        .multilineTextAlignment(.center).frame(maxWidth: .infinity).textCase(nil)
        .accessibilityElement(children: .combine).accessibilityAddTraits(.isHeader)
    }
}

private struct ConnectionAccountSections: View {
    let account: ConnectionAccount
    let isOnlyAccount: Bool
    let signInAgain: () -> Void
    let addAccount: () -> Void
    let onRemoved: () -> Void
    @Environment(AppStore.self) private var store
    @State private var editor = ConnectionPermissionEditor()
    @State private var removal = SheetAction()
    private var tools: ResourceHandle<ConnectionTools> { store.resources.handle(ConnectionResources.tools(account.accountId)) }
    private var accounts: ResourceHandle<ConnectionAccounts> { store.resources.handle(ConnectionResources.accounts) }
    private var permission: ConnectionPermission? { editor.permission ?? ConnectionPermission(rawValue: account.permission) }

    var body: some View {
        if account.isStopped {
            Section { SettingsRow("Signed out") { SignInAgainKey(name: account.label, action: signInAgain) } }.listRowBackground(PanelsTheme.raised)
        }
        Section {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                ConnectionPermissionPicker(permission: permission) { save(permission: $0) }
                if let error = editor.error { Text(error).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
            }
            .listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
        } header: { SettingsHeading("Permissions") }
        .resourceDemand(tools, active: permission == .custom)
        .onChange(of: accounts.isStale) { _, stale in if !stale { editor.read(permission: true) } }
        .onChange(of: tools.isStale) { _, stale in if !stale { editor.read(choices: true) } }
        if permission == .custom {
            if let value = tools.value {
                ForEach(shown(value).groups) { group in
                    Section {
                        toolRow(title: group.title, isGroup: true, choice: group.choice) { choice in
                            save(choices: Dictionary(uniqueKeysWithValues: group.tools.map { ($0.tool, choice) }))
                        }
                        ForEach(group.tools) { tool in
                            toolRow(title: tool.label, isGroup: false, choice: ConnectionToolChoice(rawValue: tool.choice)) { save(choices: [tool.tool: $0]) }
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
            } else {
                Section { ConnectionPlaceholderRows(count: 4, error: tools.error, words: "Could not load the tools.") { await tools.refreshNow() } }
                    .listRowBackground(PanelsTheme.raised)
            }
        }
        // Under "No permissions" nothing asks, so only a script of Regular Staff can still be turned off.
        let scripts = account.scripts.filter { $0.builtIn || permission != ConnectionPermission.none }
        if !scripts.isEmpty {
            Section {
                ForEach(scripts) { ApprovedScriptRow(script: $0, account: account.accountId) }
            } header: { SettingsHeading("Scripts") }.listRowBackground(PanelsTheme.raised)
        }
        Section {
            if isOnlyAccount, store.connectionCatalog.index?.byID[account.service] != nil {
                Button("Add account", action: addAccount).frame(maxWidth: .infinity).foregroundStyle(PanelsTheme.text)
                    .alignmentGuide(.listRowSeparatorLeading) { $0[.leading] }
            }
            ConnectionRemoveButton(title: "Disconnect", question: "Disconnect for every agent?", action: removal) {
                do { if try await !store.client.disconnect(account.accountId) { store.connectionCatalog.loginNotEnded = true } }
                catch let error as APIError where error.status == 404 {}
            } onRemoved: {
                onRemoved()
                let accounts = accounts
                Task { await accounts.refreshNow() }
            }
        }.listRowBackground(PanelsTheme.raised)
    }

    private func shown(_ value: ConnectionTools) -> ConnectionTools {
        guard !editor.choices.isEmpty else { return value }
        var next = value
        next.tools = value.tools.map { tool in
            var tool = tool
            if let choice = editor.choices[tool.tool] { tool.choice = choice.rawValue }
            return tool
        }
        return next
    }
    private func toolRow(title: String, isGroup: Bool, choice: ConnectionToolChoice?, set: @escaping (ConnectionToolChoice) -> Void) -> some View {
        ToolRowLayout {
            Text(title).font(isGroup ? PanelsTheme.TypeScale.sectionLabel : .subheadline)
                .foregroundStyle(isGroup ? PanelsTheme.faint : PanelsTheme.text)
        } control: { ToolChoiceControl(label: title, choice: choice, set: set) }
        .listRowInsets(EdgeInsets(top: 4, leading: 16, bottom: 4, trailing: 8))
    }
    private func save(permission: ConnectionPermission? = nil, choices: [String: ConnectionToolChoice] = [:]) {
        let accounts = accounts, tools = tools
        editor.save(permission: permission, choices: choices, account: account.accountId, using: store.client) {
            async let list: Void = accounts.refreshNow()
            async let own: Void = tools.refreshNow()
            _ = await (list, own)
        } read: {
            editor.read(permission: !accounts.isStale, choices: !tools.isStale)
        }
    }
}

private struct ApprovedScriptRow: View {
    let script: ConnectionAccount.Script
    let account: String
    @State private var action = SheetAction()
    @Environment(AppStore.self) private var store
    var body: some View {
        let title = script.builtIn ? "Turn off" : "Ask again"
        VStack(alignment: .leading, spacing: 4) {
            ToolRowLayout {
                VStack(alignment: .leading, spacing: 2) {
                    Text(script.name).font(.subheadline).foregroundStyle(PanelsTheme.text)
                    if script.covers == "reading" { Text("Only reads").font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted) }
                }
            } control: {
                Button(title) {
                    Haptics.play(.press)
                    let accounts = store.resources.handle(ConnectionResources.accounts)
                    action.start({
                        try await store.client.takeBackScript(script, of: account)
                        await accounts.refreshNow()
                    }, onSuccess: {})
                }
                .buttonStyle(ConnectionKeyStyle()).disabled(action.busy)
                .accessibilityLabel("\(title): \(script.name)")
            }
            if let error = action.error { Text(error).font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.error) }
        }
    }
}

private struct ToolRowLayout<Name: View, Control: View>: View {
    @ViewBuilder let name: Name
    @ViewBuilder let control: Control
    @Environment(\.dynamicTypeSize) private var typeSize
    var body: some View {
        let layout = typeSize.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4)) : AnyLayout(HStackLayout(spacing: 10))
        layout {
            name.frame(maxWidth: .infinity, alignment: .leading)
            control
        }.accessibilityElement(children: .contain)
    }
}
