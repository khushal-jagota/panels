import SwiftUI

struct TicketWorkerSetup: View {
    let ticket: TicketDetail
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(.ticket(ticket.id), machineID: ticket.machineId) }
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var backends: [TicketBackend] { loaded ? catalog.value?.pickerChoices() ?? [] : [] }
    @State private var choice: ModelChoice
    @State private var action = SheetAction()
    @State private var loaded = false
    @State private var seeded = false
    @State private var openingReadFailed = false
    /// Why this sheet's own read failed. A later failure leaves a filled sheet alone.
    private var shownError: String? { loaded && (openingReadFailed || catalog.value == nil) ? catalog.failure?.message : nil }
    private var selected: TicketBackend? { backends.first { $0.id == choice.backend } }
    private var efforts: [String] { selected?.choice(choice.model)?.reasoningEffortOptions ?? selected?.reasoningEffortOptions ?? [] }

    private var canSave: Bool {
        guard let selected else { return false }
        return selected.choice(choice.model) != nil
    }

    init(ticket: TicketDetail, refresh: @escaping () async -> Void) {
        self.ticket = ticket; self.refresh = refresh
        _choice = State(initialValue: ModelChoice(backend: ticket.employeeBackend, model: ticket.employeeLaunchModel ?? "",
                                                  effort: ticket.employeeLaunchReasoningEffort ?? ""))
    }
    // An effort-only edit must preserve the original ID or inherited default.
    private var savedModel: String? {
        if choice.backend == ticket.employeeBackend, selected?.keeps(ticket.employeeLaunchModel, picked: choice.model) == true {
            return ticket.employeeLaunchModel
        }
        return choice.model
    }

    /// Fills in the saved setup. A later list leaves the picks alone, except that it fills in a
    /// model that the first list, perhaps an old saved one, did not have.
    private func seed() {
        guard loaded, catalog.value != nil,
              !seeded || (choice.model.isEmpty && choice.backend == ticket.employeeBackend) else { return }
        seeded = true
        choice.effort = ticket.employeeLaunchReasoningEffort ?? ""
        choice.model = selected?.choice(ticket.employeeLaunchModel ?? selected?.defaultModelId)?.id ?? ""
    }

    var body: some View {
        SheetForm(title: "Worker setup", confirmTitle: "Save", canConfirm: canSave, action: action, confirm: {
            Task {
                if await action.run({
                    try await store.client.setTicketWorkerConfiguration(ticket.id, backend: choice.backend, model: savedModel, effort: choice.effort.isEmpty ? nil : choice.effort)
                    await refresh()
                }) { dismiss() }
            }
        }) {
            TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, selectable: true)
            switch ModelListNote.of(loaded: loaded && catalog.value != nil, failed: shownError != nil, selected: selected) {
            case .loading: RingSpinner("Loading models…")
            case .unavailable: Text("\(store.backendLabel(choice.backend)) is unavailable on this machine.")
            case nil: EmptyView()
            }
            if !backends.isEmpty {
                Picker("Backend", selection: Binding(get: { choice.backend }, set: { choice.selectBackend($0, in: backends) })) {
                    if selected == nil { Text("Choose a backend").tag(choice.backend) }
                    ForEach(backends) { item in Text(item.label(in: store.drivers)).tag(item.id) }
                }
            }
            if selected != nil {
                Picker("Model", selection: $choice.model) {
                    if choice.model.isEmpty { Text("Choose a model").tag("") }
                    ForEach(selected?.choices ?? []) { item in Text(item.name).tag(item.id) }
                }
            }
            if !efforts.isEmpty {
                Picker("Reasoning", selection: $choice.effort) {
                    Text("Backend default").tag("")
                    ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) }
                }
            }
            if let shownError { Text(shownError).textSelection(.enabled).foregroundStyle(PanelsTheme.error) }
        }
            .resourceDemand(catalog)
            .task(id: catalog.entry.server + catalog.key) {
                loaded = false; seeded = false
                let catalog = catalog
                await catalog.refresh()
                guard !Task.isCancelled else { return }
                openingReadFailed = catalog.failure != nil
                loaded = true
                seed()
            }
            .onChange(of: catalog.value == nil) { _, _ in seed() }
            .onChange(of: catalog.failure == nil) { _, recovered in
                if recovered, openingReadFailed { openingReadFailed = false; seed() }
            }
            .onChange(of: choice.model) { _, _ in if !efforts.contains(choice.effort) { choice.effort = "" } }
    }
}
