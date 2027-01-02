import Foundation

/// The home names the agents that offer "Add account". This launch argument shows it for each other
/// agent that can keep several logins apart. Tests and pictures use it.
enum AddAccountSwitch {
    static let argument = "--show-add-account"
    static let isOn = ProcessInfo.processInfo.arguments.contains(argument)
}

/// A person's accounts of each agent program. An older home has no such list, and then no screen
/// names an account.
struct AgentAccounts: Decodable, Sendable {
    struct Account: Decodable, Sendable, Equatable, Identifiable {
        let accountId: String
        let program: String
        let name: String
        let isDefault: Bool
        var id: String { accountId }
        /// The login that the program had before accounts. Its ID is the program's own key.
        var isFirst: Bool { accountId == program }
    }
    struct Removed: Decodable, Sendable, Equatable { let accountId: String; let program: String; let name: String }
    /// A removal that could not finish as planned. The home writes the text.
    struct RemovalNotice: Decodable, Sendable, Equatable, Identifiable {
        let noticeId: String
        let program: String
        let accountName: String
        let machineName: String
        let text: String
        var id: String { noticeId }
    }
    let accounts: [Account]
    var removedAccounts: [Removed]? = nil
    var removalNotices: [RemovalNotice]? = nil

    /// A removed machine has no page of its own, so its notices show on the page of each machine.
    func notices(on machine: String, machines: [String]) -> [RemovalNotice] {
        (removalNotices ?? []).filter { $0.machineName == machine || !machines.contains($0.machineName) }
    }
    func of(_ program: String) -> [Account] { accounts.filter { $0.program == program } }
    func several(_ program: String) -> Bool { of(program).count > 1 }

    func removedName(_ id: String?) -> String? { id.flatMap { id in removedAccounts?.first { $0.accountId == id }?.name } }

    /// The name that a screen shows. Nil in `id` is a choice that names no account, so the default
    /// runs. A removed account keeps its name, also when one account is left.
    func shownName(_ id: String?, of program: String) -> String? {
        if let removed = removedName(id) { return removed }
        guard several(program) else { return nil }
        return of(program).first { id == nil ? $0.isDefault : $0.accountId == id }?.name
    }

    /// What Undo saves: the account of the open conversation. A default or removed one saves none, so the default runs.
    func accountToRestore(_ present: String?) -> String? { accounts.first { $0.accountId == present && !$0.isDefault }?.accountId }

    static let nameLimit = 24
    /// The server's rule for a name, as a person types it.
    static func typed(_ text: String) -> String {
        String(text.filter { $0.isLetter || $0.isNumber || $0 == " " || $0 == "-" }.prefix(nameLimit))
    }
    static func email(_ login: String?, under names: [String]) -> String? {
        guard let login, login.contains("@"), !names.isEmpty,
              !names.contains(where: { trimmed($0).lowercased() == login.lowercased() }) else { return nil }
        return login
    }

    static func trimmed(_ name: String) -> String { name.trimmingCharacters(in: .whitespaces) }
    func isTaken(_ name: String, in program: String, except id: String? = nil) -> Bool {
        of(program).contains { $0.accountId != id && $0.name.lowercased() == Self.trimmed(name).lowercased() }
    }
}

/// What a removal does, from `GET /api/agent-accounts/ID/use`.
struct AccountUse: Decodable, Sendable {
    struct Named: Decodable, Sendable { let title: String }
    struct Choice: Decodable, Sendable, Equatable, Identifiable { let accountId: String; let name: String; var id: String { accountId } }
    let runningAgents: [Named]
    let managers: [Named]
    let openTicketCount: Int
    let reviewingAgentCount: Int
    /// Empty if the account is not the default. A person chooses only when there is more than one.
    let newDefaultChoices: [Choice]
    var canSignOut: Bool? = nil
    /// Older homes omit it.
    var signOutWarning: String? = nil
    /// Older homes omit it.
    var scheduleCount: Int? = nil

