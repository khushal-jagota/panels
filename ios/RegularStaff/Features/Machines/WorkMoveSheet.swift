import SwiftUI

@MainActor private struct WorkMoveLookup {
    let store: AppStore
    let owner: WorkMoveOwner
    var accepted: WorkMoveOperation? = nil
    var resource: ResourceHandle<WorkMoveOperations> { store.resources.handle(WorkMoveResources.operations) }

    var progress: WorkMoveProgress? {
        let saved = resource.value?.operations ?? []
        let started = accepted.map { move in saved.contains { $0.operationId == move.operationId } ? [] : [move] } ?? []
        guard let progress = WorkMoveProgress(saved + started, owner: owner),
              progress.active || WorkMoveMemory.shared.watches(progress.operation.operationId) else { return nil }
        return progress
    }
    func confirmed(_ progress: WorkMoveProgress) -> Bool {
        WorkMoveMemory.shared.confirmed.contains(progress.operation.operationId)
    }
}

private struct WorkMoveWatch: ViewModifier {
    let lookup: WorkMoveLookup
    let currentMachineID: String?

    func body(content: Content) -> some View {
        let progress = lookup.progress
        content
            .resourceDemand(lookup.resource)
            .onChange(of: progress?.active == true ? progress?.operation : nil, initial: true) { _, running in
                if let running { WorkMoveMemory.shared.watch(running, currentMachineID: currentMachineID) }
            }
            .onChange(of: lookup.resource.isStale ? nil : progress?.operation.operationId, initial: true) { _, id in
                if let id { WorkMoveMemory.shared.confirm(id) }
            }
    }
}

struct WorkMoveSheet: View {
    let owner: WorkMoveOwner
    let currentMachineID: String?
    var currentMachineName: String? = nil
    var targetMachineID: String? = nil
    var started: () -> Void = {}
    @Environment(AppStore.self) private var store
    @State private var action = SheetAction()
    @State private var destination: String?
    @State private var accepted: WorkMoveOperation?
    @State private var followed: String?

    private var lookup: WorkMoveLookup { WorkMoveLookup(store: store, owner: owner, accepted: accepted) }
    private var shown: WorkMoveProgress? {
        guard let progress = lookup.progress else { return nil }
        return progress.active || progress.error != nil || progress.operation.operationId == followed ? progress : nil
    }
    private var choices: [MachineCatalog.Machine] { store.machines.filter { targetMachineID == nil ? $0.machineId != currentMachineID : $0.machineId == targetMachineID } }
    private var selected: String? { destination ?? (choices.first { $0.available != false } ?? choices.first)?.machineId }

    var body: some View {
        let progress = shown
        SheetForm(title: progress.map { $0.title(destination: name($0.operation.machineId) ?? "the destination machine") } ?? owner.idleTitle,
                  confirmTitle: progress == nil ? "Move" : progress?.canRetry == true ? "Try again" : nil,
                  canConfirm: progress != nil || (selected != nil && lookup.resource.value != nil),
                  cancelTitle: progress == nil ? "Cancel" : "Close",
                  action: action, confirm: { move(to: progress?.operation.machineId ?? selected) }) {
            if let progress { running(progress) } else { idle }
        }
        .presentationDetents([.medium, .large])
        .modifier(WorkMoveWatch(lookup: lookup, currentMachineID: currentMachineID))
        .onChange(of: progress?.active == true ? progress?.operation.operationId : nil, initial: true) { _, running in
            if let running { followed = running }
        }
        .onDisappear { if let progress = lookup.progress, !progress.active { forget(progress) } }
    }

    @ViewBuilder private var idle: some View {
        Section(quiet: "From") {
            Label(name(currentMachineID) ?? "Another machine", systemImage: TicketMachine.symbol(machineId: currentMachineID, machines: store.machines))
        }
        Section {
            ForEach(choices, id: \.machineId) { machine in
                CheckRow(label: machine.name + (machine.available == false ? " offline" : ""), selected: machine.machineId == selected) {
                    destination = machine.machineId
                }.accessibilityIdentifier("work-move-machine-\(machine.machineId)")
            }
            if choices.isEmpty { Text("No other machine is registered.").foregroundStyle(RegularStaffTheme.muted) }
        } header: { RegularStaffSectionTitle("To") } footer: {
            VStack(alignment: .leading, spacing: RegularStaffTheme.Space.sm) {
                Text("Starts a new conversation from its record. Push work before the move.")
                if lookup.resource.value == nil, let error = lookup.resource.error {
                    Text(error).foregroundStyle(RegularStaffTheme.error)
                    Text("Progress is unavailable. Reopen this sheet to check it again.")
                }
            }.textSelection(.enabled).quietOnPaper()
        }
    }

