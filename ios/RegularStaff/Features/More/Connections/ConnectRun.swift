import Foundation

/// What the person connects: a service of the list, or an address of their own.
struct ConnectRequest: Identifiable, Sendable, Equatable {
    /// Nil for "Something else".
    let service: String?
    let name: String
    /// The account that signs in again.
    var account: ConnectionAccount?
    var ways: [String] = []
    /// The page that asks cannot use an account with a pasted key.
    var withoutKey = false
    /// What the page of the memory waits for on the Mac.
    var source = MemoryMacSource.imessage
    var id: String { (service ?? "mcp") + "|" + (account?.accountId ?? "") + "|" + source.id }
    var isMessages: Bool { service == "imessage" }
    var title: String { service == nil ? "Something else" : name }

    static let address = ConnectRequest(service: nil, name: "the service")
    static func new(_ service: ConnectionService) -> ConnectRequest {
        .init(service: service.service, name: service.name, ways: service.ways)
    }
    static func again(_ account: ConnectionAccount, in service: ConnectionService?) -> ConnectRequest {
        .init(service: account.service, name: account.serviceName, account: account, ways: service?.ways ?? [])
    }
}

/// The step and the ID of a Google setup outlive the app. The secret is never stored.
struct GoogleSetupDraft: Codable, Equatable {
    var step = 0
    var values: [String: String] = [:]

    static func key(server: String, service: String) -> String { "connections.setup.\(server).\(service)" }
    static func read(_ key: String, in defaults: UserDefaults) -> GoogleSetupDraft? {
        defaults.data(forKey: key).flatMap { try? JSONDecoder().decode(Self.self, from: $0) }
    }
    func save(_ key: String, in defaults: UserDefaults) { defaults.set(try? JSONEncoder().encode(self), forKey: key) }
}

