import SwiftUI

struct TicketWorkerSetup: View {
    let ticket: TicketDetail
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var backends: [TicketBackend] { read.loaded ? catalog.value?.pickerChoices() ?? [] : [] }
    @State private var choice = ModelChoice()
    @State private var action = SheetAction()
    @State private var read = ModelListRead()
    private var selected: TicketBackend? { backends.first { $0.id == choice.backend } }
    private var efforts: [String] { choice.efforts(in: selected) }
    private var canSave: Bool { choice.usable(in: selected) }

    // An effort-only edit must preserve the original ID or inherited default.
    private var savedModel: String? {
        if choice.backend == ticket.employeeBackend, selected?.keeps(ticket.employeeLaunchModel, picked: choice.model) == true {
            return ticket.employeeLaunchModel
        }
        return choice.model
    }

    private var saved: ModelChoice {
        ModelChoice(backend: ticket.employeeBackend, model: ticket.employeeLaunchModel ?? "", effort: ticket.employeeLaunchReasoningEffort ?? "")
    }

    var body: some View {
        SheetForm(title: "Worker setup", confirmTitle: "Save", canConfirm: canSave, isFullHeight: true, action: action, confirm: {
            Task {
                if await action.run({
                    try await store.client.setTicketWorkerConfiguration(ticket.id, backend: choice.backend, model: savedModel, effort: choice.effort.isEmpty ? nil : choice.effort)
                    await refresh()
                }) { dismiss() }
            }
        }) {
            TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, selectable: true)
            ModelListStatus(catalog: catalog, read: read, backend: choice.backend, selected: selected)
            if !backends.isEmpty {
                Picker("Backend", selection: Binding(get: { choice.backend }, set: { choice.selectBackend($0, in: backends) })) {
                    if selected == nil { Text("Choose a backend").tag(choice.backend) }
                    ForEach(backends) { item in Text(item.label(in: store.drivers)).tag(item.id).selectionDisabled(!item.selectable) }
                }
            }
            ModelListNotes(cards: backends, selected: choice.backend)
            if selected != nil {
                Picker("Model", selection: $choice.model) {
                    if choice.model.isEmpty { Text("Choose a model").tag("") }
                    ForEach(choice.rows(in: selected)) { item in Text(item.name).tag(item.id) }
                }.disabled(selected?.selectable == false)
            }
            if !efforts.isEmpty {
                Group {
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
            if let shownError = read.error(catalog) { Text(shownError).textSelection(.enabled).foregroundStyle(PanelsTheme.error) }
        }
        .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $choice) { _ in saved })
    }
}
