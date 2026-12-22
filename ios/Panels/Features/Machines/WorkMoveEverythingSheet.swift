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
                HStack(spacing: PanelsTheme.Space.sm) {
                    if move.active {
                        RingSpinner(size: .compact)
                        Text("Moving everything · \(move.count)").monospacedDigit()
                    } else {
                        Image(systemName: "xmark.circle.fill")
                        Text("Move needs attention")
                    }
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.borderless).font(PanelsTheme.TypeScale.small)
            .foregroundStyle(move.active ? PanelsTheme.muted : PanelsTheme.error)
            .accessibilityIdentifier("work-move-everything-line")
        }
    }
}

/// Moves all work to one machine, and shows a move that runs. The server runs the move, so the
/// sheet can close at any time.
struct WorkMoveEverythingSheet: View {
    let machine: MachineCatalog.Machine
    @Environment(AppStore.self) private var store
    @State private var action = SheetAction()
    @State private var accepted: WorkMoveOperation?
    /// The move that ran while this sheet was open. Its end shows here.
    @State private var followed: String?

    private var lookup: WorkMoveEverythingLookup { .init(store: store, machineID: machine.machineId, accepted: accepted) }
    /// A move that ended well before this sheet saw it needs no answer.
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
        } header: { PanelsSectionTitle("To") } footer: {
            VStack(alignment: .leading, spacing: PanelsTheme.Space.sm) {
                Text("Unfinished Tickets, active Managers and the Boss start new conversations from their records. Push work before the move.")
                if lookup.resource.value == nil, let error = lookup.resource.error {
                    Text(error).foregroundStyle(PanelsTheme.error)
                    Text("Progress is unavailable. Reopen this sheet to check it again.")
                }
            }.textSelection(.enabled)
        }
    }

    @ViewBuilder private func items(_ move: WorkMoveEverything) -> some View {
        Section {
            TimelineView(.animation(minimumInterval: 0.1, paused: !move.active)) { time in
                let now = time.date.timeIntervalSince1970 * 1000
                VStack(alignment: .leading, spacing: PanelsTheme.Space.md) {
                    ForEach(Array(move.operation.items.enumerated()), id: \.offset) { index, item in
                        self.item(item, of: move, active: index == move.activeIndex, now: now)
                    }
                }
            }.padding(.vertical, PanelsTheme.Space.xs)
        } header: { if move.active { Text(move.count) } } footer: {
            if !move.active, move.attention > 0 {
                Text("Nothing was lost. Fix each problem, then try that move again or choose “New conversation” on it.")
            }
        }
    }

    private func item(_ item: WorkMoveOperation.Item, of move: WorkMoveEverything, active: Bool, now: Double) -> some View {
        let progress = move.progress(item)
        let step = active ? progress?.steps(now: now).first { $0.state == .active } : nil
        return HStack(alignment: .firstTextBaseline, spacing: PanelsTheme.Space.md) {
            Group {
                if active { RingSpinner(size: .compact) }
                else if item.result?.error != nil { Image(systemName: "xmark").foregroundStyle(PanelsTheme.error) }
                else if item.result != nil { Image(systemName: "checkmark").foregroundStyle(PanelsTheme.success) }
                else { Image(systemName: "circle").foregroundStyle(PanelsTheme.faint) }
            }.frame(width: 20).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(InlineMarkdown.label(item.title ?? "")).foregroundStyle(active || item.result != nil ? PanelsTheme.text : PanelsTheme.faint)
                Group {
                    if active { Text(step.map { WorkMoveProgress.label(step: $0.id, destination: machine.name) } ?? "Starting").foregroundStyle(PanelsTheme.muted) }
                    if let error = item.result?.error {
                        Text((item.result?.moved == true ? "Moved, but not started. " : "Not moved. ") + error).foregroundStyle(PanelsTheme.error).textSelection(.enabled)
                    }
                }.font(PanelsTheme.TypeScale.small)
            }
            Spacer(minLength: PanelsTheme.Space.sm)
            if let progress, active || item.result != nil {
                Text(WorkMoveProgress.duration(progress.totalMs(now: now))).monospacedDigit().foregroundStyle(PanelsTheme.muted)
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
