import Foundation

struct BackendCard: Decodable, Sendable {
    struct Identity: Decodable, Sendable {
        let status: String
        let accountLabel: String?
        let detail: String?
    }
    struct Advisory: Decodable, Sendable {
        let updateCommand: String?
        let latestVersion: String?
        let updateAvailable: Bool
        let detail: String
    }
    struct Model: Decodable, Sendable { let modelId: String }
    struct ReadFailure: Decodable, Sendable { let failedAt: String }
    let backendKey: String
    var machineAgentName: String? = nil
    let installed: Bool
    let version: String?
    let identity: Identity?
    let availableModels: [Model]
    let updateAdvisory: Advisory?
    let diagnoses: [String]
    var readAt: String? = nil
    var refreshFailure: ReadFailure? = nil
    var canSignIn: Bool? = nil
    var canInstall: Bool? = nil
    var installNote: String? = nil
    /// Only a refreshed read asks the machine.
    var installFailure: String? = nil
    var pendingUpdate: BackendUpdate? = nil
    var readiness: BackendReadiness? = nil
    var accounts: [Account]? = nil
    /// One account's part of the card.
    struct Account: Decodable, Sendable {
        let accountId: String
        var identity: Identity? = nil
        var readiness: BackendReadiness? = nil
        var availableModels: [Model]? = nil
        var cachedUsage: TicketBackend.Account.Usage? = nil
    }

    /// The card as one account sees it. A machine that never read the account is signed out of it.
    func card(for account: AgentAccounts.Account) -> BackendCard {
        guard let part = accounts?.first(where: { $0.accountId == account.accountId }) else { return account.isFirst ? self : signedOut }
        return with(identity: part.identity, readiness: part.readiness, models: part.availableModels ?? [])
    }
    private var signedOut: BackendCard { with(identity: Identity(status: "unauthenticated", accountLabel: nil, detail: nil), readiness: nil, models: []) }
    private func with(identity: Identity?, readiness: BackendReadiness?, models: [Model]) -> BackendCard {
        BackendCard(backendKey: backendKey, machineAgentName: machineAgentName, installed: installed, version: version, identity: identity,
                    availableModels: models, updateAdvisory: updateAdvisory, diagnoses: diagnoses, readAt: readAt, refreshFailure: refreshFailure,
                    canSignIn: canSignIn, canInstall: canInstall, installNote: installNote, installFailure: installFailure,
                    pendingUpdate: pendingUpdate, readiness: readiness, accounts: accounts)
    }
}
struct BackendCards: Decodable, Sendable { let backends: [BackendCard] }

struct BackendUpdate: Decodable, Sendable, Equatable {
    let outcome: String
    var updateId: String? = nil
    var workers: Int? = nil
    let detail: String
    var outputTail: String? = nil
}

// MARK: - The words of a row, from web/src/lib/settings/statusText.ts and backendCardLine.ts

enum BackendWords {
    static func status(_ card: BackendCard?, checksForUpdates: Bool, refreshing: Bool, checkFailed: Bool, now: Date = .now) -> String {
        if card?.readiness?.models.loading == true { return "Loading models…" }
        var parts = [card?.machineAgentName.map { $0 + " " + (card?.version ?? "Installed") }
            ?? card?.version ?? (card?.installed == false ? "Not installed" : "Unknown")]
        if refreshing { parts.append("Checking…") }
        else if let card, card.installed, checksForUpdates || card.updateAdvisory != nil {
            let advisory = card.updateAdvisory
            var status = "Latest version unavailable."
            if !checkFailed, let latest = advisory?.latestVersion { status = advisory?.updateAvailable == true ? latest + " available" : "Up to date" }
            if advisory?.updateCommand == nil {
                status += (status.hasSuffix(".") ? " " : ". ") + (advisory?.detail ?? "This installation needs a manual update.")
            }
            parts.append(status)
        }
        if let readAt = card?.readAt { parts.append("Read at " + readTime(readAt, now: now)) }
        return parts.dropFirst().reduce(parts[0]) { $0 + ($0.hasSuffix(".") ? " " : ", ") + $1 }
    }

