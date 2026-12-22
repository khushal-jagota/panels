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

@MainActor @Observable private final class BackendsModel {
    let machineID: String
    private(set) var cards: [String: [BackendCard]] = [:]
    private(set) var refreshing = false
    private(set) var checkError: String?
    private(set) var updating: Set<String> = []
    private(set) var results: [String: BackendUpdate] = [:]
    private(set) var queueErrors: [String: String] = [:]
    @ObservationIgnored private var queues: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var client: APIClient?
    @ObservationIgnored private var readAgain = false

    init(machineID: String) { self.machineID = machineID }

    var own: [BackendCard]? { cards[machineID] }

    func open(_ client: APIClient, others: [String]) async {
        self.client = client
        async let own: Void = refresh()
        await withTaskGroup(of: Void.self) { group in
            for id in others where id != machineID && cards[id] == nil { group.addTask { await self.reload(id) } }
        }
        await own
    }

    /// The cards show first. The newest versions follow, because that read is slower.
    func refresh() async {
        guard let client else { return }
        // A login or an update that ends during a read makes that read old.
        guard !refreshing else { readAgain = true; return }
        refreshing = true
        defer { refreshing = false }
        repeat {
            readAgain = false
            do {
                cards[machineID] = try await client.backendCards(machineID: machineID, refresh: false)
                cards[machineID] = try await client.backendCards(machineID: machineID, refresh: true)
                checkError = nil
            } catch { if !Task.isCancelled { checkError = ServerReadFailure.note(error) } }
        } while readAgain && !Task.isCancelled
        for card in own ?? [] {
            if let pending = card.pendingUpdate, pending.outcome == "queued", !updating.contains(card.backendKey) { follow(card.backendKey, pending) }
        }
    }

    func reload(_ id: String) async {
        if id == machineID { return await refresh() }
        guard let client else { return }
        if let read = try? await client.backendCards(machineID: id, refresh: false) { cards[id] = read }
    }

    func update(_ key: String) {
        guard let client, updating.insert(key).inserted else { return }
        results[key] = nil
        Task {
            do {
                let result = try await client.updateBackend(key, machineID: machineID)
                if result.outcome == "queued" { follow(key, result) } else { await finish(key, result) }
            } catch {
                // The app can go to the background while the machine updates. Then nobody knows the end.
                let lost = ServerActionFailure.mayBeDone(error)
                await finish(key, .init(outcome: lost ? "unknown" : "failed", detail: lost ? "Not confirmed. The version above is the newest reading." : ServerActionFailure.message(error)))
            }
        }
    }

    func cancelUpdate(_ key: String) {
        queues[key]?.cancel()
        queues[key] = Task { await checkQueue(key, cancel: true) }
    }

    private func follow(_ key: String, _ result: BackendUpdate) {
        results[key] = result
        updating.insert(key)
        queues[key]?.cancel()
        queues[key] = Task { [weak self] in
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled { await self?.checkQueue(key, cancel: false) }
        }
    }

    private func checkQueue(_ key: String, cancel: Bool) async {
        guard let client, let current = results[key], current.outcome == "queued", let id = current.updateId else { return }
        do {
            let result = try await client.queuedBackendUpdate(key, machineID: machineID, updateID: id, cancel: cancel)
            guard results[key] == current else { return }
            queueErrors[key] = nil
            if result.outcome == "queued" { follow(key, result) } else { await finish(key, result) }
        } catch {
            guard results[key] == current, !Task.isCancelled else { return }
            if !cancel, let refusal = error as? APIError, refusal.status == 409 {
                return await finish(key, .init(outcome: "failed", detail: refusal.message))
            }
            queueErrors[key] = cancel ? "Could not confirm cancellation. Checking again…" : "Could not read the queue. Checking again…"
            follow(key, current)
        }
    }

    private func finish(_ key: String, _ result: BackendUpdate) async {
        queues[key] = nil
        queueErrors[key] = nil
        results[key] = result
        // A failed command can still change the installation.
        if result.outcome != "cancelled" { await refresh() }
        updating.remove(key)
        Haptics.play(result.outcome == "failed" ? .error : .success)
    }

