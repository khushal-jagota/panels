import SwiftUI

@MainActor private struct WorkMoveEverythingLookup {
    let store: AppStore
    let machineID: String
    var accepted: WorkMoveOperation? = nil
    var resource: ResourceHandle<WorkMoveOperations> { store.resources.handle(WorkMoveResources.operations) }

    var move: WorkMoveEverything? {
        let saved = resource.value?.operations ?? []
        let started = accepted.map { move in saved.contains { $0.operationId == move.operationId } ? [] : [move] } ?? []
        guard let move = WorkMoveEverything(saved + started, machineID: machineID),
              move.active || WorkMoveMemory.shared.watches(move.operation.operationId) else { return nil }
        return move
    }
}

struct WorkMoveEverythingWatch: ViewModifier {
    @Environment(AppStore.self) private var store
    func body(content: Content) -> some View {
        let resource = store.resources.handle(WorkMoveResources.operations)
        let running = resource.value?.operations.filter { $0.everything == true && $0.finishedAtMs == nil } ?? []
        content.resourceDemand(resource)
            .onChange(of: running.map(\.operationId), initial: true) {
                for move in running { WorkMoveMemory.shared.watch(move, currentMachineID: nil) }
            }
    }
}

struct WorkMoveEverythingLine: View {
    let machineID: String
    let open: () -> Void
    @Environment(AppStore.self) private var store

    var body: some View {
        if let move = WorkMoveEverythingLookup(store: store, machineID: machineID).move, move.active || move.attention > 0 {
            Button(action: open) {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    if move.active {
                        RingSpinner(size: .compact)
                        Text("Moving everything (\(move.count))").monospacedDigit()
                    } else {
                        Image(systemName: "xmark.circle.fill")
                        Text("Move needs attention")
                    }
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).font(RegularStaffTheme.TypeScale.small)
            .foregroundStyle(move.active ? RegularStaffTheme.muted : RegularStaffTheme.error)
            .accessibilityIdentifier("work-move-everything-line")
        }
    }
}

struct WorkMoveEverythingSheet: View {
    let machine: MachineCatalog.Machine
    @Environment(AppStore.self) private var store
    @State private var action = SheetAction()
    @State private var accepted: WorkMoveOperation?
    @State private var followed: String?

    private var lookup: WorkMoveEverythingLookup { .init(store: store, machineID: machine.machineId, accepted: accepted) }
    private var shown: WorkMoveEverything? {
        guard let move = lookup.move else { return nil }
        return move.active || move.attention > 0 || move.operation.operationId == followed ? move : nil
    }

    var body: some View {
        let move = shown
        SheetForm(title: move?.title(destination: machine.name) ?? "Move everything", confirmTitle: move == nil ? "Move" : nil,
                  canConfirm: lookup.resource.value != nil, cancelTitle: move == nil ? "Cancel" : "Close", action: action, confirm: start) {
            if let move { items(move) } else { idle }
        }
        .presentationDetents([.medium, .large])
        .onChange(of: move?.active == true ? move?.operation.operationId : nil, initial: true) { _, running in
            if let running { followed = running }
        }
        .onDisappear { if let move = lookup.move, !move.active { WorkMoveMemory.shared.forget(move.operation.operationId) } }
    }

    @ViewBuilder private var idle: some View {
        Section(quiet: "From") { Label("Other machines", systemImage: "server.rack") }
        Section {
            Label(machine.name, systemImage: TicketMachine.symbol(icon: machine.icon))
        } header: { RegularStaffSectionTitle("To") } footer: {
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
                Text("Unfinished tasks, active Managers and the Boss start new conversations from their records. Push work before the move.")
                if lookup.resource.value == nil, let error = lookup.resource.error {
                    Text(error).foregroundStyle(RegularStaffTheme.error)
                    Text("Progress is unavailable. Reopen this sheet to check it again.")
                }
            }.textSelection(.enabled)
        }
    }

    @ViewBuilder private func items(_ move: WorkMoveEverything) -> some View {
        Section {
            TimelineView(.animation(minimumInterval: 0.1, paused: !move.active)) { time in
                let now = time.date.timeIntervalSince1970 * 1000
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
                    ForEach(Array(move.operation.items.enumerated()), id: \.offset) { index, item in
                        self.item(item, of: move, active: index == move.activeIndex, now: now)
                    }
                }
            }.padding(.vertical, RegularStaffTheme.Space.xs)
        } header: { if move.active { Text(move.count) } } footer: {
            if !move.active, move.attention > 0 {
                Text("Nothing was lost. Fix each problem, then try that move again or choose “New conversation” on it.")
            }
        }
    }

    private func item(_ item: WorkMoveOperation.Item, of move: WorkMoveEverything, active: Bool, now: Double) -> some View {
        let progress = move.progress(item)
        let step = active ? progress?.steps(now: now).first { $0.state == .active } : nil
        return HStack(alignment: .firstTextBaseline, spacing: RegularStaffTheme.Space.md) {
            Group {
                if active { RingSpinner(size: .compact) }
                else if item.result?.error != nil { Image(systemName: "xmark").foregroundStyle(RegularStaffTheme.error) }
                else if item.result != nil { Image(systemName: "checkmark").foregroundStyle(RegularStaffTheme.success) }
                else { Image(systemName: "circle").foregroundStyle(RegularStaffTheme.faint) }
            }.frame(width: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(InlineMarkdown.label(item.title ?? "")).foregroundStyle(active || item.result != nil ? RegularStaffTheme.text : RegularStaffTheme.faint)
                Group {
                    if active { Text(step.map { WorkMoveProgress.label(step: $0.id, destination: machine.name) } ?? "Starting").foregroundStyle(RegularStaffTheme.muted) }
                    if let error = item.result?.error {
                        Text((item.result?.moved == true ? "Moved, but not started. " : "Not moved. ") + error).foregroundStyle(RegularStaffTheme.error).textSelection(.enabled)
                    }
                }.font(RegularStaffTheme.TypeScale.small)
            }
            Spacer(minLength: RegularStaffTheme.Space.sm)
            if let progress, active || item.result != nil {
                Text(WorkMoveProgress.duration(progress.totalMs(now: now))).monospacedDigit().foregroundStyle(RegularStaffTheme.muted)
            }
        }.accessibilityElement(children: .combine)
    }

    private func start() {
        let resource = lookup.resource
        action.start({
            let operation = try await store.client.moveEverything(to: machine.machineId)
            WorkMoveMemory.shared.watch(operation, currentMachineID: nil)
            followed = operation.operationId; accepted = operation
        }, onSuccess: { Task { await resource.refreshNow() } })
    }
}
