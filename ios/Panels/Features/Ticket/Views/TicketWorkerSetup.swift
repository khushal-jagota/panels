import SwiftUI

struct TicketWorkerSetup: View {
    let ticket: TicketDetail
    private var key: ModelCatalogs.Key { .init(.ticket(ticket.id), machineID: ticket.machineId) }
    let refresh: () async -> Void
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    private var backends: [TicketBackend] { loaded ? store.modelCatalogs[key]?.pickerChoices() ?? [] : [] }
    @State private var backend: String
    @State private var model: String
    @State private var effort: String
    @State private var action = SheetAction()
    @State private var loaded = false
    @State private var loadError: String?
    private var selected: TicketBackend? { backends.first { $0.id == backend } }
    private var efforts: [String] { selected?.choice(model)?.reasoningEffortOptions ?? selected?.reasoningEffortOptions ?? [] }

    private var canSave: Bool {
        guard let selected else { return false }
        return selected.choice(model) != nil
    }

    init(ticket: TicketDetail, refresh: @escaping () async -> Void) {
        self.ticket = ticket; self.refresh = refresh
        _backend = State(initialValue: ticket.employeeBackend)
        _model = State(initialValue: ticket.employeeLaunchModel ?? "")
        _effort = State(initialValue: ticket.employeeLaunchReasoningEffort ?? "")
    }
    // An effort-only edit must preserve the original ID or inherited default.
    private var originalChoice: TicketBackend.Model? {
        selected?.choice(ticket.employeeLaunchModel ?? selected?.defaultModelId)
    }

    private var savedModel: String? {
        if backend == ticket.employeeBackend, model == originalChoice?.id {
            return ticket.employeeLaunchModel
        }
        return model
    }

    var body: some View {
        SheetForm(title: "Worker setup", confirmTitle: "Save", canConfirm: canSave, action: action, confirm: {
            Task {
                if await action.run({
                    try await store.client.setTicketWorkerConfiguration(ticket.id, backend: backend, model: savedModel, effort: effort.isEmpty ? nil : effort)
                    await refresh()
                }) { dismiss() }
            }
        }) {
            TicketMachineLabel(locale: ticket.locale, machineId: ticket.machineId, selectable: true)
            if !loaded && loadError == nil { RingSpinner("Loading models…") }
            if loaded && selected == nil {
                Text("\(store.backendLabel(backend)) is unavailable on this machine.")
            }
            if !backends.isEmpty {
                Picker("Backend", selection: $backend) {
                    if selected == nil { Text("Choose a backend").tag(backend) }
                    ForEach(backends) { item in Text(item.label(in: store.drivers)).tag(item.id) }
                }
            }
            if selected != nil {
                Picker("Model", selection: $model) {
                    if model.isEmpty { Text("Choose a model").tag("") }
                    ForEach(selected?.choices ?? []) { item in Text(item.name).tag(item.id) }
                }
            }
            if !efforts.isEmpty {
                Picker("Reasoning", selection: $effort) {
                    Text("Backend default").tag("")
                    ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) }
                }
            }
            if let loadError { Text(loadError).textSelection(.enabled).foregroundStyle(PanelsTheme.error) }
        }
            .task(id: key) {
                loadError = nil
                do { try await store.loadCatalog(key, owner: .ticket(ticket.id), refresh: true) }
                catch { loadError = error.localizedDescription }
                guard !Task.isCancelled else { return }
                loaded = true
                model = originalChoice?.id ?? ""
            }
            .onChange(of: backend) { _, _ in model = selected?.choice(selected?.defaultModelId)?.id ?? ""; effort = selected?.defaultReasoningEffort ?? "" }
            .onChange(of: model) { _, _ in if !efforts.contains(effort) { effort = "" } }
    }
}
