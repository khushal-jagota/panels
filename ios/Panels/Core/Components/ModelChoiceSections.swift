import SwiftUI

struct ModelListRead {
    var loaded = false
    var openingFailed = false
    @MainActor func error(_ catalog: ResourceHandle<TicketBackendCatalog>) -> String? {
        loaded && (openingFailed || catalog.value == nil) ? catalog.failure?.message : nil
    }
}

struct ModelListStatus: View {
    let catalog: ResourceHandle<TicketBackendCatalog>
    let read: ModelListRead
    let backend: String
    let selected: TicketBackend?
    @Environment(AppStore.self) private var store

    var body: some View {
        switch ModelListNote.of(loaded: read.loaded && catalog.value != nil, failed: read.error(catalog) != nil, selected: selected) {
        case .loading: RingSpinner("Loading models…")
        case .unavailable:
            if !backend.isEmpty { Text("\(store.backendLabel(backend)) is unavailable on this machine.") }
            else if catalog.value?.pickerChoices().isEmpty != false { Text("No backends available on this machine.") }
        case nil: EmptyView()
        }
    }
}

/// The quiet line about the picked agent's model list.
struct ModelListNotes: View {
    let card: TicketBackend?
    @Environment(AppStore.self) private var store

    var body: some View {
        if let note = card?.modelNote(drivers: store.drivers) {
            Text(note).font(.footnote).foregroundStyle(PanelsTheme.faint)
        }
    }
}

struct ModelChoiceSections: View {
    let catalog: ResourceHandle<TicketBackendCatalog>
    let read: ModelListRead
    @Binding var picks: ModelChoice
    /// The agent that is saved now, which shows even when it is not installed.
    let saved: String?
    var locked = false
    var canUse = true
    var saveError: String?
    let use: (TicketBackend) -> Void
    @Environment(AppStore.self) private var store
    private var backends: [TicketBackend] { catalog.value?.pickerChoices(saved: saved) ?? [] }

    var body: some View {
        let selected = backends.first { $0.id == picks.backend }, efforts = picks.efforts(in: selected)
        let choice = picks.picked(in: selected), error = read.error(catalog)
        Section {
            ModelListStatus(catalog: catalog, read: read, backend: picks.backend, selected: selected)
            if read.loaded && !backends.isEmpty {
                Picker("Backend", selection: Binding(get: { picks.backend }, set: { picks.selectBackend($0, in: backends); Haptics.play(.selection) })) {
                    if selected == nil { Text("Choose a backend").tag(picks.backend) }
                    ForEach(backends) { entry in
                        let name = entry.label(in: store.drivers)
                        if backends.count <= 3 {
                            Text(name).tag(entry.id)
                        } else {
                            ConversationBackendMark(backend: entry.id)
                                .accessibilityLabel(name).tag(entry.id)
                        }
                    }
                }.pickerStyle(.segmented).disabled(locked)
            }
            if read.loaded { ModelListNotes(card: selected) }
        } header: {
            if locked, let selected {
                Label("Backend locked to \(selected.label(in: store.drivers))", systemImage: "lock.fill")
                    .foregroundStyle(PanelsTheme.text)
            } else { Text("Backend") }
        }
        Section(quiet: "Model") {
            if selected?.selectable == false, let reason = selected?.readiness?.reason {
                Text(reason).foregroundStyle(PanelsTheme.faint)
            }
            Picker("Model", selection: Binding(get: { picks.model }, set: { picks.model = $0; Haptics.play(.selection) })) {
                ForEach(picks.rows(in: selected)) { item in Text(item.name).tag(item.id) }
            }.pickerStyle(.inline).labelsHidden().disabled(selected?.selectable == false)
        }
        if !efforts.isEmpty {
            Section(quiet: "Reasoning") { Picker("Reasoning", selection: Binding(get: { picks.effort }, set: { picks.effort = $0; Haptics.play(.selection) })) { ForEach(efforts, id: \.self) { Text($0.capitalized).tag($0) } }.pickerStyle(.segmented).disabled(selected?.selectable == false) }
        }
        if let error { Text(error).textSelection(.enabled).foregroundStyle(PanelsTheme.error) }
        if let saveError { Text(saveError).textSelection(.enabled).foregroundStyle(PanelsTheme.error).accessibilityIdentifier("sheet-error") }
        Button { if let selected { use(selected) } } label: {
            Text("Use \(choice?.name ?? "model")\(picks.effort.isEmpty ? "" : ", " + picks.effort)").frame(maxWidth: .infinity, minHeight: 44)
        }.listRowBackground(PanelsTheme.accent).foregroundStyle(PanelsTheme.ink).disabled(!picks.usable(in: selected) || !canUse)
            .accessibilityIdentifier("model-use")
    }
}

/// Attach it to the whole form, because a modifier on its sections runs once for each of them.
struct ModelListLoading: ViewModifier {
    let catalog: ResourceHandle<TicketBackendCatalog>
    @Binding var read: ModelListRead
    @Binding var picks: ModelChoice
    let saved: String?
    let start: ([TicketBackend]) -> ModelChoice
    private var backends: [TicketBackend] { catalog.value?.pickerChoices(saved: saved) ?? [] }

    private func seed() {
        guard read.loaded, catalog.value != nil else { return }
        picks.fill(from: start(backends), in: backends)
    }
    func body(content: Content) -> some View {
        content
            .resourceDemand(catalog)
            .task(id: catalog.entry.server + catalog.key) {
                read.loaded = false; picks = ModelChoice()
                let catalog = catalog
                await catalog.refresh()
                guard !Task.isCancelled else { return }
                read.openingFailed = catalog.failure != nil
                read.loaded = true
                seed()
            }
            .onChange(of: catalog.entry.publication) { _, _ in seed() }
            .onChange(of: catalog.failure == nil) { _, recovered in
                if recovered { read.openingFailed = false }
            }
            .onChange(of: picks.model) { _, _ in picks.dropMissingEffort(in: backends) }
            .onChange(of: picks.efforts(in: backends.first { $0.id == picks.backend })) { _, _ in picks.dropMissingEffort(in: backends) }
    }
}