/// One sheet, from the first press to "Done".
@MainActor @Observable final class ConnectRun {
    enum Way: Equatable { case signIn, key, google, ownSetup, address, github }
    enum Phase: Equatable { case loading, form, code, opening, signingIn, checking, done }
    enum WindowEnd: Equatable { case returned, closed, failed }
    struct Home: Sendable {
        /// The ways of a service, for a card that opened before the list of services was here.
        var ways: @MainActor @Sendable (String) async throws -> [String] = { _ in [] }
        var setup: @Sendable (String) async throws -> ConnectionSetup
        var start: @Sendable (ConnectionSignInBody) async throws -> ConnectionSignIn
        var result: @Sendable (String) async throws -> ConnectionSignInResult
        var saveKey: @Sendable (ConnectionKeyBody) async throws -> ConnectionAccount
        var pause: @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(1)) }
        var codePause: @Sendable () async -> Void = { try? await Task.sleep(for: .seconds(2)) }

        init(_ client: APIClient, ways: @escaping @MainActor @Sendable (String) async throws -> [String]) {
            self.ways = ways
            setup = { try await client.connectionSetup($0) }
            start = { try await client.startConnectionSignIn($0) }
            result = { try await client.connectionSignIn($0) }
            saveKey = { try await client.connectWithKey($0) }
        }
        init(setup: @escaping @Sendable (String) async throws -> ConnectionSetup,
             start: @escaping @Sendable (ConnectionSignInBody) async throws -> ConnectionSignIn,
             result: @escaping @Sendable (String) async throws -> ConnectionSignInResult,
             saveKey: @escaping @Sendable (ConnectionKeyBody) async throws -> ConnectionAccount) {
            self.setup = setup; self.start = start; self.result = result; self.saveKey = saveKey; pause = {}; codePause = {}
        }
    }
    static let notApproved = "You did not approve. Nothing changed."
    static let outOfTime = "The sign-in ran out of time."
    static let notFinished = "The service did not finish the sign-in."
    /// The same words as on the web.
    static let otherAccountTitle = "A different account is connected"
    static func otherAccountLine(connected: String?, stopped: String?) -> String {
        "\(connected ?? "Another account") is connected now. \(stopped ?? "The first one") still needs a sign-in."
    }

    private(set) var request: ConnectRequest
    private(set) var way: Way
    private(set) var phase = Phase.form
    /// The person signed in with a different account, so the account that stopped still needs its sign-in.
    private(set) var otherAccount: String?
    private(set) var connectedAccount: String?
    private(set) var problem: String?
    private(set) var setup: ConnectionSetup?
    private(set) var setupFailure: String?
    private(set) var step = 0
    /// The person types this code on the page of GitHub.
    private(set) var code: (text: String, page: URL)?
    /// Each new code starts the wait again.
    private(set) var codeTurn = 0
    /// Another Google account needs its own setup, although a setup is there.
    private(set) var makesNewSetup = false
    var client: [String: String] = [:] { didSet { if client != oldValue { saveDraft() } } }
    var key: [String: String] = [:]
    var address = ""
    private let home: Home
    private let defaults: UserDefaults
    private let draftKey: String

    init(_ request: ConnectRequest, server: String, home: Home, defaults: UserDefaults = .standard) {
        self.request = request; self.home = home; self.defaults = defaults
        draftKey = GoogleSetupDraft.key(server: server, service: request.service ?? "")
        way = Self.ways(request).first ?? .key
        choose()
    }
    private var needsWays: Bool { !isAddress && request.ways.isEmpty }
    private func choose() {
        way = Self.ways(request).first ?? .key
        if needsWays || [.key, .google, .ownSetup, .github].contains(way) { phase = .loading }
        if way == .google, let draft = GoogleSetupDraft.read(draftKey, in: defaults) { step = draft.step; client = draft.values }
    }

    /// The ways that the sheet can offer, the best one first. A stopped account keeps its own way.
    static func ways(_ request: ConnectRequest) -> [Way] {
        guard request.service != nil else { return [.address, .key] }
        let listed: [Way] = request.ways.compactMap {
            switch $0 {
            case "sign_in": .signIn
            case "key": .key
            case "google": .google
            case "service_setup": .ownSetup
            case "github": .github
            default: nil
            }
        }.filter { !request.withoutKey || $0 != .key }
        guard let account = request.account else { return listed }
        let own: Way = request.withoutKey || ["oauth2", "short_code"].contains(account.authType) ? listed.first { $0 != .key } ?? .signIn : .key
        return [own] + listed.filter { $0 != own }
    }

    var otherWay: Way? {
        let ways = Self.ways(request)
        guard [.form, .loading, .code].contains(phase) else { return nil }
        return way == .key ? ways.first { $0 != .key } : ways.first { $0 == .key }
    }
    var otherWayTitle: String { way == .key ? "Use sign-in instead" : "Use a key instead" }
    func use(_ next: Way) {
        way = next; problem = nil
        if next == .github { return newCode() }
        if needsSetup { Task { await loadSetup() } } else { phase = .form }
    }

    private var isAddress: Bool { request.service == nil || request.service?.hasPrefix("mcp:") == true }
    private var needsSetup: Bool { !isAddress && setup == nil && [.key, .google, .ownSetup].contains(way) }
    func newCode() { phase = .loading; problem = nil; codeTurn += 1 }
    /// GitHub sends nobody back to the app, so the home says how it ended. The wait ends with the task of the sheet.
    func load() async {
        if needsWays, let service = request.service {
            phase = .loading; setupFailure = nil
            do { request.ways = try await home.ways(service) } catch { setupFailure = ServerActionFailure.readMessage(error); return }
            choose()
        }
        guard way == .github else { return await loadSetup() }
        code = nil; phase = .loading
        do {
            let started = try await home.start(.init(service: request.service, accountId: request.account?.accountId))
            guard isWaiting else { return }
            guard let text = started.userCode, let page = URL(string: started.signInUrl) else { throw URLError(.badServerResponse) }
            code = (text, page); phase = .code
            while true {
                await home.codePause()
                guard isWaiting else { return }
                let result = try? await home.result(started.attemptId)
                guard isWaiting else { return }
                switch result?.state {
                case "connected": return done(result?.accountId)
                case "timed_out": return fail(result?.message ?? Self.outOfTime)
                case "not_approved": return fail(Self.notApproved)
                case "failed": return fail(result?.message ?? Self.notFinished)
                // The home says itself when the time is over. If it does not answer, the sheet says it.
                case nil where Date.now.timeIntervalSince1970 >= started.expiresAt: return fail(Self.outOfTime)
                default: break
                }
            }
        } catch { if isWaiting { fail(ServerActionFailure.readMessage(error)) } }
    }
    private var isWaiting: Bool { !Task.isCancelled && way == .github }
    func loadSetup() async {
        guard needsSetup, let service = request.service else { if phase == .loading { phase = .form }; return }
        phase = .loading; setupFailure = nil
        do {
            setup = try await home.setup(service)
            // The draft has no secret, and another home can have fewer steps.
            step = min(step, lastOpenStep)
            phase = .form
        }
        catch { setupFailure = ServerActionFailure.readMessage(error) }
    }

    /// An account with a key has no setup, so it starts like a new account.
    var signsInWithOwnSetup: Bool { request.account?.authType == "oauth2" }
    /// The setups that the home can use again for this sign-in.
    var savedSetups: [ConnectionSetup.Saved] {
        guard !makesNewSetup, let setup else { return [] }
        // The list for a new account leaves out the own setup.
        if signsInWithOwnSetup, let account = request.account { return [.init(accountId: account.accountId, name: account.name)] }
        return setup.savedSetups
    }
    func makeNewSetup() { makesNewSetup = true; problem = nil }
    var showsGoogleSteps: Bool { way == .google && setup != nil && savedSetups.isEmpty }
    var steps: [ConnectionSetup.Step] { setup?.steps ?? [] }
    /// The steps after the boxes need what stands in them.
    private var lastOpenStep: Int {
        let last = max(0, steps.count - 1)
        guard let boxes = steps.firstIndex(where: \.fields), !Self.filled(client, setup?.clientFields ?? []) else { return last }
        return boxes
    }
    var canMoveOn: Bool { phase == .form && step < lastOpenStep }
    /// Why nobody can make a setup here. Then there are no steps.
    var setupProblem: String? {
        guard let setup, steps.isEmpty else { return nil }
        return setup.setupProblem ?? "Update Regular Staff on your home first. Then connect \(request.name) here."
    }
    func move(to next: Int) {
        step = min(max(0, next), lastOpenStep); problem = nil
        saveDraft()
    }
    private func saveDraft() {
        guard way == .google, showsGoogleSteps, phase != .done else { return }
        let secrets = Set(setup?.clientFields.filter(\.secret).map(\.key) ?? [])
        GoogleSetupDraft(step: step, values: client.filter { !secrets.contains($0.key) }).save(draftKey, in: defaults)
    }

    var keyFields: [ConnectionSetupField] {
        if isAddress { return [.init(key: "apiKey", label: "Key", inputType: "password", required: true, secret: true, placeholder: nil, description: nil)] }
        return keyWay?.fields ?? []
    }
    var keyWay: ConnectionSetup.KeyWay? {
        guard let ways = setup?.keyWays else { return nil }
        return ways.first { $0.authType == request.account?.authType } ?? ways.first
    }
    static func filled(_ values: [String: String], _ fields: [ConnectionSetupField]) -> Bool {
        !fields.isEmpty && fields.allSatisfy { !$0.required || !(values[$0.key] ?? "").trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }
    var mcpAddress: String? {
        let text = address.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let url = URL(string: text), ["https", "http"].contains(url.scheme), url.host != nil else { return nil }
        return text
    }
    private var needsAddress: Bool { request.service == nil }
    var canConfirm: Bool {
        guard phase == .form, !needsAddress || mcpAddress != nil else { return false }
        return switch way {
        case .key: Self.filled(key, keyFields)
        case .google, .ownSetup: !savedSetups.isEmpty || Self.filled(client, setup?.clientFields ?? [])
        case .signIn, .address, .github: true
        }
    }

    /// `open` shows the page of the service and returns when its window is gone.
    func signIn(with saved: ConnectionSetup.Saved? = nil, open: (URL) async -> WindowEnd) async {
        guard phase == .form else { return }
        phase = .opening; problem = nil
        var body = ConnectionSignInBody(service: request.service, mcpAddress: needsAddress ? mcpAddress : nil, accountId: request.account?.accountId)
        if way == .google || way == .ownSetup {
            if let saved = saved ?? savedSetups.first { body.setupOf = saved.accountId }
            else { body.client = client.compactMapValues { let text = $0.trimmingCharacters(in: .whitespacesAndNewlines); return text.isEmpty ? nil : text } }
        }
        do {
            let started = try await home.start(body)
            guard let page = URL(string: started.signInUrl) else { throw URLError(.badURL) }
            phase = .signingIn
            let end = await open(page)
            await finish(started, end)
        } catch { fail(ServerActionFailure.readMessage(error)) }
    }

    /// A closed window proves nothing: the person can have approved before, and the home can need a moment.
    private func finish(_ started: ConnectionSignIn, _ end: WindowEnd) async {
        let tries = end == .returned ? 20 : 3
        for attempt in 1...tries {
            do {
                let result = try await home.result(started.attemptId)
                switch result.state {
                case "connected": return done(result.accountId)
                case "not_approved": return fail(Self.notApproved)
                case "timed_out": return fail(Self.outOfTime)
                case "failed": return fail(Self.notFinished)
                default: break
                }
            } catch { if attempt == tries { return fail(ServerActionFailure.readMessage(error)) } }
            if attempt < tries { await home.pause() }
        }
        fail(end == .closed ? Self.notApproved : Self.notFinished)
    }

    func saveKey() async {
        guard phase == .form, canConfirm else { return }
        phase = .checking; problem = nil
        let fields = key.mapValues { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.value.isEmpty }
        do {
            let account = try await home.saveKey(.init(service: request.service, mcpAddress: needsAddress ? mcpAddress : nil, accountId: request.account?.accountId,
                                             authType: isAddress ? "api_key" : keyWay?.authType ?? "api_key", fields: fields))
            done(account.accountId)
        } catch { fail(ServerActionFailure.message(error)) }
    }

    private func done(_ account: String?) {
        if let stopped = request.account?.accountId, let account, account != stopped { otherAccount = account }
        connectedAccount = account ?? request.account?.accountId
        phase = .done; problem = nil
        key = [:]; client = [:]
        defaults.removeObject(forKey: draftKey)
    }
    private func fail(_ words: String) { phase = .form; problem = words }
}