    @ViewBuilder private func running(_ progress: WorkMoveProgress) -> some View {
        let target = name(progress.operation.machineId) ?? "the destination machine"
        Section {
            TimelineView(.animation(minimumInterval: 0.1, paused: !progress.active)) { time in
                VStack(alignment: .leading, spacing: RegularStaffTheme.Space.md) {
                    ForEach(progress.steps(now: lookup.confirmed(progress) ? time.date.timeIntervalSince1970 * 1000 : nil)) { step in
                        WorkMoveStepRow(step: step, label: WorkMoveProgress.label(step: step.id, destination: target))
                    }
                }
            }.padding(.vertical, RegularStaffTheme.Space.xs)
        }
        if let error = progress.error {
            Section {
                Text(error).foregroundStyle(RegularStaffTheme.error).accessibilityIdentifier("work-move-error")
                if let next = progress.nextStep(source: name(source(progress))) { Text(next).foregroundStyle(RegularStaffTheme.muted) }
            }.textSelection(.enabled)
        }
    }

    private func name(_ machineID: String?) -> String? {
        store.machines.first { $0.machineId == machineID }?.name ?? (machineID == currentMachineID ? currentMachineName : nil)
    }

    private func source(_ progress: WorkMoveProgress) -> String? {
        WorkMoveMemory.shared.source(progress.operation.operationId)
            ?? (currentMachineID == progress.operation.machineId ? nil : currentMachineID)
    }
    private func forget(_ progress: WorkMoveProgress) { WorkMoveMemory.shared.forget(progress.operation.operationId) }

    private func move(to machineID: String?) {
        guard let machineID else { return }
        let resource = lookup.resource
        action.start({
            let operation = try await store.client.moveWork(owner, to: machineID)
            WorkMoveMemory.shared.watch(operation, currentMachineID: currentMachineID)
            WorkMoveMemory.shared.confirm(operation.operationId)
            followed = operation.operationId; accepted = operation
        }, onSuccess: { started(); Task { await resource.refreshNow() } })
    }
}

private struct WorkMoveStepRow: View {
    let step: WorkMoveProgress.Step
    let label: String

    var body: some View {
        HStack(spacing: RegularStaffTheme.Space.md) {
            mark.frame(width: 20)
            Text(label).foregroundStyle(step.state == .pending || step.state == .skipped ? RegularStaffTheme.faint : RegularStaffTheme.text)
            Spacer(minLength: RegularStaffTheme.Space.sm)
            if step.slow { Text("longer than usual").font(RegularStaffTheme.TypeScale.small).foregroundStyle(RegularStaffTheme.faint) }
            if let ms = step.ms {
                Text(WorkMoveProgress.duration(ms)).monospacedDigit().foregroundStyle(RegularStaffTheme.muted)
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label).accessibilityValue(spoken)
    }

    @ViewBuilder private var mark: some View {
        switch step.state {
        case .active: RingSpinner(size: .compact)
        case .done: Image(systemName: "checkmark").foregroundStyle(RegularStaffTheme.success)
        case .failed: Image(systemName: "xmark").foregroundStyle(RegularStaffTheme.error)
        case .skipped: Image(systemName: "minus").foregroundStyle(RegularStaffTheme.faint)
        case .pending: Image(systemName: "circle").foregroundStyle(RegularStaffTheme.faint)
        }
    }
    private var spoken: String {
        switch step.state {
        case .active: step.slow ? "Running, longer than usual" : "Running"
        case .done: "Done"
        case .failed: "Failed"
        case .skipped: "Not done"
        case .pending: "Waiting"
        }
    }
}

struct WorkMoveLine: View {
    let owner: WorkMoveOwner
    let open: () -> Void
    @Environment(AppStore.self) private var store

    var body: some View {
        let lookup = WorkMoveLookup(store: store, owner: owner)
        if let progress = lookup.progress, progress.active || progress.error != nil {
            Button(action: open) {
                HStack(spacing: RegularStaffTheme.Space.sm) {
                    if progress.active {
                        RingSpinner(size: .compact)
                        if lookup.confirmed(progress) {
                            TimelineView(.animation(minimumInterval: 0.1)) { time in
                                Text("Moving for \(WorkMoveProgress.duration(progress.totalMs(now: time.date.timeIntervalSince1970 * 1000)))").monospacedDigit()
                            }
                        } else { Text("Moving") }
                    } else {
                        Image(systemName: "xmark.circle.fill")
                        Text("Move needs attention")
                    }
                }.frame(minHeight: 44).contentShape(Rectangle())
            }
            .buttonStyle(.plain).font(RegularStaffTheme.TypeScale.small)
            .foregroundStyle(progress.active ? RegularStaffTheme.muted : RegularStaffTheme.error)
            .accessibilityLabel(progress.active ? "Moving to another machine" : "Move needs attention")
            .accessibilityIdentifier("work-move-line")
        }
    }
}

/// On the page, not on the line: the line leaves when a move ends well, and its sheet must stay.
struct WorkMoveHost: ViewModifier {
    let owner: WorkMoveOwner
    let currentMachineID: String?
    var currentMachineName: String? = nil
    @Binding var isPresented: Bool
    @Environment(AppStore.self) private var store

    func body(content: Content) -> some View {
        content
            .modifier(WorkMoveWatch(lookup: WorkMoveLookup(store: store, owner: owner), currentMachineID: currentMachineID))
            .sheet(isPresented: $isPresented) { WorkMoveSheet(owner: owner, currentMachineID: currentMachineID, currentMachineName: currentMachineName) }
    }
}
