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
        .panelsNavigationTitle("Backends").panelsScreen()
        .resourceDemand(machinesResource)
    }
}

private struct BackendMachineList: View {
    let machine: MachineCatalog.Machine
    @Binding var selected: String
    @Environment(AppStore.self) private var store
    @State private var model: BackendsModel
    @State private var sheet: BackendSignInRequest?

    init(machine: MachineCatalog.Machine, selected: Binding<String>) {
        self.machine = machine; _selected = selected
        _model = State(initialValue: BackendsModel(machineID: machine.machineId))
    }

    private struct Row: Identifiable { let id: String; let label: String; let checksForUpdates: Bool }
    private var rows: [Row] {
        let drivers = store.drivers?.drivers ?? []
        let known = drivers.map { Row(id: $0.driverKind, label: $0.label, checksForUpdates: $0.checksForUpdates ?? false) }
        let own = (model.own ?? []).filter { card in !drivers.contains { $0.driverKind == card.backendKey } }
        return known + own.map { Row(id: $0.backendKey, label: store.backendLabel($0.backendKey), checksForUpdates: $0.updateAdvisory != nil) }
    }

    var body: some View {
        List {
            Section { machineChoice }.listRowBackground(Color.clear).listRowInsets(EdgeInsets())
            if let error = model.checkError, model.own != nil {
                MoreSelectableText("Could not refresh backend versions. \(error)", style: .footnote, color: PanelsTheme.error).listRowBackground(Color.clear)
            }
            if model.own == nil {
                ReadPlaceholder(label: "Reading backends…", error: model.checkError) { await model.refresh() }
            } else {
                Section { ForEach(rows, content: row) }.listRowBackground(PanelsTheme.raised)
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
        .panelsRefreshable { await model.refresh() }
        .onDisappear { model.close() }
        .sheet(item: $sheet) { request in
            BackendSignInSheet(request: request, requests: .live(store.client, backend: request.backend)) { await model.reload($0) }
        }
    }

    private var machineChoice: some View {
        Menu {
            Picker("Machine", selection: $selected) {
                ForEach(store.machines, id: \.machineId) { Label($0.name, systemImage: TicketMachine.symbol(icon: $0.icon)).tag($0.machineId) }
            }
        } label: {
            HStack(spacing: PanelsTheme.Space.sm) {
                Image(systemName: TicketMachine.symbol(icon: machine.icon)).foregroundStyle(MachineLook.color(machine.color))
                Text(machine.name).foregroundStyle(PanelsTheme.text)
                Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(PanelsTheme.faint)
            }
            .padding(.horizontal, PanelsTheme.Space.md).frame(minHeight: 44)
            .background(PanelsTheme.raised, in: RoundedRectangle(cornerRadius: 10))
        }
        .disabled(store.machines.count < 2)
        .accessibilityLabel("Machine, \(machine.name)").accessibilityIdentifier("backends.machine")
    }

    private func machines(_ key: String, _ action: BackendSignInAction) -> [BackendMachine] {
        store.machines.compactMap { machine in
            guard let card = model.cards[machine.machineId]?.first(where: { $0.backendKey == key }),
                  card.canBeSignedIn || (action == .signOut && card.installed) || (action == .signIn && card.canBeInstalled) else { return nil }
            return BackendMachine(machineID: machine.machineId, name: machine.name, available: machine.available != false, card: card)
        }
    }

    private func own(_ key: String) -> BackendCard? { model.own?.first { $0.backendKey == key } }

    private func row(_ backend: Row) -> some View {
        let key = backend.id
        let card = own(key)
        let updating = model.updating.contains(key), missing = card?.installed == false && !updating
        let lastInstall = missing ? card?.installFailure.map { "The last install failed. " + $0 } : nil
        let result = lastInstall == nil ? model.results[key] : nil
        let actions = BackendRowActions(machines(key, .signIn), signsOut: store.drivers?.driver(key)?.signsOut == true, chosen: machine.machineId)
        let status = BackendWords.status(card, checksForUpdates: backend.checksForUpdates, refreshing: model.refreshing, checkFailed: model.checkError != nil)
        let logins = BackendWords.logins(store.machines.map { machine in
            (machine.name, machine.available != false, model.cards[machine.machineId]?.first { $0.backendKey == key })
        })
        // A home that offers no sign-in for this agent says what to do instead.
        let setUp = card?.login == .out && card?.canSignIn != true ? card?.readiness?.login.reason : nil
        return SettingsActionRow {
            ConversationBackendMark(backend: key).accessibilityHidden(true)
        } words: {
            VStack(alignment: .leading, spacing: 2) {
                Text(backend.label).foregroundStyle(PanelsTheme.text)
                note(status)
                if let lastInstall { note(lastInstall) }
                if missing, let first = card?.installNote { note(first) }
                if let logins { note(logins) }
                if let setUp { note(setUp) }
                if card?.refreshFailure != nil, !model.refreshing { note(BackendWords.readFailure(backend.label, machine: machine.name, readAt: card?.readAt)) }
            }.systemCopyText([backend.label, status, lastInstall, missing ? card?.installNote : nil, logins, setUp].compactMap { $0 }.joined(separator: "\n"))
        } menu: {
            if !actions.menu.isEmpty { menu(backend, actions) }
        } below: {
            Group {
                outcome(backend, result, updating: updating)
                buttons(backend, card, result, updating: updating, actions)
            }.padding(.top, PanelsTheme.Space.sm)
        }
    }

    private func note(_ text: String, color: Color = PanelsTheme.muted) -> some View {
        Text(text).font(PanelsTheme.TypeScale.small).foregroundStyle(color)
    }

    @ViewBuilder private func outcome(_ backend: Row, _ result: BackendUpdate?, updating: Bool) -> some View {
        if let result {
            if result.outcome == "queued" {
                if result.workers ?? 0 > 0 { note("\(result.detail). New starts wait. Cancel to let them start without the update.") }
            } else if !updating {
                if result.outcome == "failed" {
                    MoreSelectableText("\(backend.label) \(own(backend.id)?.installed == false ? "install" : "update") failed on \(machine.name). \(result.detail)", style: .footnote, color: PanelsTheme.error)
                    if let output = result.outputTail, !output.isEmpty {
                        DisclosureGroup("Update output") {
                            Text(output).font(.footnote.monospaced()).textSelection(.enabled).frame(maxWidth: .infinity, alignment: .leading)
                        }.font(PanelsTheme.TypeScale.small).foregroundStyle(PanelsTheme.muted)
                    }
                } else { note(result.detail) }
            }
        }
        if let error = model.queueErrors[backend.id] { note(error, color: PanelsTheme.error) }
    }

    @ViewBuilder private func buttons(_ backend: Row, _ card: BackendCard?, _ result: BackendUpdate?, updating: Bool, _ actions: BackendRowActions) -> some View {
        let waits = result?.outcome == "queued" && result?.workers ?? 0 > 0
        // An update that is already current can still repair a broken installation.
        let canUpdate = card?.installed == true && card?.updateAdvisory?.updateCommand != nil
        let signIn = !actions.needSignIn.isEmpty && !(actions.nowhere && updating)
        if waits || canUpdate || updating || signIn {
            HStack(spacing: PanelsTheme.Space.sm) {
                if waits {
                    Button("Cancel update") { model.cancelUpdate(backend.id) }.disabled(machine.available == false)
                        .accessibilityLabel("Cancel \(backend.label) update on \(machine.name)")
                } else if canUpdate || updating {
                    Button(!updating ? "Update" : card?.installed == false ? "Installing…" : "Updating…") { model.update(backend.id) }
                        .disabled(machine.available == false || updating || model.refreshing)
                        .accessibilityLabel("\(!updating ? "Update" : card?.installed == false ? "Installing" : "Updating") \(backend.label) on \(machine.name)")
                        .accessibilityIdentifier("backends.update.\(backend.id)")
                }
                if signIn, actions.nowhere {
                    let again = card?.installFailure != nil
                    Button(again ? "Try again" : "Sign in") { open(backend, .signIn, ticked: actions.needSignIn) }
                        .accessibilityLabel((again ? "Try again. " : "") + "Sign in to \(backend.label)").accessibilityIdentifier("backends.sign-in.\(backend.id)")
                } else if signIn {
                    Button { open(backend, .signIn, ticked: actions.needSignIn) } label: { Text("Sign in").foregroundStyle(PanelsTheme.surface) }
                        .buttonStyle(.borderedProminent).tint(PanelsTheme.strong)
                        .accessibilityLabel("Sign in to \(backend.label)").accessibilityIdentifier("backends.sign-in.\(backend.id)")
                }
            }.buttonStyle(.bordered).foregroundStyle(PanelsTheme.text)
        }
    }

    private func menu(_ backend: Row, _ actions: BackendRowActions) -> some View {
        Menu {
            ForEach(actions.menu, id: \.self) { item in
                switch item {
                case .signInElsewhere: Button("Sign in on another machine") { open(backend, .signIn, ticked: actions.missing) }
                case .switchAccount: Button("Sign in with another account") { open(backend, .switchAccount) }
                case .signOut: Button("Sign out") { open(backend, .signOut) }
                case .signInAgain: Button("Sign in again") { open(backend, .signIn, ticked: actions.notSignedOut) }
                }
            }
        } label: { SettingsMoreMark() }
            .accessibilityLabel("\(backend.label) sign-in").accessibilityIdentifier("backends.menu.\(backend.id)")
    }

    private func open(_ backend: Row, _ action: BackendSignInAction, ticked: Set<String>? = nil) {
        model.dropFailure(backend.id)
        sheet = .init(backend: backend.id, label: backend.label, action: action, machines: machines(backend.id, action), ticked: ticked)
    }
}
