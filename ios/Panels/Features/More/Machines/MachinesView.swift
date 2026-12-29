import SwiftUI

struct MachinesView: View {
    @Environment(AppStore.self) private var store
    @State private var editing: String?
    @State private var movingServer: MachineCatalog.Machine?
    @State private var movingEverything: MachineCatalog.Machine?
    @State private var movingBoss: MachineCatalog.Machine?
    private var machinesResource: ResourceHandle<MachineCatalog> { store.resources.handle(ChiefResources.machines) }
    private var serverMoveResource: ResourceHandle<ServerMoveAnswer> { store.resources.handle(MachineResources.serverMove) }
    private var workMovesResource: ResourceHandle<WorkMoveTarget> { store.resources.handle(MachineResources.workMoves) }
    private var health: [ResourceHandle<ExecutorHealth>] {
        store.machines.map { store.resources.handle(ChiefResources.executorHealth($0.machineId)) }
    }
    /// A change of the home pauses its change signal, and an update of a machine sends none. So the page asks.
    private var follows: Bool {
        serverMoveResource.value?.move?.active == true
            || health.contains { ["waiting", "downloading", "ready_to_restart"].contains($0.value?.update?.phase) }
    }

    var body: some View {
        List {
            if machinesResource.value != nil {
                Section {
                    ForEach(store.machines, id: \.machineId, content: row)
                }.listRowBackground(RegularStaffTheme.raised)
            } else { ReadPlaceholder(label: "Reading machines…", error: machinesResource.error) { await machinesResource.refreshNow() } }
        }
        .regularStaffNavigationTitle("Machines").regularStaffScreen()
        .resourceDemand(machinesResource).resourceDemand(serverMoveResource).resourceDemand(workMovesResource).resourceDemand(health)
        .modifier(WorkMoveEverythingWatch())
        .regularStaffRefreshable { await load() }
        .task(id: follows) {
            while follows, (try? await Task.sleep(for: .seconds(3))) != nil { await followOnce() }
        }
        .sheet(item: $movingServer) { machine in
            ServerMoveSheet(machine: machine) { Task { await serverMoveResource.refreshNow() } }
        }
        .sheet(item: $movingEverything) { WorkMoveEverythingSheet(machine: $0) }
        .sheet(item: $movingBoss) { machine in
            WorkMoveSheet(owner: WorkMoveOwner(Principal(kind: "chief", id: "chief")), currentMachineID: store.chief?.machineId, targetMachineID: machine.machineId)
        }
    }