    /// The page went away. When it comes back, the cards name each update that still waits.
    func close() {
        for (key, task) in queues { task.cancel(); updating.remove(key) }
        queues = [:]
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
        .task(id: store.connectionSession) { await model.open(store.client, others: store.machines.map(\.machineId)) }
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

    private func machines(_ key: String, signOut: Bool = false) -> [BackendMachine] {
        store.machines.compactMap { machine in
            guard let card = model.cards[machine.machineId]?.first(where: { $0.backendKey == key }), card.installed, signOut || card.canBeSignedIn else { return nil }
            return BackendMachine(machineID: machine.machineId, name: machine.name, available: machine.available != false, card: card)
        }
    }

    private func row(_ backend: Row) -> some View {
        let key = backend.id
        let card = model.own?.first { $0.backendKey == key }
        let updating = model.updating.contains(key), result = model.results[key]
        let actions = BackendRowActions(machines(key), signsOut: store.drivers?.driver(key)?.signsOut == true)
        let status = BackendWords.status(card, checksForUpdates: backend.checksForUpdates, refreshing: model.refreshing, checkFailed: model.checkError != nil)
        let logins = BackendWords.logins(store.machines.map { machine in
            (machine.name, machine.available != false, model.cards[machine.machineId]?.first { $0.backendKey == key })
        }, installedSomewhere: card?.installed != false || !actions.notSignedOut.isEmpty)
        return SettingsActionRow {
            ConversationBackendMark(backend: key).accessibilityHidden(true)
        } words: {
            VStack(alignment: .leading, spacing: 2) {
                Text(backend.label).foregroundStyle(PanelsTheme.text)
                note(status)
                if let logins { note(logins) }
                if card?.refreshFailure != nil, !model.refreshing { note(BackendWords.readFailure(backend.label, machine: machine.name, readAt: card?.readAt)) }
            }.systemCopyText([backend.label, status, logins].compactMap { $0 }.joined(separator: "\n"))
        } menu: {
            if !actions.menu.isEmpty { menu(backend, actions) }
        } below: {
            Group {
                outcome(backend, result, updating: updating)
                buttons(backend, card, result, updating: updating, needSignIn: actions.needSignIn)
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
                    MoreSelectableText("\(backend.label) update failed on \(machine.name). \(result.detail)", style: .footnote, color: PanelsTheme.error)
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

    @ViewBuilder private func buttons(_ backend: Row, _ card: BackendCard?, _ result: BackendUpdate?, updating: Bool, needSignIn: Set<String>) -> some View {
        let waits = result?.outcome == "queued" && result?.workers ?? 0 > 0
        // An update that is already current can still repair a broken installation.
        let canUpdate = card?.installed == true && card?.updateAdvisory?.updateCommand != nil
        if waits || canUpdate || updating || !needSignIn.isEmpty {
            HStack(spacing: PanelsTheme.Space.sm) {
                if waits {
                    Button("Cancel update") { model.cancelUpdate(backend.id) }.disabled(machine.available == false)
                        .accessibilityLabel("Cancel \(backend.label) update on \(machine.name)")
                } else if canUpdate || updating {
                    Button(updating ? "Updating…" : "Update") { model.update(backend.id) }
                        .disabled(machine.available == false || updating || model.refreshing)
                        .accessibilityLabel("\(updating ? "Updating" : "Update") \(backend.label) on \(machine.name)")
                        .accessibilityIdentifier("backends.update.\(backend.id)")
                }
                if !needSignIn.isEmpty {
                    Button { open(backend, .signIn, ticked: needSignIn) } label: { Text("Sign in").foregroundStyle(PanelsTheme.surface) }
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
                case .switchAccount: Button("Sign in with another account") { open(backend, .switchAccount) }
                case .signOut: Button("Sign out") { open(backend, .signOut) }
                case .signInAgain: Button("Sign in again") { open(backend, .signIn, ticked: actions.notSignedOut) }
                }
            }
        } label: { SettingsMoreMark() }
            .accessibilityLabel("\(backend.label) sign-in").accessibilityIdentifier("backends.menu.\(backend.id)")
    }

    private func open(_ backend: Row, _ action: BackendSignInAction, ticked: Set<String>? = nil) {
        sheet = .init(backend: backend.id, label: backend.label, action: action, machines: machines(backend.id, signOut: action == .signOut), ticked: ticked)
    }
}
