import SwiftUI

/// One Worker type: its model, its stages and the skill that Panels makes from them. Each change
/// saves by itself.
struct WorkerTypeView: View {
    let workerType: String
    @Environment(AppStore.self) private var store
    @Environment(\.openRoute) private var openRoute
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var choosingModel = false
    private var editor: WorkerTypeEditor { store.workerTypeEditor(workerType) }
    private var resource: ResourceHandle<WorkerTypeRecord> { store.resources.handle(SettingsResources.workerType(workerType)) }
    private var workers: ResourceHandle<SettingsWorkers> { store.resources.handle(SettingsResources.workers) }
    private var catalog: ResourceHandle<TicketBackendCatalog> { store.modelCatalog(machineID: nil) }
    private var worker: SettingsWorker? { workers.value?.workers.first { $0.workerType == workerType } }

    var body: some View {
        let editor = editor, record = editor.shown
        List {
            if let worker { Section { model(worker.launchDefaults) }.listRowBackground(Color.clear).listRowInsets(.init(top: 0, leading: 4, bottom: 0, trailing: 0)) }
            if let record {
                WorkerTypeStageRows(workerType: workerType, editor: editor, record: record) { openRoute(.settingsPage(.workerTypeStage(type: workerType, stage: $0))) }
                Section {
                    SettingsLink(route: .settingsPage(.skill(record.skillName)), copies: record.skillName) { Text("Generated specialist skill") }
                }.listRowBackground(PanelsTheme.raised)
            } else {
                ReadPlaceholder(label: "Reading the Worker type…", error: resource.error) { await load() }
            }
        }
        .listSectionSpacing(.compact)
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: record?.stages.map(\.id))
        .animation(reduceMotion ? nil : PanelsTiming.move.animation, value: editor.notices)
        .animation(reduceMotion ? nil : PanelsTiming.state.animation, value: editor.removed)
        .panelsNavigationTitle(InlineMarkdown.label(worker?.label ?? record?.label ?? "Worker type")).panelsScreen()
        .modifier(WorkerTypeReading(workerType: workerType))
        .resourceDemand(workers).resourceDemand(catalog)
        .panelsRefreshable { await load() }
    }

    private func model(_ configuration: EmployeeConfiguration) -> some View {
        let words = store.modelWords(configuration, in: catalog.value)
        let backend = catalog.value?.backends.first { $0.id == configuration.employeeBackend }?.label(in: store.drivers) ?? store.backendLabel(configuration.employeeBackend)
        // The mark shows the backend. VoiceOver and Copy say its name.
        let said = [backend, words.model == backend ? nil : words.model, words.effort].compactMap { $0 }
        return Button { choosingModel = true } label: {
            SettingsModelValue(words: words, backend: configuration.employeeBackend)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading).contentShape(Rectangle())
        }
        .buttonStyle(.borderless).accessibilityLabel((["Model for new Tickets"] + said).joined(separator: ", "))
        .systemCopyText((["Model"] + said).joined(separator: "\n")).accessibilityIdentifier("worker-type-model")
        .sheet(isPresented: $choosingModel) { LaunchModelSheet(.workerType(workerType), saved: configuration) }
    }

    @MainActor private func load() async {
        async let record: Void = resource.refreshNow()
        async let workers: Void = workers.refreshNow()
        _ = await (record, workers)
    }
}

/// Reads one Worker type while a page shows it, and gives each new record to its editor.
struct WorkerTypeReading: ViewModifier {
    let workerType: String
    @Environment(AppStore.self) private var store
    private var resource: ResourceHandle<WorkerTypeRecord> { store.resources.handle(SettingsResources.workerType(workerType)) }
    func body(content: Content) -> some View {
        content.resourceDemand(resource)
            .onChange(of: resource.value, initial: true) { _, record in if let record { store.workerTypeEditor(workerType).received(record) } }
    }
}