    private func row(_ machine: MachineCatalog.Machine) -> some View {
        let state = store.resources.handle(ChiefResources.executorHealth(machine.machineId)).value
        let move = serverMoveResource.value?.move
        let notices = machine.isHome == true ? [] : MachineNotice.all(state, name: machine.name)
        return SettingsActionRow {
            SettingsRowIcon(symbol: TicketMachine.symbol(icon: machine.icon), color: MachineLook.color(machine.color))
        } words: {
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.sm) {
                    Text(machine.name).foregroundStyle(RegularStaffTheme.text)
                    if machine.isHome == true { Text("Home").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint) }
                }
                (Text(machine.isAway ? "Away" : "Available").foregroundStyle(machine.isAway ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.muted)
                    + Text(", " + machine.workLine).foregroundStyle(RegularStaffTheme.muted))
                    .font(RegularStaffTheme.TypeScale.small)
                if let line = machine.worksAloneLine {
                    Text(line).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted)
                }
                ForEach(notices, id: \.text) { notice in
                    Text(notice.text).font(RegularStaffTheme.TypeScale.small)
                        .foregroundStyle(notice.needsAttention ? RegularStaffTheme.PageKit.attention : RegularStaffTheme.muted)
                }
            }.systemCopyText(([machine.name, (machine.isAway ? "Away, " : "Available, ") + machine.workLine] + [machine.worksAloneLine].compactMap(\.self) + notices.map(\.text)).joined(separator: "\n"))
        } menu: {
            if editing != machine.machineId { menu(machine, move: move) }
        } below: {
            Group {
                if editing == machine.machineId {
                    MachineEditor(machine: machine) { editing = nil }
                } else {
                    if let move, move.targetMachineId == machine.machineId {
                        HStack(spacing: RegularStaffTheme.Space.sm) {
                            if move.active { RingSpinner(size: .compact) }
                            MoreSelectableText(move.text, style: .footnote, color: move.phase == "failed" ? RegularStaffTheme.error : RegularStaffTheme.muted)
                        }.accessibilityIdentifier("machines.server-move")
                    }
                    WorkMoveEverythingLine(machineID: machine.machineId) { movingEverything = machine }
                    ForEach(state?.cleanupUncertainties ?? [], id: \.ticketId) { MachineCleanupNotice(machine: machine, cleanup: $0) }
                    if let notice = state?.legacyCleanupNotice { MoreSelectableText(notice, style: .footnote, color: RegularStaffTheme.PageKit.attention) }
                }
            }.padding(.top, RegularStaffTheme.Space.sm)
        }
        .accessibilityElement(children: .contain).accessibilityIdentifier("machines.row.\(machine.machineId)")
    }

    private func menu(_ machine: MachineCatalog.Machine, move: ServerMove?) -> some View {
        Menu {
            ForEach(MachineAction.offered(machine, serverMove: move, moveEverythingID: workMovesResource.value?.moveEverythingMachineId), id: \.self) { action in
                Button(action.title) {
                    switch action {
                    case .edit: editing = machine.machineId
                    case .moveServer: movingServer = machine
                    case .moveEverything: movingEverything = machine
                    case .moveBoss: movingBoss = machine
                    }
                }
            }
        } label: { SettingsMoreMark() }
            .accessibilityLabel("Actions for \(machine.name)").accessibilityIdentifier("machines.menu.\(machine.machineId)")
    }

    @MainActor private func followOnce() async {
        await serverMoveResource.refresh()
        for handle in health { await handle.refresh() }
    }
    @MainActor private func load() async {
        async let machines: Void = machinesResource.refreshNow()
        async let moves: Void = workMovesResource.refreshNow()
        async let serverMove: Void = serverMoveResource.refreshNow()
        _ = await (machines, moves, serverMove)
        for handle in health { await handle.refreshNow() }
    }
}

extension MachineCatalog.Machine: Identifiable { var id: String { machineId } }

private struct MachineEditor: View {
    let machine: MachineCatalog.Machine
    let done: () -> Void
    @Environment(AppStore.self) private var store
    @State private var name: String
    @State private var icon: String
    @State private var color: String
    @State private var action = SheetAction()
    @FocusState private var nameFocused: Bool

    init(machine: MachineCatalog.Machine, done: @escaping () -> Void) {
        self.machine = machine; self.done = done
        _name = State(initialValue: machine.name)
        _icon = State(initialValue: machine.icon ?? "server")
        _color = State(initialValue: machine.color ?? "jade")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
            field("Name") {
                TextField("Name", text: $name).focused($nameFocused).submitLabel(.done)
                    .padding(RegularStaffTheme.Space.sm).frame(minHeight: 44)
                    .background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: 10))
                    .accessibilityIdentifier("machines.edit.name")
            }
            field("Icon") {
                Menu {
                    Picker("Icon", selection: $icon) {
                        ForEach(MachineLook.icons, id: \.self) { Label(MachineLook.label(icon: $0), systemImage: TicketMachine.symbol(icon: $0)).tag($0) }
                    }
                } label: {
                    HStack {
                        Label(MachineLook.label(icon: icon), systemImage: TicketMachine.symbol(icon: icon))
                        Spacer()
                        Image(systemName: "chevron.up.chevron.down").font(.footnote).foregroundStyle(RegularStaffTheme.faint)
                    }
                    .padding(RegularStaffTheme.Space.sm).frame(minHeight: 44)
                    .background(RegularStaffTheme.recessed, in: RoundedRectangle(cornerRadius: 10)).contentShape(Rectangle())
                }.foregroundStyle(RegularStaffTheme.text).accessibilityLabel("Icon, \(MachineLook.label(icon: icon))")
            }
            field("Color") {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 44), spacing: 0)], alignment: .leading, spacing: 0) {
                    ForEach(MachineLook.colors, id: \.name) { choice in
                        Button { color = choice.name } label: {
                            Circle().fill(Color(hex: choice.hex)).frame(width: 22, height: 22).padding(4)
                                .overlay { if color == choice.name { Circle().strokeBorder(RegularStaffTheme.text, lineWidth: 1.5) } }
                                .frame(width: 44, height: 44).contentShape(Rectangle())
                        }
                        .accessibilityLabel(choice.name.capitalized).accessibilityAddTraits(color == choice.name ? .isSelected : [])
                    }
                }
            }
            if let error = action.error { MoreSelectableText(error, style: .footnote, color: RegularStaffTheme.error) }
            HStack(spacing: RegularStaffTheme.Space.md) {
                Button(action.busy ? "Saving…" : "Save", action: save).buttonStyle(.borderedProminent).tint(RegularStaffTheme.strong)
                    .foregroundStyle(RegularStaffTheme.surface).disabled(trimmed.isEmpty).accessibilityIdentifier("machines.edit.save")
                Button("Cancel", action: done).foregroundStyle(RegularStaffTheme.muted)
            }
        }
        .buttonStyle(.borderless).disabled(action.busy)
        .onAppear { nameFocused = true }
    }

    private var trimmed: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

    private func field(_ title: String, @ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: RegularStaffTheme.Space.xs) {
            Text(title).font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.muted).accessibilityHidden(true)
            content()
        }
    }

    private func save() {
        let machines = store.resources.handle(ChiefResources.machines)
        action.start({
            try await store.client.editMachine(machine.machineId, name: trimmed, icon: icon, color: color)
            await machines.refreshNow()
        }, onSuccess: done)
    }
}

