import SwiftUI

struct BackendsView: View {
    @Environment(AppStore.self) private var store
    @State private var selected: String?
    private var machinesResource: ResourceHandle<MachineCatalog> { store.resources.handle(ChiefResources.machines) }
    private var machine: MachineCatalog.Machine? {
        store.machines.first { selected == nil ? $0.isHome == true : $0.machineId == selected } ?? store.machines.first
    }

    var body: some View {
        Group {
            if let machine {
                BackendMachineList(machine: machine, selected: Binding(get: { machine.machineId }, set: { selected = $0 }))
                    .id(store.baseURL.absoluteString + machine.machineId)
            } else {
                List { ReadPlaceholder(label: "Reading machines…", error: machinesResource.error) { await machinesResource.refreshNow() } }
            }
        }
        .regularStaffNavigationTitle("Backends").regularStaffScreen()
        .resourceDemand(machinesResource)
    }
}

private struct BackendMachineList: View {
    let machine: MachineCatalog.Machine
    @Binding var selected: String
    @Environment(AppStore.self) private var store
    @State private var model: BackendsModel
    @State private var sheet: Sheet?
    @State private var warning: BackendRow?
    @State private var renaming: BackendRow?
    @State private var failure: String?

    private enum Sheet: Identifiable {
        case signIn(BackendSignInRequest), add(BackendRow), remove(AgentAccounts.Account)
        var id: String {
            switch self {
            case .signIn(let request): request.id.uuidString
            case .add(let row): "add " + row.id
            case .remove(let account): "remove " + account.accountId
            }
        }
    }

    init(machine: MachineCatalog.Machine, selected: Binding<String>) {
        self.machine = machine; _selected = selected
        _model = State(initialValue: BackendsModel(machineID: machine.machineId))
    }

    private var rows: [BackendRow] {
        let drivers = store.drivers?.drivers ?? []
        let known = drivers.map { BackendRow(backend: $0.driverKind, label: $0.label, checksForUpdates: $0.checksForUpdates ?? false) }
        let own = (model.own ?? []).filter { card in !drivers.contains { $0.driverKind == card.backendKey } }
        return (known + own.map { BackendRow(backend: $0.backendKey, label: store.backendLabel($0.backendKey), checksForUpdates: $0.updateAdvisory != nil) })
            .flatMap { program -> [BackendRow] in
                let accounts = store.agentAccounts?.of(program.backend) ?? []
                guard !accounts.isEmpty else { return [program] }
                return accounts.map { account -> BackendRow in
                    var row = program
                    row.account = account; row.several = accounts.count > 1
                    return row
                }
            }
    }
    private var notices: [AgentAccounts.RemovalNotice] {
        store.agentAccounts?.notices(on: machine.name, machines: store.machines.map(\.name)) ?? []
    }