    static func readFailure(_ label: String, machine: String, readAt: String?, now: Date = .now) -> String {
        "\(label) on \(machine) could not be read just now. " + (readAt.map { "Showing the reading from \(readTime($0, now: now))." } ?? "No reading yet.")
    }

    static func readTime(_ value: String, now: Date) -> String {
        RegularStaffUpdateStatus.timestamp(value).map { AgeText.moment($0, now: now) } ?? value
    }

    static func logins(_ machines: [(name: String, available: Bool, card: BackendCard?)], several: Bool = false, shownLogin: String? = nil) -> String? {
        guard machines.contains(where: { $0.card?.installed == true }) else { return nil }
        var groups: [(text: String, names: [String])] = []
        for machine in machines {
            let text: String
            if !machine.available { text = "away" }
            else if let card = machine.card, card.installed {
                switch card.login {
                case .in(let account): text = account == shownLogin ? "Signed in" : account.map { "Signed in as " + $0 } ?? "Signed in"
                case .out: text = "Signed out"
                case .unconfirmed: text = "Sign-in not confirmed"
                case .unknown: continue
                }
            } else { continue }
            if let index = groups.firstIndex(where: { $0.text == text }) { groups[index].names.append(machine.name) }
            else { groups.append((text, [machine.name])) }
        }
        guard !groups.isEmpty else { return nil }
        if several, groups.count == 1, groups[0].text == "Signed out" { return "Not signed in" }
        return groups.map { text, names in
            text == "away" ? "\(SavedSchedule.list(names)) \(names.count > 1 ? "are" : "is") away" : "\(text) on \(SavedSchedule.list(names))"
        }.joined(separator: ". ")
    }
}

// MARK: - Sign-in rules, from web/src/lib/conversation/backendSignIn.ts

extension BackendCard {
    enum Login: Equatable { case `in`(String?), out, unconfirmed, unknown }

    /// A login that Regular Staff cannot confirm has a reason, and a new sign-in fixes it.
    var login: Login {
        guard let readiness else { return loginWithoutReadiness }
        return switch readiness.login.state {
        case "signed_in": .in(identity?.accountLabel)
        case "signed_out": .out
        case "unconfirmed": .unconfirmed
        default: .unknown
        }
    }
    var canBeSignedIn: Bool { canSignIn == true && installed }
    var canBeInstalled: Bool { canSignIn == true && canInstall == true && !installed }
}

/// One row of Backends: a program, or one of its accounts while it has several.
struct BackendRow: Identifiable {
    let backend: String
    let label: String
    let checksForUpdates: Bool
    /// Nil on a home that does not know accounts.
    var account: AgentAccounts.Account?
    /// Names show only while the program has several accounts.
    var several = false

    var id: String { several ? PickerRow.id(backend, account: account?.accountId) : backend }
    var isFirst: Bool { account?.isFirst ?? true }
    /// The account in a request. The first one goes without a name, as before accounts.
    var requestAccount: String? { isFirst ? nil : account?.accountId }
    var name: String? { several ? account?.name : nil }
    /// In a sentence, and for VoiceOver.
    var fullLabel: String { name.map { "\(label) \($0)" } ?? label }
    /// In a sheet title, where the long form does not fit.
    var title: String { name ?? label }
}

// MARK: - A home without `readiness`. Delete this part when no such home remains.

extension TicketBackendCatalog {
    /// The saved agent always shows. Settings is where an agent gets installed. A program with
    /// several accounts gives one card for each of them. A Worker type has no account of its own.
    func pickerChoices(saved: String? = nil, byAccount: Bool = true, worker: Bool = true, drivers: DriverCatalog? = nil) -> [TicketBackend] {
        let programs = backends.filter { card in
            if !worker {
                guard let drivers, drivers.driver(card.backendKey)?.workerOnly != true else { return false }
            }
            return card.readiness != nil ? card.installed || card.readiness?.models.loading == true || card.id == saved.map(PickerRow.program)
                : card.installed
                    && card.identity?.status != "unauthenticated"
                    && card.availableModels.contains(where: \.enabled)
        }
        return byAccount ? programs.flatMap(\.accountCards) : programs
    }
}