private struct MachineCleanupNotice: View {
    let machine: MachineCatalog.Machine
    let cleanup: ExecutorHealth.Cleanup
    @Environment(AppStore.self) private var store
    @State private var ticket: TicketDetail?

    var body: some View {
        let movedTo = ticket?.machineId.flatMap { id in id == machine.machineId ? nil : store.machines.first { $0.machineId == id }?.name }
        NavigationLink(value: AppRoute.ticket(cleanup.ticketId)) {
            VStack(alignment: .leading, spacing: 2) {
                Text(movedTo == nil ? "Cleanup not proven" : "An old process may still run on \(machine.name)").foregroundStyle(RegularStaffTheme.PageKit.attention)
                Text(InlineMarkdown.label(ticket?.title ?? "Affected task") + (movedTo.map { " now runs on \($0). \(machine.name) reports: " } ?? ": ") + cleanup.reason)
                    .foregroundStyle(RegularStaffTheme.muted)
            }.font(RegularStaffTheme.TypeScale.small)
        }
        .task(id: cleanup.ticketId) { ticket = try? await store.client.ticket(cleanup.ticketId) }
    }
}

private struct ServerMoveSheet: View {
    let machine: MachineCatalog.Machine
    let started: () -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var action = SheetAction()
    @State private var address = ""
    @State private var port = "8767"

    private var portNumber: Int? { Int(port).flatMap { (1...65_535).contains($0) ? $0 : nil } }
    private var url: URL? { SettingsServerAddress.validated(address) }

    var body: some View {
        SheetForm(title: "Move the server", confirmTitle: "Move", canConfirm: url != nil && portNumber != nil, action: action, confirm: move) {
            Section {
                Text("Move the server to \(machine.name)?").font(.headline)
                Text("The server pauses while it copies its state to \(machine.name). Work on the machines continues. Afterward, this server answers with the new address.")
                    .foregroundStyle(RegularStaffTheme.muted)
            }
            Section(quiet: "New server address") {
                TextField("https://panels.example.com", text: $address)
                    .textContentType(.URL).keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                    .accessibilityLabel("New server address").accessibilityIdentifier("server-move.address")
            }
            Section(quiet: "Port on \(machine.name)") {
                TextField("8767", text: $port).keyboardType(.numberPad).accessibilityLabel("Port on \(machine.name)")
            }
        }
        .presentationDetents([.medium, .large])
    }

    private func move() {
        guard let portNumber else { return }
        let address = address.trimmingCharacters(in: .whitespacesAndNewlines)
        action.start({ try await store.client.moveServer(to: machine.machineId, address: address, port: portNumber) },
                     onSuccess: { started(); dismiss() })
    }
}

extension MachineLook {
    static func color(_ name: String?) -> Color { colors.first { $0.name == name }.map { Color(hex: $0.hex) } ?? RegularStaffTheme.faint }
}
