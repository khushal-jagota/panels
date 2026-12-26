import Foundation
import Observation

/// One change of the person. The home gets only what changed, so an old screen brings no old choice back.
enum MemoryChange: Sendable {
    case choices(MemoryPatch)
    case tryAgain, readNotesAgain, allowRemoval
    /// Nil turns the source off. What the memory has stays.
    case mac(MemoryMacSource, machineID: String?)
    /// Opens the place on the Mac where the person allows it.
    case allowOnMac(MemoryMacSource)
    case learn(account: String, Bool)
    case channels(account: String, [String])
    case addLink(String)
    case removeLink(String)
}

struct MemoryPatch: Sendable, Encodable {
    enum Key: Sendable { case save(MemorySearchService, String), remove }
    var enabled: Bool?
    var onlyMyTaste: Bool?
    var notesModel: MemoryModelChoice?
    var memoryModel: MemoryModelChoice?
    var daysBetweenNights: Int?
    var bringsAtStart: Bool?
    var bringsWithMessages: Bool?
    var suggestsClaims: Bool?
    var setupStep: MemorySetupStep?
    /// The home checks it at its service first.
    var searchKey: Key?
    fileprivate var timeZone: String?

    private enum CodingKeys: String, CodingKey {
        case enabled, onlyMyTaste = "only_my_taste", notesModel = "notes_model", memoryModel = "memory_model",
             daysBetweenNights = "days_between_nights", bringsAtStart = "brings_at_start", bringsWithMessages = "brings_with_messages",
             suggestsClaims = "suggests_claims", setupStep = "setup_step", searchKey = "search_key", timeZone = "time_zone"
    }
    private enum ModelKeys: String, CodingKey { case backendKey = "backend_key", modelId = "model_id" }
    private enum SearchKeys: String, CodingKey { case service, key }

    func encode(to encoder: Encoder) throws {
        var body = encoder.container(keyedBy: CodingKeys.self)
        try body.encodeIfPresent(enabled, forKey: .enabled)
        try body.encodeIfPresent(onlyMyTaste, forKey: .onlyMyTaste)
        for (choice, key) in [(notesModel, CodingKeys.notesModel), (memoryModel, .memoryModel)] {
            guard let choice else { continue }
            var model = body.nestedContainer(keyedBy: ModelKeys.self, forKey: key)
            try model.encode(choice.backendKey, forKey: .backendKey)
            // The home wants the null of the newest model.
            try model.encode(choice.modelId, forKey: .modelId)
        }
        try body.encodeIfPresent(daysBetweenNights, forKey: .daysBetweenNights)
        try body.encodeIfPresent(bringsAtStart, forKey: .bringsAtStart)
        try body.encodeIfPresent(bringsWithMessages, forKey: .bringsWithMessages)
        try body.encodeIfPresent(suggestsClaims, forKey: .suggestsClaims)
        try body.encodeIfPresent(setupStep, forKey: .setupStep)
        try body.encodeIfPresent(timeZone, forKey: .timeZone)
        switch searchKey {
        case .save(let service, let key):
            var search = body.nestedContainer(keyedBy: SearchKeys.self, forKey: .searchKey)
            try search.encode(service.rawValue, forKey: .service)
            try search.encode(key, forKey: .key)
        case .remove: try body.encodeNil(forKey: .searchKey)
        case nil: break
        }
    }

    /// The step waits for the home. All else shows at once.
    fileprivate func shown(on choices: MemoryChoices) -> MemoryChoices {
        var next = choices
        if let enabled { next.enabled = enabled }
        if let onlyMyTaste { next.onlyMyTaste = onlyMyTaste }
        if let notesModel { next.notesModel = notesModel }
        if let memoryModel { next.memoryModel = memoryModel }
        if let daysBetweenNights { next.daysBetweenNights = daysBetweenNights }
        if let bringsAtStart { next.bringsAtStart = bringsAtStart }
        if let bringsWithMessages { next.bringsWithMessages = bringsWithMessages }
        if let suggestsClaims { next.suggestsClaims = suggestsClaims }
        return next
    }
}

/// Self-improving staff of the home that the app uses. Every screen reads and changes it here.
@MainActor @Observable final class StaffMemory {
    struct Meta: Decodable, Sendable { let selfImprovingStaffIsShown: Bool? }
    private struct Edit { let id: UUID; let change: MemoryChange }

    /// The setup covers the whole app, so the shell shows it.
    var setupIsOpen = false
    private var edits: [Edit] = []
    @ObservationIgnored private var lines: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let resources: ResourceOwner
    @ObservationIgnored private let client: @MainActor () -> APIClient

    init(resources: ResourceOwner, client: @escaping @MainActor () -> APIClient) {
        self.resources = resources; self.client = client
    }

    // MARK: Reads