    var needsChoice: Bool { newDefaultChoices.count > 1 }
    var stops: (bold: String, names: String)? {
        guard !runningAgents.isEmpty else { return nil }
        let count = runningAgents.count
        return (count == 1 ? "Its running agent stops at once:" : "Its \(count) running agents stop at once:", Self.list(runningAgents.map(\.title)) + ".")
    }
    var lines: [String] {
        var named = managers.map(\.title)
        if openTicketCount > 0 { named.append(openTicketCount == 1 ? "1 task" : "\(openTicketCount) tasks") }
        let schedules = scheduleCount ?? 0
        if schedules > 0 { named.append(schedules == 1 ? "1 schedule" : "\(schedules) schedules") }
        if reviewingAgentCount > 0 { named.append(reviewingAgentCount == 1 ? "1 reviewing agent" : "\(reviewingAgentCount) reviewing agents") }
        let several = named.count > 1 || (managers.isEmpty && openTicketCount + schedules + reviewingAgentCount > 1)
        var lines = named.isEmpty ? [] : ["\(Self.list(named)) \(several ? "use" : "uses") this account and cannot start until you choose another."]
        lines.append("Old conversations stay readable. Their text stays on the machine.")
        lines.append("Its login and settings are deleted." + (canSignOut == false ? " The provider can still list the login." : "") + (signOutWarning.map { " " + $0 } ?? ""))
        return lines
    }
    private static func list(_ names: [String]) -> String {
        names.count < 2 ? names.first ?? "" : names.dropLast().joined(separator: ", ") + " and " + names[names.count - 1]
    }
}

enum AgentAccountResources {
    static let list = ResourceRegistration<AgentAccounts>(key: "/api/agent-accounts", versioned: false, signalRefreshInterval: ResourceLimits.fallbackSeconds)
}

extension APIClient {
    func agentAccounts() async throws -> AgentAccounts { try await get(AgentAccountResources.list.key) }
    func accountUse(_ id: String) async throws -> AccountUse { try await get("/api/agent-accounts/\(id)/use") }

    func addAccount(_ program: String, name: String, presentName: String?) async throws {
        var body = ["program": program, "name": name]
        body["present_name"] = presentName
        try await accountWrite("", body: body)
    }
    func renameAccount(_ id: String, name: String) async throws {
        try await accountWrite("/\(id)", method: "PATCH", body: ["name": name])
    }
    func makeDefaultAccount(_ id: String) async throws {
        try await accountWrite("/\(id)", method: "PATCH", body: ["is_default": true])
    }
    /// A second call for a removed account changes nothing and succeeds.
    func removeAccount(_ id: String, newDefault: String?) async throws {
        try await accountWrite("/\(id)/remove", body: newDefault.map { ["new_default": $0] } ?? [:])
    }
    func closeRemovalNotice(_ id: String) async throws {
        try await accountWrite("/removal-notices/\(id)/close", body: [String: String]())
    }

    /// The choice for the next conversation of a Manager or The Boss. The present one keeps its account.
    func saveNextConversation(_ choice: EmployeeConfiguration, for managerID: String) async throws {
        var body: [String: String?] = ["employee_backend": choice.employeeBackend, "employee_launch_model": choice.employeeLaunchModel]
        body["employee_launch_reasoning_effort"] = .some(choice.employeeLaunchReasoningEffort)
        // Null follows the default account. Without the field, the home keeps the saved one.
        body["employee_account_id"] = .some(choice.employeeAccountId)
        var request = try self.request(try url("/api/managers/\(managerID)/launch-defaults"))
        request.httpMethod = "PUT"
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }

    private func accountWrite<Body: Encodable>(_ path: String, method: String = "POST", body: Body) async throws {
        var request = try self.request(try url(AgentAccountResources.list.key + path))
        request.httpMethod = method
        request.timeoutInterval = RequestLimits.standard
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try JSONEncoder().encode(body)
        let (data, response) = try await self.data(for: request)
        try Self.validate(response, data: data)
    }
}

// MARK: - The rows of a model picker

/// The ID of one row: the program, or `PROGRAM@ACCOUNT` while the program has several accounts.
/// The ID of an agent Reviewer starts with the same text.
enum PickerRow {
    static func id(_ program: String, account: String?) -> String { account.map { program + "@" + $0 } ?? program }
    static func program(_ row: String) -> String { String(row.prefix { $0 != "@" }) }
    static func account(_ row: String) -> String? {
        row.firstIndex(of: "@").map { String(row[row.index(after: $0)...]) }
    }
}

