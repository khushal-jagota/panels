import Foundation

/// What the home sends about self-improving staff. A word that this app does not know never breaks a page.
struct MemoryView: Codable, Sendable, Equatable {
    let available: Bool
    var choices: MemoryChoices?
    let searchService: String?
    let searchKeyRefused: Bool
    let activity: String
    let problem: MemoryProblem?
    @ReadableRows var agents: [MemoryAgent]
    @ReadableRows var macs: [MemoryMac]
    /// Nil when the home has no helper for a Mac.
    var macSources: MemoryMacSources?
    let learning: MemoryLearning
}
struct MemoryModelChoice: Codable, Sendable, Equatable {
    let backendKey: String
    /// Nil follows the newest model of the agent.
    let modelId: String?
}
enum MemorySetupStep: String, Codable, Sendable, CaseIterable {
    case memory, learn, models, accounts, search, on
    /// The last step shows every choice, so a step of a newer home ends there.
    init(from decoder: Decoder) throws {
        self = Self(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .on
    }
}
struct MemoryChoices: Codable, Sendable, Equatable {
    var enabled: Bool
    var onlyMyTaste: Bool
    var notesModel: MemoryModelChoice?
    var memoryModel: MemoryModelChoice?
    var daysBetweenNights: Int
    var bringsAtStart: Bool
    var bringsWithMessages: Bool
    var suggestsClaims: Bool
    /// Nil after the first good start.
    var setupStep: MemorySetupStep?
}
/// Why the memory does not learn. The home sends the words, so a reason of a newer home shows too.
struct MemoryProblem: Codable, Sendable, Equatable {
    let kind: String
    var title: String?
    var text: String?
    /// The words for the setup that did not turn on.
    var setupText: String?

    private static let tryAgain: Set<String> = ["signed_out", "no_model", "did_not_start", "disk_is_full", "night_failed", "too_little_ram"]
    var offersTryAgain: Bool { Self.tryAgain.contains(kind) }
    /// This one belongs to the setup.
    var showsOnPage: Bool { kind != "did_not_answer" }
}
struct MemoryAgent: Codable, Sendable, Equatable, Identifiable {
    struct Model: Codable, Sendable, Equatable, Identifiable {
        let modelId: String
        let displayName: String
        var id: String { modelId }
        var name: String { ModelName.format(modelId, label: displayName) }
    }
    let backendKey: String
    let label: String
    let signedOut: Bool
    let models: [Model]
    let newestSmallModel: String?
    let newestMiddleModel: String?
    var id: String { backendKey }
}
struct MemoryMac: Codable, Sendable, Equatable, Identifiable {
    let machineId: String
    let name: String
    let isAway: Bool
    var id: String { machineId }
}
enum MemoryMacSource: String, Sendable, CaseIterable, Identifiable {
    case imessage, contacts
    var id: String { rawValue }
    var name: String { self == .imessage ? "iMessage" : "Apple Contacts" }
}
struct MemoryMacSources: Codable, Sendable, Equatable {
    struct Chosen: Codable, Sendable, Equatable {
        struct State: Codable, Sendable, Equatable { let kind: String; let reason: String? }
        let machineId: String
        let machineName: String
        var on: Bool
        let state: State
    }
    var imessage: Chosen?
    var contacts: Chosen?
    subscript(source: MemoryMacSource) -> Chosen? {
        get { source == .imessage ? imessage : contacts }
        set { if source == .imessage { imessage = newValue } else { contacts = newValue } }
    }
}
struct MemoryLearning: Codable, Sendable, Equatable {
    let setAside: Int
    let firstRemoval: String?
}
struct MemoryTokens: Decodable, Sendable {
    struct Counts: Decodable, Sendable { let day: Double, week: Double, month: Double, quarter: Double }
    let tokens: Counts?
}
struct MemoryLessonsNotUsed: Decodable, Sendable {
    struct Lesson: Decodable, Sendable {
        struct Said: Decodable, Sendable { let words: String; let answered: String? }
        let title: String
        let text: String
        let said: [Said]
        let stoppedAt: Double
    }
    let lessons: [Lesson]
}

struct MemorySources: Codable, Sendable, Equatable {
    @ReadableRows var accounts: [MemoryAccount]
    @ReadableRows var links: [MemoryLink]
}
struct MemoryAccount: Codable, Sendable, Equatable, Identifiable {
    struct Failed: Codable, Sendable, Equatable { let count: Int; let triesAgain: Bool }
    let accountId: String
    let service: String
    let serviceName: String
    let name: String?
    let state: String
    var learns: Bool
    /// The account is connected with a key that cannot read.
    let needsSignIn: Bool
    let unreadable: Bool
    let failedItems: Failed?
    /// Nil for a service without channels.
    let channels: Int?
    var id: String { accountId }
    var label: String { name.map { "\(serviceName), \($0)" } ?? serviceName }

