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
    @State private var openingReadFailed = false
    /// Why this sheet's own read failed. A later failure leaves a filled sheet alone.
    private var shownError: String? { loaded && (openingReadFailed || catalog.value == nil) ? catalog.failure?.message : nil }
    private var selected: TicketBackend? { backends.first { $0.id == choice.backend } }
    private var efforts: [String] { selected?.efforts(for: choice.model) ?? [] }

    private var canSave: Bool {
        guard let selected else { return false }
        return selected.choice(choice.model) != nil
    }

    init(ticket: TicketDetail, refresh: @escaping () async -> Void) {
        self.ticket = ticket; self.refresh = refresh
        _choice = State(initialValue: Self.saved(ticket))
    }
    // An effort-only edit must preserve the original ID or inherited default.
    private var savedModel: String? {
        if choice.backend == ticket.employeeBackend, selected?.keeps(ticket.employeeLaunchModel, picked: choice.model) == true {
            return ticket.employeeLaunchModel
        }
        return choice.model
    }

    private static func saved(_ ticket: TicketDetail) -> ModelChoice {
        ModelChoice(backend: ticket.employeeBackend, model: ticket.employeeLaunchModel ?? "", effort: ticket.employeeLaunchReasoningEffort ?? "")
    }
    private func seed() {
        if loaded { choice.fill(from: Self.saved(ticket), in: backends) }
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
                loaded = false; choice = Self.saved(ticket)
                let catalog = catalog
                await catalog.refresh()
                guard !Task.isCancelled else { return }
                openingReadFailed = catalog.failure != nil
                loaded = true
                seed()
            }
            .onChange(of: catalog.entry.publication) { _, _ in seed() }
            .onChange(of: catalog.failure == nil) { _, recovered in
                if recovered { openingReadFailed = false }
            }
            .onChange(of: choice.model) { _, _ in choice.dropMissingEffort(in: backends) }
            .onChange(of: efforts) { _, _ in choice.dropMissingEffort(in: backends) }
    }
}