    /// The home hides the feature until it is ready. An older home does not say it, so it stays hidden there too.
    var isShown: Bool { meta.value?.selfImprovingStaffIsShown == true }
    /// What the home has, with the changes that are on their way to it.
    var view: MemoryView? {
        guard var view = page.value else { return nil }
        for edit in edits {
            switch edit.change {
            case .choices(let patch): view.choices = view.choices.map(patch.shown)
            case .mac(let source, let machine): if machine == nil || view.macSources?[source]?.machineId == machine { view.macSources?[source]?.on = machine != nil }
            default: break
            }
        }
        return view
    }
    var sources: MemorySources? {
        guard var sources = list.value else { return nil }
        for case .learn(let account, let learns) in edits.map(\.change) {
            if let index = sources.accounts.firstIndex(where: { $0.accountId == account }) { sources.accounts[index].learns = learns }
        }
        return sources
    }

    // A screen asks for these reads while it is open.
    var tokens: ResourceHandle<MemoryTokens> { resources.handle(.init(key: "/api/memory/tokens", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)) }
    var lessonsNotUsed: ResourceHandle<MemoryLessonsNotUsed> { resources.handle(.init(key: "/api/memory/learning/not-used", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)) }

    var meta: ResourceHandle<Meta> { resources.handle(.init(key: "/api/meta", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)) }
    /// A person waits for a start and for a Mac, so these follow the home closely.
    var page: ResourceHandle<MemoryView> { resources.handle(.init(key: "/api/memory", versioned: false, signalRefreshInterval: 3)) }
    var list: ResourceHandle<MemorySources> { resources.handle(.init(key: "/api/memory/sources", versioned: false, signalRefreshInterval: 10)) }

    func refresh() async {
        async let page: Void = page.refreshNow()
        async let list: Void = list.refreshNow()
        _ = await (page, list)
    }
    func channels(of account: String) async throws -> [MemoryChannel] {
        struct Answer: Decodable, Sendable { let channels: [MemoryChannel] }
        let answer: Answer = try await client().connectionWrite("/api/memory/sources/\(account)/channels", method: "GET", body: String?.none)
        return answer.channels
    }

    // MARK: Changes

    /// One save at a time, so an older choice never lands last. The screen shows the change at once, and takes it back if the home refuses it.
    func change(_ change: MemoryChange) async throws {
        let edit = Edit(id: UUID(), change: change), client = client(), page = page, list = list
        edits.append(edit)
        defer { edits.removeAll { $0.id == edit.id } }
        let line = change.isAboutSources ? list.key : page.key, before = lines[line]
        let turn = Task {
            await before?.value
            let (path, method, body) = change.request(isFirst: page.value?.choices == nil)
            if change.isAboutSources { list.accept(try await client.connectionWrite(path, method: method, body: body)) }
            else { page.accept(try await client.connectionWrite(path, method: method, body: body)) }
        }
        lines[line] = Task { _ = await turn.result }
        try await turn.value
    }
    func reset() { edits = []; lines = [:]; setupIsOpen = false }
}

private struct ChangeBody: Encodable {
    let content: any Encodable
    init(_ content: any Encodable) { self.content = content }
    func encode(to encoder: Encoder) throws { try content.encode(to: encoder) }
}
private extension MemoryChange {
    /// The accounts and the links have their own list, and their own line of saves.
    var isAboutSources: Bool {
        switch self {
        case .learn, .channels, .addLink, .removeLink: true
        default: false
        }
    }
    func request(isFirst: Bool) -> (path: String, method: String, body: ChangeBody?) {
        struct Learn: Encodable { let account_id: String, learns: Bool }
        struct Channels: Encodable { let account_id: String, channels: [String] }
        let sources = "/api/memory/sources"
        switch self {
        case .choices(var patch):
            if patch.enabled == true || isFirst { patch.timeZone = TimeZone.current.identifier }
            return ("/api/memory", "PUT", ChangeBody(patch))
        case .tryAgain: return ("/api/memory/try-again", "POST", nil)
        case .readNotesAgain: return ("/api/memory/learning/try-again", "POST", nil)
        case .allowRemoval: return ("/api/memory/allow-removal", "POST", nil)
        case .mac(let source, let machine): return ("/api/memory/mac-sources/" + source.rawValue, "PUT", ChangeBody(["machine_id": machine]))
        case .allowOnMac(let source): return ("/api/memory/mac-sources/\(source.rawValue)/allow", "POST", nil)
        case .learn(let account, let learns): return (sources, "PATCH", ChangeBody(Learn(account_id: account, learns: learns)))
        case .channels(let account, let channels): return (sources, "PATCH", ChangeBody(Channels(account_id: account, channels: channels)))
        case .addLink(let link): return (sources, "PATCH", ChangeBody(["add_link": link]))
        case .removeLink(let link): return (sources, "PATCH", ChangeBody(["remove_link": link]))
        }
    }
}
