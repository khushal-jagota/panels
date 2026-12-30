import SwiftUI

struct LaunchModelSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var save: LaunchModelSave
    @State private var action = SheetAction()
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    init(_ owner: LaunchModelOwner, saved: EmployeeConfiguration) {
        _save = State(initialValue: LaunchModelSave(owner, opened: saved))
    }

    private var worker: Bool { if case .workerType = save.owner { true } else { false } }
    private var byAccount: Bool { !worker }

    private func start(_: [TicketBackend]) -> ModelChoice {
        let program = save.opened.employeeBackend
        return ModelChoice(backend: byAccount ? catalog.value?.row(program, account: save.opened.employeeAccountId, in: store.agentAccounts) ?? program : program, model: save.opened.employeeLaunchModel ?? "",
                    effort: save.opened.employeeLaunchReasoningEffort ?? "")
    }

    var body: some View {
        SheetForm(title: "Model", showsError: false, isFullHeight: true, action: action) {
            ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saved: save.opened.employeeBackend, machine: store.machineName(nil), byAccount: byAccount, worker: worker, saveError: action.error, use: use)
        }
        .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, saved: save.opened.employeeBackend, byAccount: byAccount, worker: worker, start: start))
        // The open setup belongs to the home that it came from.
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in dismiss() }
    }

    private func use(_ card: TicketBackend) {
        guard let next = save.next(picks, on: card, accounts: store.agentAccounts) else { return }
        guard next != save.opened || action.unconfirmed else { return dismiss() }
        let client = store.client, resources = store.resources, save = save
        action.start(recorded: {
            let stored = try await save.isStored(next, using: client)
            if stored { await save.owner.refresh(resources) }
            return stored
        }, {
            do { try await save.send(next, using: client) }
            catch LaunchModelSave.Refusal.changedElsewhere {
                let cards = catalog.value?.pickerChoices(saved: save.opened.employeeBackend, byAccount: byAccount, worker: worker, drivers: store.pickerDrivers) ?? []
                picks = ModelChoice(); picks.fill(from: start(cards), in: cards)
                await save.owner.refresh(resources)
                throw LaunchModelSave.Refusal.changedElsewhere
            }
            await save.owner.refresh(resources)
        }, onSuccess: { dismiss() })
    }
}
