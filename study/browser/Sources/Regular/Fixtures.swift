import SwiftUI
import Foundation

@Observable
final class AppStore {
    var restartingWorkers=Set<String>()
    enum Status { case opening, reopening, current }
    struct Update {
        var appSha = ""
        var settingsDetail: String?
        var state = "up_to_date"
        var settingsNeedsAttention = false
    }
    @MainActor lazy var memory=StaffMemory(resources:resources,client:{APIClient()})
    var deletedManager:DeletedManager?
    let viewState = Status.current
    @MainActor lazy var connectionCatalog=ConnectionCatalog()
    @MainActor lazy var updateActions=UpdateActionsState()
    var updateStatus:RegularStaffUpdateStatus?=nil
    var baseURL = URL(string: "https://demo.example.org")!
    enum Change { case kept(Problem), changed }
    struct Problem { func text(for url: URL) -> String { "Invalid server" } }
    func changeHome(to home: URL) async -> Change {
        baseURL = home
        return .changed
    }
    let resources = Resources()
    @MainActor private lazy var editors = WorkerTypeEditors()
    @MainActor func workerTypeEditor(_ name: String) -> WorkerTypeEditor {
        editors.editor(name) { .init(read: { SettingsResources.workerType(name) }, save: { record,_ in SettingsResources.saved[name]=record;return record }) }
    }
    func backendLabel(_ backend: String) -> String { backend }
    func modelCatalog(machineID: String?) -> ResourceHandle<TicketBackendCatalog> { .init(value: .init()) }
}
enum Haptics { case warning, success, error, tap, snap, selection, press
    static func play(_ value: Self) {}
}
enum HomeCheck { static func name(_ url: URL) -> String { url.absoluteString } }
enum SettingsServerAddress {
    static func typed(_ text: String) -> URL? {
        var address = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if !address.contains("://") { address = "https://" + address }
        guard address.hasPrefix("https://") else { return nil }
        if address.last == "/" { address.removeLast() }
        let host = address.dropFirst(8)
        guard !host.isEmpty, !host.contains(where: { $0.isWhitespace || "/@?#".contains($0) }) else { return nil }
        return URL(string: address)
    }
}
enum ServerActionFailure {
    static func unsaved(_ text: String, mark: String = " • ") -> String { "Not saved" + mark + text }
}
struct SettingsModelWords:Equatable {
    let model: String
    let effort: String?
    var account: String? = nil
    var text: String { [model, effort, account].compactMap { $0 }.joined(separator: " ") }
    static func matches(_ search: String, in values: [String]) -> Bool {
        let text = values.joined(separator: " ").lowercased()
        return search.lowercased().split(whereSeparator: { $0.isWhitespace }).allSatisfy { text.contains($0) }
    }
}
enum TaskTypeName { static func shown(_ name: String) -> String { name } }
struct ResourceHandle<T> {
    let value: T?
    var error: String? { nil }
    var resourceKey:String? = nil
    var refreshAction:(()->Void)? = nil
    func refreshNow() async { refreshAction?() }
}
struct Resources { func handle<T>(_ data: T) -> ResourceHandle<T> { .init(value: data) } }
extension TicketBackendCatalog {
    init() {
        self.init(backends:["Birch","Cedar","Ember"].map {
            TicketBackend(backendKey:$0,identity:nil,installed:true,
                          availableModels:[.init(modelId:$0,displayName:nil,enabled:true,reasoningEffortOptions:nil)],
                          reasoningEffortOptions:[],defaultModelId:$0,defaultReasoningEffort:nil)
        })
    }
}
struct SettingsWorkers { let workers = SettingsWorker.samples }
struct SettingsWorkerTypes { let workerTypes = SettingsWorker.samples }
enum SettingsResources {
    static let workers = SettingsWorkers()
    static let workerTypes = SettingsWorkerTypes()
}
extension SettingsWorker { @MainActor var launchDefaults: SettingsModelWords { StaffData.shared.models[.workerType(label)] ?? words } }
struct SettingsWorker: Identifiable {
    let label: String
    let stages: [String]
    let words: SettingsModelWords
    var workerType: String { label }
    var id: String { label }

    static let samples = [
        SettingsWorker(label: "Writing", stages: ["Brief", "Draft", "Publish"], words: SettingsModelWords(model: "Ember", effort: "high")),
        SettingsWorker(label: "Research", stages: ["Brief", "Findings"], words: SettingsModelWords(model: "Cedar", effort: nil)),
        SettingsWorker(label: "Design", stages: ["Brief", "Sketch", "Test", "Deliver"], words: SettingsModelWords(model: "Birch", effort: nil))
    ]
}