extension TicketBackend {
    /// One account's part of a program's card on a machine.
    struct Account: Decodable, Sendable {
        /// The windows of the allowance, as on the Usage page.
        struct Usage: Decodable, Sendable { let windows: [Window] }
        struct Window: Decodable, Sendable { let usedPercent: Double; let remainingPercent: Int?; let resetsAt: String? }
        let accountId: String
        let name: String
        let isDefault: Bool
        var identity: Identity? = nil
        var readiness: BackendReadiness? = nil
        var availableModels: [Model]? = nil
        var reasoningEffortOptions: [String]? = nil
        var defaultModelId: String? = nil
        var defaultReasoningEffort: String? = nil
        var cachedUsage: Usage? = nil
    }

    /// The program's card as one account sees it.
    func card(for account: Account) -> TicketBackend {
        TicketBackend(backendKey: backendKey, identity: account.identity, installed: installed,
                      availableModels: account.availableModels ?? availableModels, reasoningEffortOptions: account.reasoningEffortOptions ?? reasoningEffortOptions,
                      defaultModelId: account.defaultModelId ?? defaultModelId, defaultReasoningEffort: account.defaultReasoningEffort ?? defaultReasoningEffort,
                      reportsAllowanceUsage: reportsAllowanceUsage, readiness: account.readiness ?? readiness, modelRead: modelRead,
                      accounts: accounts, account: account)
    }

    /// One card for each account while the program has several.
    var accountCards: [TicketBackend] {
        guard let accounts, accounts.count > 1 else { return [self] }
        return accounts.map(card(for:))
    }

    /// The account that a save names. Nil keeps a choice without an account, so the default runs.
    func accountToSave(replacing saved: String?, of program: String, in known: AgentAccounts?) -> String? {
        guard program == backendKey else { return account?.accountId }
        if let account { return saved == nil && account.isDefault ? nil : account.accountId }
        // With one account left, a choice of a removed one moves to the first, which nobody can remove.
        return known?.removedName(saved) == nil ? saved : backendKey
    }

    /// The account a message names. Nil lets the home keep the saved one, or take the
    /// first one on a cloud computer, whose cards show no account.
    func accountToSend(replacing saved: String?, of program: String, in known: AgentAccounts?) -> String? {
        account == nil && known?.removedName(saved) == nil ? nil : accountToSave(replacing: saved, of: program, in: known)
    }

    var signInEmail: String? {
        guard let account, selectable else { return nil }
        return AgentAccounts.email(account.identity?.accountLabel, under: [account.name])
    }

    /// Why this account cannot be chosen, below its name.
    func accountRefusal(machine: String) -> String? {
        guard !selectable else { return nil }
        guard readiness?.login.state != "signed_out" else { return "Not signed in on \(machine)" }
        return readiness?.reason ?? "Not signed in on \(machine)"
    }
}

extension TicketBackendCatalog {
    /// The row of a saved choice. A removed account gets a row ID that no row has.
    func row(_ program: String, account: String?, in known: AgentAccounts?) -> String {
        let accounts = backends.first { $0.backendKey == program }?.accounts ?? []
        if accounts.count > 1 { return PickerRow.id(program, account: account ?? accounts.first(where: \.isDefault)?.accountId) }
        return PickerRow.id(program, account: known?.removedName(account) == nil ? nil : account)
    }
    /// The card of a saved choice. Nil when this machine has none for it.
    func card(_ program: String, account: String?, in known: AgentAccounts?) -> TicketBackend? {
        let row = row(program, account: account, in: known)
        return backends.first { $0.backendKey == program }?.accountCards.first { $0.id == row }
    }

    /// Where the model sheet starts before there is a conversation. `chosen` is an earlier pick of
    /// this new conversation. An account that is chosen or saved stays, also when it cannot be used.
    func newConversationStart(chosen: EmployeeConfiguration?, saved: EmployeeConfiguration?, standard: String?,
                              known: AgentAccounts?, cards: [TicketBackend]) -> ModelChoice {
        let choice = chosen ?? (saved?.employeeAccountId == nil ? nil : saved)
        let program = choice?.employeeBackend ?? standard
        let account = choice?.employeeAccountId ?? (saved?.employeeBackend == program ? saved?.employeeAccountId : nil)
        let current = program.map { row($0, account: account, in: known) }
        let card = cards.first { $0.id == current && (choice != nil || $0.selectable) } ?? (account == nil ? cards.first(where: \.selectable) : nil)
        let same = choice != nil && (card == nil || card?.backendKey == program)
        return ModelChoice(backend: card?.id ?? (account == nil ? nil : current) ?? "", model: (same ? choice?.employeeLaunchModel : nil) ?? "",
                           effort: (same ? choice?.employeeLaunchReasoningEffort : nil) ?? card?.defaultReasoningEffort ?? "")
    }
}