    /// What went wrong at the last reading, and what the reading costs.
    var notes: String? {
        let items = service == "circleback" ? "meeting" : "conversation"
        let failed = failedItems.map { failed in
            (failed.count == 1 ? "One \(items)" : "\(failed.count) \(items)s") + " could not be read." + (failed.triesAgain ? " Your staff tries again." : "")
        }
        let all = [unreadable ? MemoryWords.couldNotRead : nil, failed, MemoryWords.cost(of: service)].compactMap { $0 }
        return all.isEmpty ? nil : all.joined(separator: " ")
    }
    var channelsText: String {
        switch channels ?? 0 {
        case 0: "Choose channels"
        case 1: "1 channel"
        case let count: "\(count) channels"
        }
    }
}
struct MemoryLink: Codable, Sendable, Equatable, Identifiable {
    let linkId: String
    let url: String
    let kind: String
    let unreadable: Bool
    var id: String { linkId }
    var shortAddress: String {
        url.replacing(/^https?:\/\/(www\.)?/, with: "").replacing(/\/$/, with: "")
    }
    var detail: String {
        let kind = switch kind {
        case "youtube_channel": "YouTube channel"
        case "youtube_playlist": "YouTube playlist"
        default: "Podcast or blog"
        }
        return unreadable ? "\(kind). \(MemoryWords.couldNotRead)" : kind
    }
}
struct MemoryChannel: Decodable, Sendable, Equatable, Identifiable {
    let channelId: String
    let name: String
    let `private`: Bool
    let chosen: Bool
    var id: String { channelId }
}

enum MemorySearchService: String, Sendable, CaseIterable, Identifiable {
    case voyage, openai, google, openrouter
    var id: String { rawValue }
    var name: String {
        switch self {
        case .voyage: "Voyage"
        case .openai: "OpenAI"
        case .google: "Google"
        case .openrouter: "OpenRouter"
        }
    }
    /// Where a person gets a key.
    var page: URL {
        switch self {
        case .voyage: URL(string: "https://dashboard.voyageai.com/")!
        case .openai: URL(string: "https://platform.openai.com/api-keys")!
        case .google: URL(string: "https://aistudio.google.com/api-keys")!
        case .openrouter: URL(string: "https://openrouter.ai/settings/keys")!
        }
    }
    var payment: (title: String, line: String) {
        switch self {
        case .voyage: ("Add a payment card there", "Without one, Voyage answers only a few times a minute.")
        case .google: ("Set up payment there, if you need more", "Google has a free tier. Above it, you pay for what you use.")
        case .openai, .openrouter: ("Set up payment there", "\(name) charges for what you use.")
        }
    }
}

/// The words of web/src/lib/memory, which two or more screens show.
enum MemoryWords {
    static let name = "Self-improving staff"
    static let whatItLearns = "Your staff learns your people, promises and plans. It only reads. All your agents can use what it learns."
    static let couldNotRead = "Your staff could not read it the last time."
    static func cost(of service: String) -> String? { service == "twitter" ? "X charges you for each post that is read." : nil }
    /// The services that a person can connect from here, in the order of the web. The first ones stand in the setup.
    static let offered = ["gmail", "googlecalendar", "googlecontacts", "slack", "fireflies", "github", "circleback", "twitter", "quo"]
    static let firstOffered = 4
    /// With a pasted key, these do not say what the person reads, or refuse it.
    static let withoutKey: Set<String> = ["slack", "twitter"]
}

enum MemoryModelUse: CaseIterable, Identifiable {
    case notes, memory
    var id: Self { self }
    var title: String { self == .notes ? "Notes" : "Memory" }
    func newest(_ agent: MemoryAgent) -> String? { self == .notes ? agent.newestSmallModel : agent.newestMiddleModel }
}
enum MemorySetupState { case new, unfinished, starting, failed, done }

/// The same rules as web/src/lib/memory/memory.ts.
extension MemoryView {
    var setupState: MemorySetupState {
        guard let choices else { return .new }
        if choices.setupStep == nil { return .done }
        if choices.enabled || activity == "starting" { return .starting }
        return problem == nil ? .unfinished : .failed
    }
    /// The saved model, or else the first agent that is signed in and has this model filled in.
    func chosenModel(_ use: MemoryModelUse) -> MemoryModelChoice? {
        if let saved = use == .notes ? choices?.notesModel : choices?.memoryModel { return saved }
        let agent = agents.first { !$0.signedOut && use.newest($0) != nil } ?? agents.first { !$0.signedOut } ?? agents.first
        return agent.map { MemoryModelChoice(backendKey: $0.backendKey, modelId: nil) }
    }
    /// Nil when the agent has no such model, so the person must choose one.
    func modelID(_ use: MemoryModelUse) -> String? {
        guard let chosen = chosenModel(use), let agent = agent(chosen.backendKey) else { return nil }
        return chosen.modelId ?? use.newest(agent)
    }
    func modelName(_ use: MemoryModelUse) -> String? {
        guard let id = modelID(use) else { return nil }
        return agent(chosenModel(use)?.backendKey)?.models.first { $0.modelId == id }?.name ?? ModelName.format(id)
    }
    func agent(_ key: String?) -> MemoryAgent? { agents.first { $0.backendKey == key } }
    /// The newest model stays free to change with the agent.
    static func pick(_ model: String, of agent: MemoryAgent, for use: MemoryModelUse) -> MemoryModelChoice {
        MemoryModelChoice(backendKey: agent.backendKey, modelId: use.newest(agent) == model ? nil : model)
    }
    /// Each agent of the two models that must sign in first.
    var signedOutAgents: [MemoryAgent] {
        let keys = MemoryModelUse.allCases.map { chosenModel($0)?.backendKey }
        return agents.filter { $0.signedOut && keys.contains($0.backendKey) }
    }
    /// What it learns from now, in a few words.
    func learnsFrom(_ sources: MemorySources?) -> String? {
        var names: [String] = []
        for account in sources?.accounts ?? [] where account.learns && !names.contains(account.serviceName) { names.append(account.serviceName) }
        names += MemoryMacSource.allCases.filter { macSources?[$0]?.on == true }.map(\.name)
        if sources?.links.isEmpty == false { names.append("public links") }
        return names.isEmpty ? nil : names.joined(separator: ", ")
    }
}
