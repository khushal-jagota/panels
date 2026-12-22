import SwiftUI

/// The model that The Boss, new Managers or a Worker type starts with. It has the form of the
/// model sheet of a conversation, and the save waits inside it.
struct LaunchModelSheet: View {
    @Environment(AppStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var save: LaunchModelSave
    @State private var action = SheetAction()
    @State private var read = ModelListRead()
    @State private var picks = ModelChoice()
    /// The home's own list for each owner, as on the web.
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    init(_ owner: LaunchModelOwner, saved: EmployeeConfiguration) {
        _save = State(initialValue: LaunchModelSave(owner, opened: saved))
    }

    private func start(_: [TicketBackend]) -> ModelChoice {
        ModelChoice(backend: save.opened.employeeBackend, model: save.opened.employeeLaunchModel ?? "",
                    effort: save.opened.employeeLaunchReasoningEffort ?? "")
    }

    var body: some View {
        SheetForm(title: "Model", showsError: false, isFullHeight: true, action: action) {
            ModelChoiceSections(catalog: catalog, read: read, picks: $picks, saveError: action.error, use: use)
        }
        .modifier(ModelListLoading(catalog: catalog, read: $read, picks: $picks, start: start))
        // The open setup belongs to the home that it came from.
        .onChange(of: LocalStore.server(store.baseURL)) { _, _ in dismiss() }
    }

    private func use(_ card: TicketBackend) {
        guard let next = save.next(picks, on: card) else { return }
        guard next != save.opened || action.unconfirmed else { return dismiss() }
        let client = store.client, resources = store.resources, save = save
        action.start(recorded: {
            let stored = try await save.isStored(next, using: client)
            if stored { await save.owner.refresh(resources) }
            return stored
        }, {
            do { try await save.send(next, using: client) }
            catch LaunchModelSave.Refusal.changedElsewhere {
                let cards = catalog.value?.pickerChoices() ?? []
                picks = ModelChoice(); picks.fill(from: start(cards), in: cards)
                await save.owner.refresh(resources)
                throw LaunchModelSave.Refusal.changedElsewhere
            }
            await save.owner.refresh(resources)
        }, onSuccess: { dismiss() })
    }
}