/// Saves the permissions of one account. The screen shows a press at once.
@MainActor @Observable final class ConnectionPermissionEditor {
    private(set) var permission: ConnectionPermission?
    private(set) var choices: [String: ConnectionToolChoice] = [:]
    private(set) var error: String?
    @ObservationIgnored private var saves = 0
    @ObservationIgnored private var saving = false
    @ObservationIgnored private(set) var last: Task<Void, Never>?

    func save(permission: ConnectionPermission? = nil, choices: [String: ConnectionToolChoice] = [:], account: String,
              using client: APIClient, accounts: ResourceHandle<ConnectionAccounts>, tools: ResourceHandle<ConnectionTools>) {
        if let permission { self.permission = permission }
        self.choices.merge(choices) { _, new in new }
        error = nil; saves += 1; saving = true
        let save = saves, before = last
        last = Task {
            await before?.value
            var failure: String?
            do { try await client.setConnectionPermission(account, permission: permission, choices: choices.isEmpty ? nil : choices) }
            catch { failure = ServerActionFailure.unsaved(ServerActionFailure.message(error)) }
            if let failure { error = failure }
            guard save == saves else { return }
            async let list: Void = accounts.refreshNow()
            async let own: Void = tools.refreshNow()
            _ = await (list, own)
            guard save == saves else { return }
            saving = false
            if failure != nil { self.permission = nil; self.choices = [:] } else { read(accounts, tools) }
        }
    }
    /// The press stays on the screen until the home gives the account again. These lists have no version, so they always count as stale.
    func read(_ accounts: ResourceHandle<ConnectionAccounts>, _ tools: ResourceHandle<ConnectionTools>) {
        guard !saving else { return }
        if accounts.failure == nil { permission = nil }
        if tools.failure == nil { choices = [:] }
    }
}