/// The account choice above "Restart and retry".
struct RestartAccount {
    let cards: [TicketBackend]
    private let program: String
    private let present: String?
    /// The task cannot start again on its account, so nothing is selected until a person chooses.
    let mustChoose: Bool

    init(program: String, saved: String?, reason: String, catalog: TicketBackendCatalog?, known: AgentAccounts?) {
        self.program = program
        cards = catalog?.backends.first { $0.backendKey == program }?.accountCards ?? []
        present = catalog?.row(program, account: saved, in: known)
        if let saved {
            let ids = cards.map { $0.account?.accountId ?? $0.backendKey }
            mustChoose = known?.removedName(saved) != nil || (!ids.isEmpty && !ids.contains(saved))
        } else {
            // The task ran on the default account, and that one is removed.
            mustChoose = reason.hasPrefix("could not start (account_removed)")
        }
    }

    func card(_ picked: String?) -> TicketBackend? {
        let row = picked ?? (mustChoose ? nil : present)
        return cards.first { $0.id == row }
    }
    /// Nil restarts on the saved choice.
    func choice(_ picked: String?, model: String?, effort: String?) -> EmployeeConfiguration? {
        guard let card = card(picked), mustChoose || card.id != present else { return nil }
        return EmployeeConfiguration(employeeBackend: program, employeeLaunchModel: model ?? card.defaultModelId ?? card.availableModels.first(where: \.enabled)?.modelId,
                                     employeeLaunchReasoningEffort: effort, employeeAccountId: card.account?.accountId ?? card.backendKey)
    }
}

// MARK: - The next conversation

extension ConversationOwner {
    /// A Manager and The Boss can save defaults for programs without in-chat switching.
    var savesNextAccount: Bool { if case .ticket = self { false } else { true } }
    var launchDefaultsID: String? {
        switch self { case .chief: "chief"; case .manager(let id): id; case .ticket: nil }
    }
}

/// What the line above the message box says about the accounts of a conversation.
struct SavedAccountNote: Equatable {
    let text: String
    /// Another account waits for the next conversation.
    let hasNext: Bool

    /// `present` is the account of the open conversation. Without one, `saved` starts the next.
    /// `chosen` says that a person already took another account or program for it.
    init?(accounts: AgentAccounts?, owner: ConversationOwner, program: String?, hasConversation: Bool, present: String?, saved: EmployeeConfiguration?, chosen: Bool,
          switchingFrom: String? = nil, running: Bool = false) {
        guard let accounts else { return nil }
        guard hasConversation else {
            guard !chosen, let removed = accounts.removedName(saved?.employeeAccountId) else { return nil }
            text = Self.removed(removed); hasNext = false
            return
        }
        guard let present else { return nil }
        let removed = accounts.removedName(present)
        if let switchingFrom {
            hasNext = false
            if let removed { text = Self.removed(removed); return }
            guard present != switchingFrom, let program else { return nil }
            let label = accounts.shownName(present, of: program) ?? "the selected account"
            text = running ? "The next message will use \(label) after this turn ends." : "The next message will use \(label)."
            return
        }
        guard owner.savesNextAccount else { return nil }
        if let saved, saved.employeeBackend == program, let next = saved.employeeAccountId, next != present, accounts.removedName(next) == nil,
           let name = accounts.of(saved.employeeBackend).first(where: { $0.accountId == next })?.name {
            let stays = accounts.of(saved.employeeBackend).first { $0.accountId == present }?.name
            text = (removed == nil ? stays.map { "This conversation stays on \($0). " } ?? "" : "") + "The next one uses \(name)."
            hasNext = true
            return
        }
        guard let removed else { return nil }
        text = Self.removed(removed); hasNext = false
    }
    private static func removed(_ name: String) -> String { "The account \"\(name)\" was removed. Choose another one in the model menu." }
}
