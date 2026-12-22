import SwiftUI

/// Settings › Worker types: each type with its number of stages and the model it starts with.
struct WorkerTypesView: View {
    @Environment(AppStore.self) private var store
    @State private var search = ""
    private var workersResource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var typesResource: ResourceHandle<SettingsWorkerTypes> { store.resources.handle(SettingsResources.workerTypes) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }

    var body: some View {
        List {
            if let workers = workersResource.value?.workers {
                let rows = workers.sorted { $0.label < $1.label }
                    .map { (worker: $0, label: InlineMarkdown.label($0.label), words: store.modelWords($0.launchDefaults, in: catalog.value)) }
                    .filter { SettingsModelWords.matches(search, in: [$0.label, $0.words.text]) }
                if rows.isEmpty {
                    MoreSelectableText(workers.isEmpty ? "No Worker types yet." : "No matching Worker types", color: PanelsTheme.muted)
                        .listRowBackground(Color.clear)
                } else {
                    Section {
                        ForEach(rows, id: \.worker.id) { row in
                            SettingsLink(route: .settingsPage(.workerType(row.worker.workerType)), copies: row.label + "\n" + row.words.text) {
                                SettingsRow(row.label, detail: stages(of: row.worker)) { SettingsModelValue(words: row.words) }
                            }
                        }
                    }.listRowBackground(PanelsTheme.raised)
                }
            } else {
                ReadPlaceholder(label: "Reading Worker types…", error: workersResource.error) { await load() }
            }
        }
        .searchable(text: $search, placement: .navigationBarDrawer(displayMode: .always), prompt: "Find a Worker type or model")
        .panelsNavigationTitle("Worker types").panelsScreen()
        .resourceDemand(workersResource).resourceDemand(typesResource).resourceDemand(catalog)
        .panelsRefreshable { await load() }
    }

    /// The line keeps its space while the stages are on their way, so no row moves.
    private func stages(of worker: SettingsWorker) -> String {
        guard let types = typesResource.value?.workerTypes else { return typesResource.error == nil ? " " : "Stages unavailable" }
        guard let count = types.first(where: { $0.workerType == worker.workerType })?.stages.count else { return "Stages unavailable" }
        return count == 1 ? "1 stage" : "\(count) stages"
    }

    @MainActor private func load() async {
        async let workers: Void = workersResource.refreshNow()
        async let types: Void = typesResource.refreshNow()
        _ = await (workers, types)
    }
}

/// One Worker type: its model, and its skill to read. "Build Worker types on iPhone" replaces the inside of this page.
struct WorkerTypeDetailView: View {
    let workerType: String
    @Environment(AppStore.self) private var store
    @State private var choosingModel = false
    private var resource: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }
    private var worker: SettingsWorker? { resource.value?.workers.first { $0.workerType == workerType } }

    var body: some View {
        List {
            if let worker {
                let configuration = worker.launchDefaults
                let words = store.modelWords(configuration, in: catalog.value)
                let backend = catalog.value?.backends.first { $0.id == configuration.employeeBackend }?.label(in: store.drivers) ?? store.backendLabel(configuration.employeeBackend)
                // The mark shows the backend. VoiceOver and Copy say its name.
                let said = ["Model", backend, words.text == backend ? nil : words.text].compactMap { $0 }
                Section {
                    Button { choosingModel = true } label: {
                        SettingsRow("Model") {
                            HStack(spacing: PanelsTheme.Space.sm) { SettingsModelValue(words: words, backend: configuration.employeeBackend); SettingsChevron() }
                        }
                    }.foregroundStyle(.primary).accessibilityLabel(said.joined(separator: ", ")).systemCopyText(said.joined(separator: "\n"))
                        .sheet(isPresented: $choosingModel) { LaunchModelSheet(.workerType(workerType), saved: configuration) }
                }.listRowBackground(PanelsTheme.raised)
                Section {
                    SettingsLink(route: .settingsPage(.skill(worker.specialistSkillName)), copies: worker.specialistSkillName) { Text("Role skill") }
                }.listRowBackground(PanelsTheme.raised)
                Section { MoreSelectableText("Manage configuration on the web.", style: .footnote, color: PanelsTheme.faint) }
                    .listRowBackground(PanelsTheme.raised)
            } else {
                ReadPlaceholder(label: "Reading the Worker type…", error: resource.error) { await resource.refreshNow() }
            }
        }
        .panelsNavigationTitle(worker.map { InlineMarkdown.label($0.label) } ?? "Worker type").panelsScreen()
        .resourceDemand(resource).resourceDemand(catalog)
        .panelsRefreshable { await resource.refreshNow() }
    }
}