extension BackendCard {
    /// An agent whose card names no account counts as signed in while its model list is clean.
    var loginWithoutReadiness: Login {
        switch identity?.status {
        case "authenticated": .in(identity?.accountLabel)
        case "unauthenticated": .out
        case "unknown": identity?.detail?.isEmpty == false ? .unconfirmed : .unknown
        default: !availableModels.isEmpty && diagnoses.isEmpty ? .in(nil) : .unknown
        }
    }
}

// MARK: - The notes of a model picker, from web/src/lib/conversation/modelPicker.ts

extension TicketBackend {
    /// A menu entry: the name, and for an agent that cannot be picked the home's reason without the name again.
    func menuTitle(drivers: DriverCatalog?, machine: String = "this machine") -> String {
        let name = label(in: drivers)
        if let account { return "\(name) \(account.name)" + (accountDetail(machine: machine).map { ", " + $0 } ?? "") }
        guard !selectable, var reason = readiness?.reason else { return name }
        if let repeated = ["\(name) is ", "\(name) "].first(where: reason.hasPrefix) { reason.removeFirst(repeated.count) }
        if reason.hasSuffix(".") { reason.removeLast() }
        return "\(name), \(reason)"
    }

    /// What the model list of an agent that can be picked lacks.
    func modelNote(drivers: DriverCatalog?, now: Date = .now) -> String? {
        guard selectable else { return nil }
        if let models = readiness?.models, let reason = models.reason {
            guard models.stale, let read = models.lastGoodAt else { return reason }
            return "\(reason) Showing the reading from \(BackendWords.readTime(read, now: now))."
        }
        guard ["levels_missing", "model_refused"].contains(modelRead), !choices.isEmpty else { return nil }
        return "\(label(in: drivers)) could not read every model."
    }
}

struct BackendMachine: Identifiable, Sendable {
    var id: String { machineID }
    let machineID: String
    let name: String
    let available: Bool
    let card: BackendCard
}

enum BackendSignInAction: String, Sendable { case signIn, signOut, switchAccount }

struct BackendRowActions {
    enum Item: Equatable { case signInElsewhere, switchAccount, signOut, signInAgain }
    let needSignIn: Set<String>
    let notSignedOut: Set<String>
    let missing: Set<String>
    let nowhere: Bool
    let menu: [Item]

    init(_ machines: [BackendMachine], signsOut: Bool, chosen: String? = nil) {
        let missing = Set(machines.filter { $0.available && !$0.card.installed }.map(\.machineID))
        self.missing = missing
        nowhere = !missing.isEmpty && !machines.contains { $0.card.installed }
        if nowhere {
            if let chosen, missing.contains(chosen) { needSignIn = [chosen] } else { needSignIn = missing }
            notSignedOut = []; menu = []
            return
        }
        let available = machines.filter { $0.available && $0.card.installed }
        needSignIn = Set(available.filter { [.out, .unconfirmed].contains($0.card.login) }.map(\.machineID))
        notSignedOut = Set(available.filter { $0.card.login != .out }.map(\.machineID))
        menu = (missing.isEmpty ? [] : [.signInElsewhere]) + (notSignedOut.isEmpty ? [] : signsOut ? [.switchAccount, .signOut] : [.signInAgain])
    }
}


struct BackendSignIn: Decodable, Sendable, Equatable {
    let sessionId: String
    var state: String
    var verificationUrl: String?
    var userCode: String?
    var detail: String?
    let accountLabel: String?
    var paste: String? = nil

    var isPending: Bool { state == "pending" || state == "awaiting_return_url" }
    var outcome: String {
        if state == "confirmed" { return accountLabel.map { "Signed in as \($0)." } ?? "Signed in." }
        return detail ?? (state == "unconfirmed" ? "The backend reported a sign-in and Regular Staff could not confirm a usable credential." : "The sign-in ended.")
    }
}

extension APIClient {
    private struct SignInAnswer: Decodable, Sendable { let signIn: BackendSignIn? }

