import SwiftUI

struct TicketWorkerSetup: View {
    let ticket: TicketDetail
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var backends: [TicketBackend] { read.loaded ? catalog.value?.pickerChoices(saved: ticket.employeeBackend) ?? [] : [] }
    @State private var choice = ModelChoice()
    @State private var action = SheetAction()
    @State private var read = ModelListRead()
    private var selected: TicketBackend? { backends.first { $0.id == choice.backend } }
    private var efforts: [String] { choice.efforts(in: selected) }
    private var canSave: Bool { choice.usable(in: selected) }

    // An effort-only edit must preserve the original ID or inherited default.
    private var savedModel: String? {
        if PickerRow.program(choice.backend) == ticket.employeeBackend, selected?.keeps(ticket.employeeLaunchModel, picked: choice.model) == true {
            return ticket.employeeLaunchModel
        }
        return choice.model
    }

    private var saved: ModelChoice {
        ModelChoice(backend: catalog.value?.row(ticket.employeeBackend, account: ticket.employeeAccountId, in: store.agentAccounts) ?? ticket.employeeBackend, model: ticket.employeeLaunchModel ?? "", effort: ticket.employeeLaunchReasoningEffort ?? "")
    }

    var body: some View {
        SheetForm(title: "Task setup", confirmTitle: "Save", canConfirm: canSave, isFullHeight: true, action: action, confirm: {
            Task {
                if await action.run({
                    guard let selected else { return }
                    try await store.client.setTicketWorkerConfiguration(ticket.id, backend: selected.backendKey, model: savedModel, effort: choice.effort.isEmpty ? nil : choice.effort,
                                                                        account: selected.accountToSave(replacing: ticket.employeeAccountId, of: ticket.employeeBackend, in: store.agentAccounts))
                    await refresh()
                }) { dismiss() }
            }
        }) {
            TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, machineName: ticket.machineName, selectable: true)
            ModelListStatus(catalog: catalog, read: read, backend: choice.backend, selected: selected)
            if !backends.isEmpty {
                Picker(selection: Binding(get: { choice.backend }, set: { choice.selectBackend($0, in: backends) })) {
                    if selected == nil { Text(choice.backend.contains("@") ? "Choose an account" : "Choose a backend").tag(choice.backend) }
                    ForEach(backends) { item in
                        // A menu picker draws no second line.
                        Text(item.menuTitle(drivers: store.drivers, machine: store.machineName(ticket.machineId))).tag(item.id).selectionDisabled(!item.selectable)
                    }
                } label: {
                    Text("Backend")
                } currentValueLabel: {
                    Text(selected.map { card in card.label(in: store.drivers) + (card.account.map { " " + $0.name } ?? "") } ?? "Choose a backend")
                }
            }
            ModelListNotes(card: selected)
            if selected?.selectable == false, let reason = selected?.readiness?.reason {
                Text(reason).font(.footnote).foregroundStyle(RegularStaffTheme.faint)
            }
            if selected != nil, selected?.selectable == true || !choice.rows(in: selected).isEmpty {
                Picker("Model", selection: $choice.model) {
                    if choice.model.isEmpty { Text("Choose a model").tag("") }
                    ForEach(choice.rows(in: selected)) { item in Text(item.name).tag(item.id) }
                }.disabled(selected?.selectable == false)
            }
            if !efforts.isEmpty {
                Group {
                    if choice.effort.isEmpty {
                        Menu {
                            ForEach(efforts, id: \.self) { effort in
                                Button(effort.capitalized) { choice.effort = effort }
                            }
                        } label: {
                            LabeledContent("Reasoning") {
                                Image(systemName: "chevron.up.chevron.down").font(.footnote)
                            }.foregroundStyle(.primary)
                        }
                    } else {
                        Picker("Reasoning", selection: $choice.effort) {
                            ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) }
                        }
                    }
                }.disabled(selected?.selectable == false)
            }
            if let shownError = read.error(catalog) { Text(shownError).textSelection(.enabled).foregroundStyle(RegularStaffTheme.error) }
        }
        .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $choice, saved: ticket.employeeBackend, worker: true) { _ in saved })
    }
}