    var body: some View {
        List {
            Section { machineChoice }.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            if let error = model.checkError, model.own != nil {
                MoreSelectableText("Could not refresh backend versions. \(error)", style: .footnote, color: RegularStaffTheme.error).listRowBackground(Color.clear)
            }
            if !notices.isEmpty {
                Section { ForEach(notices) { RemovalNoticeRow(notice: $0) } }.listRowBackground(RegularStaffTheme.raised)
            }
            if model.own == nil {
                ReadPlaceholder(label: "Reading backends…", error: model.checkError) { await model.refresh() }
            } else {
                Section { ForEach(rows, content: row) }.listRowBackground(RegularStaffTheme.raised)
            }
        }
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                Button(model.refreshing ? "Checking…" : "Check for updates") { Task { await model.refresh() } }
                    .disabled(model.refreshing || !model.updating.isEmpty).accessibilityIdentifier("backends.check")
            }
        }
        .task(id: store.connectionSession) {
            model.ended = { if $0.outcome != "unknown" { Haptics.play($0.outcome == "failed" ? .error : .success) } }
            await model.open(.live(store.client), others: store.machines.map(\.machineId))
        }
        .regularStaffRefreshable { await model.refresh() }
        .onDisappear { model.close() }
        .sheet(item: $sheet) { sheet in
            switch sheet {
            case .signIn(let request):
                BackendSignInSheet(request: request, requests: .live(store.client, row: request.row)) { await model.reload($0) }
            case .add(let row):
                AddAccountSheet(row: row) { account in
                    var added = row
                    added.account = account; added.several = true
                    open(added, .signIn)
                }
            case .remove(let account):
                RemoveAccountSheet(account: account, left: { id in left(account.program, id) }) { Task { await model.refresh() } }
            }
        }
        .modifier(AccountAlerts(warning: $warning, renaming: $renaming, failure: $failure) { sheet = .add($0) })
    }

    private var machineChoice: some View {
        Menu {
            Picker("Machine", selection: $selected) {
                ForEach(store.machines, id: \.machineId) { Label($0.name, systemImage: TicketMachine.symbol(icon: $0.icon)).tag($0.machineId) }
            }
        } label: {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                Image(systemName: TicketMachine.symbol(icon: machine.icon)).foregroundStyle(MachineLook.color(machine.color))
                Text(machine.name).foregroundStyle(RegularStaffTheme.text)
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(RegularStaffTheme.faint)
            }
            .padding(.horizontal, RegularStaffTheme.Space.md).frame(minHeight: 44)
            .background(RegularStaffTheme.raised, in: RoundedRectangle(cornerRadius: 10))
        }
        .disabled(store.machines.count < 2)
        .accessibilityLabel("Machine, \(machine.name)").accessibilityIdentifier("backends.machine")
    }

    /// The card of a row on one machine.
    private func card(_ row: BackendRow, on machine: String) -> BackendCard? {
        let card = model.cards[machine]?.first { $0.backendKey == row.backend }
        guard let account = row.account, row.several else { return card }
        return card?.card(for: account)
    }

    private func left(_ program: String, _ account: String) -> String? {
        own(program)?.accounts?.first { $0.accountId == account }?.cachedUsage?.leftText()
    }

    private func machines(_ row: BackendRow, _ action: BackendSignInAction) -> [BackendMachine] {
        store.machines.compactMap { machine in
            guard let card = self.card(row, on: machine.machineId),
                  card.canBeSignedIn || (action == .signOut && card.installed) || (action == .signIn && card.canBeInstalled) else { return nil }
            return BackendMachine(machineID: machine.machineId, name: machine.name, available: machine.available != false, card: card)
        }
    }

    private func own(_ key: String) -> BackendCard? { model.own?.first { $0.backendKey == key } }

    private func row(_ backend: BackendRow) -> some View {
        let key = backend.backend
        let card = self.card(backend, on: machine.machineId)
        let updating = model.updating.contains(key), missing = card?.installed == false && card?.readiness?.models.loading != true && !updating
        let lastInstall = missing ? card?.installFailure.map { "The last install failed. " + $0 } : nil
        let result = lastInstall == nil ? model.results[key] : nil
        let actions = BackendRowActions(machines(backend, .signIn), signsOut: store.drivers?.driver(key)?.signsOut == true, chosen: machine.machineId)
        let status = BackendWords.status(card, checksForUpdates: backend.checksForUpdates, refreshing: model.refreshing, checkFailed: model.checkError != nil)
        let login: String?
        if backend.name != nil, case .in(let address)? = card?.login, let address, address.contains("@") {
            login = address
        } else {
            login = nil
        }
        let email = AgentAccounts.email(login, under: [backend.name ?? ""])
        let logins = BackendWords.logins(store.machines.map { machine in
            (machine.name, machine.available != false, self.card(backend, on: machine.machineId))
        }, several: backend.several, shownLogin: login)
        let left = backend.several ? backend.account.flatMap { self.left(key, $0.accountId) } : nil
        // The version and the update belong to the program, so only its first row has them.
        let first = backend.isFirst
        // A home that offers no sign-in for this agent says what to do instead.
        let setUp = card?.login == .out && card?.canSignIn != true ? card?.readiness?.login.reason : nil
        return SettingsActionRow {
            ConversationBackendMark(backend: key).accessibilityHidden(true)
        } words: {
            VStack(alignment: .leading, spacing: 2) {
                let title = Text(backend.label).foregroundStyle(RegularStaffTheme.text)
                    + Text(backend.name.map { " " + $0 + (backend.account?.isDefault == true ? ", default" : "") } ?? "").foregroundStyle(RegularStaffTheme.muted)
                if let email {
                    ViewThatFits(in: .horizontal) {
                        HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.sm) {
                            title.lineLimit(1).layoutPriority(1)
                            note(email).lineLimit(1).emailBesideName()
                        }
                        VStack(alignment: .leading, spacing: 2) { title; note(email).lineLimit(1) }
                    }.help(email)
                } else {
                    title
                }
                if first { note(status) }
                if let models = card?.readiness?.models, let reason = models.reason, card?.refreshFailure == nil, !first || models.loading != true { note(reason) }
                if first, let lastInstall { note(lastInstall) }
                if first, missing, let step = card?.installNote { note(step) }
                if let logins { note(logins) }
                if let setUp { note(setUp) }
                if let left { note(left) }
                if first, card?.refreshFailure != nil, !model.refreshing { note(BackendWords.readFailure(backend.label, machine: machine.name, readAt: card?.readAt)) }
            }.systemCopyText([backend.fullLabel, email, first ? status : nil, first ? lastInstall : nil, first && missing ? card?.installNote : nil, logins, setUp, left].compactMap { $0 }.joined(separator: "\n"))
        } menu: {
            if !actions.menu.isEmpty || hasAccountItems(backend) { menu(backend, actions) }
        } below: {
            Group {
                if first { outcome(backend, result, updating: updating) }
                buttons(backend, card, result, updating: updating, actions)
            }.padding(.top, RegularStaffTheme.Space.sm)
        }
    }

    private func note(_ text: String, color: Color = RegularStaffTheme.muted) -> some View {
        Text(text).font(RegularStaffTheme.TypeScale.small).foregroundStyle(color)
    }

    @ViewBuilder private func outcome(_ backend: BackendRow, _ result: BackendUpdate?, updating: Bool) -> some View {
        if let result {
            if result.outcome == "queued" {
                if result.workers ?? 0 > 0 { note("\(result.detail). New starts wait. Cancel to let them start without the update.") }
            } else if !updating {
                if result.outcome == "failed" {
                    MoreSelectableText("\(backend.label) \(own(backend.backend)?.installed == false ? "install" : "update") failed on \(machine.name). \(result.detail)", style: .footnote, color: RegularStaffTheme.error)
                    if let output = result.outputTail, !output.isEmpty {
                        DisclosureGroup("Update output") {
                            Text(output).font(.footnote.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        }.font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                    }
                } else { note(result.detail) }
            }
        }
        if let error = model.queueErrors[backend.backend] { note(error, color: RegularStaffTheme.error) }
    }

    @ViewBuilder private func buttons(_ backend: BackendRow, _ card: BackendCard?, _ result: BackendUpdate?, updating: Bool, _ actions: BackendRowActions) -> some View {
        let waits = backend.isFirst && result?.outcome == "queued" && result?.workers ?? 0 > 0
        // An update that is already current can still repair a broken installation.
        let canUpdate = backend.isFirst && card?.installed == true && card?.updateAdvisory?.updateCommand != nil
        let signIn = !actions.needSignIn.isEmpty && !(actions.nowhere && updating)
        let updates = backend.isFirst && updating
        if waits || canUpdate || updates || signIn {
            HStack(spacing: RegularStaffTheme.Space.sm) {
                if waits {
                    Button("Cancel update") { model.cancelUpdate(backend.backend) }.disabled(machine.available == false)
                        .accessibilityLabel("Cancel \(backend.label) update on \(machine.name)")
                } else if canUpdate || updates {
                    Button(!updating ? "Update" : card?.installed == false ? "Installing…" : "Updating…") { model.update(backend.backend) }
                        .disabled(machine.available == false || updating || model.refreshing)
                        .accessibilityLabel("\(!updating ? "Update" : card?.installed == false ? "Installing" : "Updating") \(backend.label) on \(machine.name)")
                        .accessibilityIdentifier("backends.update.\(backend.id)")
                }
                if signIn, actions.nowhere {
                    let again = card?.installFailure != nil
                    Button(again ? "Try again" : "Sign in") { open(backend, .signIn, ticked: actions.needSignIn) }
                        .accessibilityLabel((again ? "Try again. " : "") + "Sign in to \(backend.fullLabel)").accessibilityIdentifier("backends.sign-in.\(backend.id)")
                } else if signIn {
                    Button { open(backend, .signIn, ticked: actions.needSignIn) } label: { Text("Sign in").foregroundStyle(RegularStaffTheme.surface) }
                        .buttonStyle(.borderedProminent).tint(RegularStaffTheme.strong)
                        .accessibilityLabel("Sign in to \(backend.fullLabel)").accessibilityIdentifier("backends.sign-in.\(backend.id)")
                }
            }.buttonStyle(.bordered).foregroundStyle(RegularStaffTheme.text)
        }
    }

    private func offersAddAccount(_ row: BackendRow) -> Bool {
        row.isFirst && row.account != nil && store.drivers?.driver(row.backend)?.showsAddAccount() == true
    }
    private func hasAccountItems(_ row: BackendRow) -> Bool { row.several || offersAddAccount(row) }

    private func menu(_ backend: BackendRow, _ actions: BackendRowActions) -> some View {
        Menu {
            if backend.several, let account = backend.account {
                Section {
                    Button("Rename") { renaming = backend }
                    if !account.isDefault { Button("Make default") { makeDefault(account) } }
                }
            }
            Section {
                ForEach(actions.menu, id: \.self) { item in
                    switch item {
                    case .signInElsewhere: Button("Sign in on another machine") { open(backend, .signIn, ticked: actions.missing) }
                    case .switchAccount: Button("Sign in with another account") { open(backend, .switchAccount) }
                    case .signOut: Button("Sign out") { open(backend, .signOut) }
                    case .signInAgain: Button("Sign in again") { open(backend, .signIn, ticked: actions.notSignedOut) }
                    }
                }
            }
            if offersAddAccount(backend) {
                Section { Button("Add account") { warning = backend } }
            }
            if backend.several, !backend.isFirst, let account = backend.account {
                Section { Button("Remove account", role: .destructive) { sheet = .remove(account) } }
            }
        } label: { SettingsMoreMark() }
            .accessibilityLabel("\(backend.fullLabel) sign-in").accessibilityIdentifier("backends.menu.\(backend.id)")
    }

    private func makeDefault(_ account: AgentAccounts.Account) {
        let client = store.client
        Task {
            do { try await client.makeDefaultAccount(account.accountId); await store.refreshAgentAccounts(); Haptics.play(.success) }
            catch { failure = ServerActionFailure.message(error); Haptics.play(.error) }
        }
    }

    private func open(_ backend: BackendRow, _ action: BackendSignInAction, ticked: Set<String>? = nil) {
        model.dropFailure(backend.backend)
        let driver = store.drivers?.driver(backend.backend)
        sheet = .signIn(.init(row: backend, action: action, machines: machines(backend, action), ticked: ticked,
                              offersAddAccount: driver?.showsAddAccount() == true, providerCanListLogin: driver?.providerCanListLogin == true,
                              signOutWarning: driver?.signOutWarning))
    }
}