    /// Nothing of a request or an answer goes into an error, because it can hold a code.
    private func backendData(_ path: String, machineID: String, query: [URLQueryItem] = [], method: String = "GET",
                             body: [String: String]? = nil, timeout: TimeInterval = RequestLimits.standard) async throws -> Data {
        var request = try self.request(url("/api/conversation/backends" + path, query: query + [.init(name: "machine_id", value: machineID)]))
        request.httpMethod = method
        request.timeoutInterval = timeout
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        let (data, response) = try await self.data(for: request)
        do { try Self.validate(response, data: data) }
        catch let error as APIError {
            if error.homeDidNotAnswer { throw error }
            // The home stopped waiting for the machine, which can still run the request.
            if error.status == 504, method != "GET" { throw UnconfirmedAction() }
            guard let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any], let detail = answer["detail"] as? String else { throw error }
            throw APIError(status: error.status, message: detail)
        }
        return data
    }

    func backendCards(machineID: String, refresh: Bool) async throws -> [BackendCard] {
        let data = try await backendData("", machineID: machineID, query: refresh ? [.init(name: "refresh", value: "true")] : [])
        return try Self.decoder().decode(BackendCards.self, from: data).backends
    }
    func updateBackend(_ key: String, machineID: String) async throws -> BackendUpdate {
        try Self.decoder().decode(BackendUpdate.self, from: await backendData("/\(key)/update", machineID: machineID, method: "POST", timeout: RequestLimits.backendUpdate))
    }
    func queuedBackendUpdate(_ key: String, machineID: String, updateID: String, cancel: Bool) async throws -> BackendUpdate {
        let data = try await backendData("/\(key)/update/\(updateID)", machineID: machineID, method: cancel ? "DELETE" : "GET", timeout: RequestLimits.backendOperation)
        return try Self.decoder().decode(BackendUpdate.self, from: data)
    }
    /// Asked again with the same number, the machine says how that install goes.
    func installBackend(_ key: String, machineID: String, installID: String) async throws -> BackendUpdate {
        let data = try await backendData("/\(key)/install", machineID: machineID, method: "POST", body: ["install_id": installID], timeout: RequestLimits.backendOperation)
        return try Self.decoder().decode(BackendUpdate.self, from: data)
    }
    /// Without an account, the home takes the first one.
    private static func account(_ id: String?) -> [URLQueryItem] { id.map { [.init(name: "account_id", value: $0)] } ?? [] }
    func startBackendSignIn(_ key: String, account: String? = nil, machineID: String) async throws -> BackendSignIn {
        let data = try await backendData("/\(key)/sign-in", machineID: machineID, query: Self.account(account), method: "POST", timeout: RequestLimits.extended)
        guard let signIn = try Self.decoder().decode(SignInAnswer.self, from: data).signIn else { throw URLError(.badServerResponse) }
        return signIn
    }
    func backendSignIn(_ key: String, account: String? = nil, machineID: String) async throws -> BackendSignIn? {
        try Self.decoder().decode(SignInAnswer.self, from: await backendData("/\(key)/sign-in", machineID: machineID, query: Self.account(account))).signIn
    }
    func cancelBackendSignIn(_ key: String, account: String? = nil, machineID: String, session: String) async throws -> BackendSignIn? {
        try Self.decoder().decode(SignInAnswer.self, from: await backendData("/\(key)/sign-in/\(session)", machineID: machineID, query: Self.account(account), method: "DELETE")).signIn
    }
    func answerBackendSignIn(_ key: String, account: String? = nil, machineID: String, session: String, text: String) async throws -> BackendSignIn? {
        let data = try await backendData("/\(key)/sign-in/\(session)/return-url", machineID: machineID, query: Self.account(account), method: "POST", body: ["return_url": text], timeout: RequestLimits.extended)
        return try Self.decoder().decode(SignInAnswer.self, from: data).signIn
    }
    func signOutBackend(_ key: String, account: String? = nil, machineID: String) async throws {
        _ = try await backendData("/\(key)/sign-in", machineID: machineID, query: Self.account(account), method: "DELETE", timeout: RequestLimits.extended)
    }
}
