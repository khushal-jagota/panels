import XCTest
@testable import RegularStaff

final class ConnectionsTests: XCTestCase {
    private var defaults: UserDefaults!
    private var suite = ""
    override func setUp() { suite = UUID().uuidString; defaults = UserDefaults(suiteName: suite) }
    override func tearDown() { defaults.removePersistentDomain(forName: suite) }

    private static func setup(saved: [ConnectionSetup.Saved] = []) -> ConnectionSetup {
        func field(_ key: String, secret: Bool) -> ConnectionSetupField {
            .init(key: key, label: key, inputType: "text", required: true, secret: secret, placeholder: nil, description: nil)
        }
        return .init(service: "gmail", keyWays: [], clientFields: [field("client_id", secret: false), field("client_secret", secret: true)],
                     returnAddress: "https://home.example/return", steps: (1...6).map { .init(text: "Step \($0)", fields: $0 == 5) }, savedSetups: saved)
    }
    /// "silent" is a home that does not answer.
    @MainActor private func run(_ request: ConnectRequest, results: [String], saved: [ConnectionSetup.Saved] = [], account: String? = nil,
                                started: (@Sendable (ConnectionSignInBody) async -> Void)? = nil) -> ConnectRun {
        let answers = Answers(results)
        var home = ConnectRun.Home(
            setup: { _ in Self.setup(saved: saved) },
            start: { body in await started?(body); return .init(attemptId: "a1", signInUrl: "https://service.example", userCode: "7K4Q-W2MX", expiresAt: 0) },
            result: { _ in
                let state = await answers.next()
                if state == "silent" { throw URLError(.timedOut) }
                let words = state.split(separator: ":", maxSplits: 1).map(String.init)
                return .init(attemptId: "a1", state: words[0], accountId: account, message: words.count > 1 ? words[1] : nil)
            },
            saveKey: { _ in throw URLError(.badServerResponse) })
        home.ways = { _ in ["github", "key"] }
        return ConnectRun(request, server: "home", home: home, defaults: defaults)
    }
    private actor Answers {
        private var values: [String]
        init(_ values: [String]) { self.values = values }
        func next() -> String { values.count > 1 ? values.removeFirst() : values[0] }
    }
    private let gmail = ConnectRequest(service: "gmail", name: "Gmail", ways: ["google"])
    private let slack = ConnectRequest(service: "slack", name: "Slack", ways: ["sign_in", "key"])

    // The window tells nothing about the account. A person can approve and then close it.
    @MainActor func testTheHomeDecidesHowASignInEnded() async {
        for (window, results, problem) in [
            (ConnectRun.WindowEnd.closed, ["connected"], String?.none),
            (.returned, ["waiting", "connected"], nil),
            (.closed, ["waiting"], ConnectRun.notApproved),
            (.closed, ["waiting", "connected"], nil),
            (.returned, ["timed_out"], ConnectRun.outOfTime),
            (.returned, ["failed"], ConnectRun.notFinished),
        ] {
            let run = run(slack, results: results)
            await run.signIn { _ in window }
            XCTAssertEqual(run.phase, problem == nil ? .done : .form, "\(results)")
            XCTAssertEqual(run.problem, problem)
        }
    }

    // GitHub sends nobody back, so only the home knows. A key that the person chose must not end from an old code.
    @MainActor func testAGitHubCodeWaitsForTheHome() async {
        // A card in Review or the sidebar can open before the list of services is here.
        let github = ConnectRequest(service: "github", name: "GitHub")
        for (results, problem) in [(["waiting", "connected"], String?.none), (["waiting", "timed_out"], ConnectRun.outOfTime), (["failed"], ConnectRun.notFinished),
                                   (["timed_out:The code ran out."], "The code ran out."), (["not_approved"], ConnectRun.notApproved),
                                   (["waiting", "silent"], ConnectRun.outOfTime)] {
            let run = run(github, results: results)
            XCTAssertEqual(run.phase, .loading)
            await run.load()
            XCTAssertEqual(run.phase, problem == nil ? .done : .form); XCTAssertEqual(run.problem, problem)
            XCTAssertEqual(run.code?.text, "7K4Q-W2MX")
        }
        let run = run(github, results: ["waiting"])
        let wait = Task { await run.load() }
        while run.phase != .code { await Task.yield() }
        run.use(.key)
        await wait.value
        XCTAssertNil(run.problem); XCTAssertNotEqual(run.phase, .done)
    }

    // Risk: a person ends the logins of their own terminals and does not know it, or reads it about another service.
    func testOnlyAGitHubCodeAsksAboutEveryMachine() throws {
        let question = { (service: String, authType: String) in
            ConnectionAccount(accountId: "a", service: service, serviceName: service, name: nil, authType: authType, permission: "changes",
                              state: "active", stoppedAt: nil, scripts: []).disconnectQuestion
        }
        XCTAssertEqual(question("github", "short_code"), "Disconnect GitHub on every machine? This can also sign out gh in your own terminals.")
        for (service, authType) in [("github", "api_key"), ("gmail", "oauth2")] {
            XCTAssertEqual(question(service, authType), "Disconnect for every agent?")
        }
        // An older home sends no note. A newer one says who can still use a disconnected key.
        let wire = #"{"account_id":"a","service":"gmail","service_name":"Gmail","name":null,"auth_type":"api_key","permission":"none","state":"active","stopped_at":null,"scripts":[]"#
        for (note, words) in [("", ""), (#","disconnect_note":null"#, ""), (#","disconnect_note":"Mac 1 is away.""#, " Mac 1 is away.")] {
            let account = try APIClient.decoder().decode(ConnectionAccount.self, from: Data((wire + note + "}").utf8))
            XCTAssertEqual(account.disconnectQuestion, "Disconnect for every agent?" + words)
        }
    }

    private static func account(_ id: String, _ name: String, authType: String = "oauth2") -> ConnectionAccount {
        .init(accountId: id, service: "gmail", serviceName: "Gmail", name: name, authType: authType, permission: "changes", state: "signed_out", stoppedAt: 1, scripts: [])
    }
    private actor Bodies {
        private(set) var all: [ConnectionSignInBody] = []
        func add(_ body: ConnectionSignInBody) { all.append(body) }
    }

    // A Google setup works only for the account that made it, and the list for a new account leaves out the own one.
    @MainActor func testAnAccountSignsInAgainWithItsOwnSetup() async {
        let bodies = Bodies()
        let again = ConnectRequest(service: "gmail", name: "Gmail", account: Self.account("own", "sam@example.com"), ways: ["google"])
        let run = run(again, results: ["failed", "connected"], saved: [.init(accountId: "calendar", name: "ada@example.com")], account: "own") { await bodies.add($0) }
        await run.loadSetup()
        XCTAssertEqual(run.savedSetups.map(\.accountId), ["own"])
        await run.signIn { _ in .returned }
        // The home can lose a setup. The person then makes a new one.
        run.makeNewSetup()
        XCTAssertTrue(run.showsGoogleSteps)
        run.client = ["client_id": "invented-id", "client_secret": "invented-secret"]
        await run.signIn { _ in .returned }
        XCTAssertEqual(run.phase, .done); XCTAssertNil(run.otherAccount)
        let sent = await bodies.all
        XCTAssertEqual(sent.map(\.setupOf), ["own", nil])
        XCTAssertEqual(sent.map { $0.client?["client_id"] }, [nil, "invented-id"])

        // An account with a key has no setup of its own.
        let key = ConnectRequest(service: "gmail", name: "Gmail", account: Self.account("key", "eve@example.com", authType: "api_key"), ways: ["google", "key"])
        for (saved, first) in [([ConnectionSetup.Saved(accountId: "calendar", name: "ada@example.com")], "calendar"), ([], nil)] {
            let run = self.run(key, results: ["connected"], saved: saved, account: "key") { await bodies.add($0) }
            await run.loadSetup()
            run.use(.google)
            XCTAssertEqual(run.savedSetups.first?.accountId, first); XCTAssertFalse(run.signsInWithOwnSetup)
            XCTAssertEqual(run.showsGoogleSteps, first == nil)
        }
    }

    // The person can choose another account on the page of the service. The stopped one then still needs its sign-in.
    @MainActor func testASignInWithADifferentAccountDoesNotSayThatTheOldOneWorks() async {
        let again = ConnectRequest(service: "slack", name: "Slack", account: Self.account("own", "sam@example.com"), ways: ["sign_in"])
        for (came, other) in [("own", String?.none), ("new", "new")] {
            let run = run(again, results: ["connected"], account: came)
            await run.signIn { _ in .returned }
            XCTAssertEqual(run.phase, .done); XCTAssertEqual(run.otherAccount, other)
        }
        XCTAssertEqual(ConnectRun.otherAccountLine(connected: "eve@example.com", stopped: "sam@example.com"),
                       "eve@example.com is connected now. sam@example.com still needs a sign-in.")
    }

    func testARowThatTheAppCannotReadLeavesTheOthers() throws {
        let row = #"{"account_id":"a","service":"gmail","service_name":"Gmail","name":null,"auth_type":"oauth2","permission":"none","state":"connected","stopped_at":null,"scripts":[]}"#
        let read = try APIClient.decoder().decode(ConnectionAccounts.self, from: Data("{\"accounts\":[{\"account_id\":7},\(row)]}".utf8))
        XCTAssertEqual(read.accounts.map(\.accountId), ["a"])
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        XCTAssertEqual(try APIClient.decoder().decode(ConnectionAccounts.self, from: encoder.encode(read)).accounts, read.accounts)
    }

    // The lists of an account have no version. The press must wait for a read that works, and then give way to the home.
    @MainActor func testAPressedPermissionStaysOnlyUntilTheHomeGivesTheAccountAgain() async {
        let session = HomesStub.session()
        HomesStub.reset()
        defer { session.invalidateAndCancel(); HomesStub.reset() }
        @Sendable func home(_ permission: String?) -> @Sendable (URLRequest) -> HomesStub.Answer {
            { request in
                if request.httpMethod == "PATCH" || !request.url!.path.hasPrefix("/api/connections") { return .json("{}") }
                guard let permission else { return .fails(.networkConnectionLost) }
                let row = "{\"account_id\":\"a\",\"service\":\"gmail\",\"service_name\":\"Gmail\",\"name\":null,\"auth_type\":\"oauth2\",\"permission\":\"\(permission)\",\"state\":\"connected\",\"stopped_at\":null,\"scripts\":[]}"
                return .json(request.url!.path.hasSuffix("/tools") ? "{\"account\":\(row),\"tools\":[]}" : "{\"accounts\":[\(row)]}")
            }
        }
        let client = APIClient(baseURL: URL(string: "https://permissions.invalid")!, session: session), resources = ResourceOwner(api: client)
        let accounts = resources.handle(ConnectionResources.accounts), tools = resources.handle(ConnectionResources.tools("a"))
        let editor = ConnectionPermissionEditor()

        HomesStub.answer(home(nil))
        editor.save(permission: .changes, choices: ["send": .ask], account: "a", using: client, accounts: accounts, tools: tools)
        await editor.last?.value
        XCTAssertNil(editor.error)
        XCTAssertEqual(editor.permission, .changes); XCTAssertEqual(editor.choices, ["send": .ask])

        HomesStub.answer(home("changes"))
        await accounts.refreshNow(); await tools.refreshNow()
        editor.read(accounts, tools)
        XCTAssertNil(editor.permission); XCTAssertEqual(editor.choices, [:])

        editor.save(permission: .changes, account: "a", using: client, accounts: accounts, tools: tools)
        XCTAssertEqual(editor.permission, .changes)
        await editor.last?.value
        // Somebody changes it on the web, and the page is still open.
        HomesStub.answer(home("none"))
        await accounts.refreshNow()
        XCTAssertNil(editor.permission)
        XCTAssertEqual(accounts.value?.accounts.first?.permission, "none")
    }

    @MainActor func testAGoogleSetupComesBackWithoutItsSecret() async throws {
        let first = run(gmail, results: ["not_approved"])
        await first.loadSetup()
        first.move(to: 5)
        XCTAssertEqual(first.step, 4); XCTAssertFalse(first.canMoveOn, "The boxes are empty")
        first.client = ["client_id": "invented-id", "client_secret": "invented-secret"]
        XCTAssertTrue(first.canMoveOn)
        first.move(to: 5)
        XCTAssertEqual(first.step, 5)
        let stored = defaults.persistentDomain(forName: suite)!.values.compactMap { $0 as? Data }.map { String(decoding: $0, as: UTF8.self) }.joined()
        XCTAssertTrue(stored.contains("invented-id"))
        XCTAssertFalse(stored.contains("invented-secret"))

        let next = run(gmail, results: ["connected"])
        await next.loadSetup()
        XCTAssertEqual(next.step, 4, "The person pastes the secret again")
        XCTAssertEqual(next.client, ["client_id": "invented-id"])
        XCTAssertFalse(next.canConfirm)
        next.client["client_secret"] = "invented-secret"
        await next.signIn { _ in .returned }
        XCTAssertEqual(next.phase, .done)
        XCTAssertEqual(run(gmail, results: [""]).step, 0, "A finished setup leaves nothing behind")
    }

    // The home writes the steps. One from before that sends none, and another one can send fewer than the phone remembers.
    @MainActor func testTheStepsComeFromTheHome() async throws {
        func opened(_ more: String) async throws -> ConnectRun {
            let json = #"{"service":"gmail","key_ways":[],"client_fields":[],"return_address":"https://home.example/return","saved_setups":[]\#(more)}"#
            let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
            let setup = try decoder.decode(ConnectionSetup.self, from: Data(json.utf8))
            GoogleSetupDraft(step: 5).save(GoogleSetupDraft.key(server: "home", service: "gmail"), in: defaults)
            let home = ConnectRun.Home(setup: { _ in setup }, start: { _ in throw URLError(.badURL) }, result: { _ in throw URLError(.badURL) }, saveKey: { _ in throw URLError(.badURL) })
            let run = ConnectRun(gmail, server: "home", home: home, defaults: defaults)
            await run.loadSetup()
            return run
        }
        let old = try await opened("")
        XCTAssertEqual(old.setupProblem, "Update Regular Staff on your home first. Then connect Gmail here.")
        let refused = try await opened(#","steps":[],"setup_problem":"Use https.""#)
        XCTAssertEqual(refused.setupProblem, "Use https.")
        let short = try await opened(#","steps":[{"text":"Paste **here**:","page":null,"copy":"https://home.example","after_copy":"Then go on.","fields":true,"help":null}],"setup_problem":null"#)
        XCTAssertNil(short.setupProblem); XCTAssertEqual(short.step, 0)
        XCTAssertEqual(short.steps, [.init(text: "Paste **here**:", copy: "https://home.example", afterCopy: "Then go on.", fields: true)])
    }

    func testTheListPutsKnownServicesFirst() {
        func service(_ id: String, _ name: String, aliases: [String] = []) -> ConnectionService {
            .init(service: id, name: name, aliases: aliases, categories: [0], icon: nil, ways: ["key"])
        }
        let index = ConnectionServiceIndex(.init(categories: ["Mail"], services: [
            service("mail_a", "Mail A"), service("mail_z", "Mail Z"), service("post", "Post", aliases: ["mailbox"]), service("open_mail", "Open Mail"),
        ], suggested: ["mail_z"], groups: [.init(name: "Mail", first: ["post"])]))
        XCTAssertEqual(index.find(" mail ").map(\.service), ["mail_z", "mail_a", "open_mail", "post"])
        XCTAssertEqual(index.list("Popular", connected: ["mail_z"]).map(\.service), ["mail_a", "post", "open_mail"])
        XCTAssertEqual(index.list("Mail", connected: ["post"]).map(\.service), ["post", "mail_a", "mail_z", "open_mail"])
    }

    // The home refuses a body with any other key in it.
    func testANewKeyNamesItsValuesOnlyWhenItHasMoreThanOne() throws {
        func json(_ key: NewConnectionKey) throws -> NSDictionary {
            try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(key.body)) as? NSDictionary)
        }
        var key = NewConnectionKey()
        key.name = " Weather "; key.values[0].text = "invented "
        XCTAssertEqual(try json(key), ["scheme": "local", "name": "Weather", "auth_kind": "bearer", "secret": ["token": "invented"]])
        key.addValue()
        key.values[0].name = NewConnectionKey.valueName("Client ID"); key.values[1].text = "second"
        XCTAssertFalse(key.canSave)
        key.values[1].name = "client_id"
        XCTAssertFalse(key.canSave, "Two values cannot have one name")
        key.values[1].name = "client_secret"
        XCTAssertTrue(key.canSave)
        XCTAssertEqual(try json(key), ["scheme": "local", "name": "Weather", "auth_kind": "fields",
                                       "secret": ["fields": ["client_id": "invented", "client_secret": "second"]]])
    }

    // A View that cannot read the card would leave Review with a request that nobody can answer.
    func testReviewReadsAConnectionAskAndKeepsItOnThePhone() throws {
        let card = #"{"kind":"connection_card","card_id":"cc1","state":"pending","words":{"title":"Send email in Gmail","line":null,"detail":null,"settled":null},"delivery":null,"card":{"type":"TYPE","service":"gmail","service_name":"Gmail","account_id":"ca1","account_name":"sam@example.com","tool":TOOL,"description":null,"effect":"change","input":"{}","outcome":null,"failure":null}}"#
        for (type, tool, answers) in [("action", #""send_email""#, ["once", "always", "everything", "decline"]), ("action", "null", ["once", "decline"]),
                                      ("script", "null", ["once", "decline"]), ("sign_in", "null", ["decline"])] {
            let wire = #"{"kind":"connection_card","card":\#(card.replacingOccurrences(of: "TYPE", with: type).replacingOccurrences(of: "TOOL", with: tool))}"#
            let ask = try APIClient.decoder().decode(ViewPendingAsk.self, from: Data(wire.utf8))
            XCTAssertEqual(ask.permission?.askId, "cc1")
            XCTAssertEqual(ask.permission?.options.map(\.optionId), answers)
            let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
            XCTAssertEqual(try APIClient.decoder().decode(ViewPendingAsk.self, from: encoder.encode(ask)), ask)
        }
        // Risk: the card draws a request other than it is, and the person allows it.
        func shown(_ input: String) -> [[String]] {
            ConnectionRequestData(.init(type: "action", service: "gmail", serviceName: "Gmail", accountId: nil, accountName: nil, input: input)).fields.map { [$0.name, $0.value] }
        }
        XCTAssertEqual(shown(#"{"to":"ada@\u202Egro.live\u200B","send\u202ETo":"x"}"#), [["To", "ada@[U+202E]gro.live[U+200B]"], ["Send[U+202E]to", "x"]])
        let mail = shown(#"{"body":"Hi\r\n\tBcc: eve@example.com \ud83d\udc69\ud83c\udffd\u200d\ud83d\udcbb \u2764\ufe0f","to":"ada@example.com"}"#)
        XCTAssertEqual(mail.map(\.first), ["To", "Body"])
        XCTAssertEqual(mail.last?.last.map { Array($0.unicodeScalars) }, Array("Hi\r\n\tBcc: eve@example.com \u{1F469}\u{1F3FD}\u{200D}\u{1F4BB} \u{2764}\u{FE0F}".unicodeScalars))
        XCTAssertEqual(shown("a\u{FE0F}b\u{200D}c"), [["Request", "a[U+FE0F]b[U+200D]c"]])
        XCTAssertEqual(shown(#"{"a_b":"1","a-b":"2"}"#), [["A b", "2"], ["A b", "1"]])
        XCTAssertEqual(shown(#"{"\u00e9":"1","e\u0301":"2"}"#).count, 2)
    }

    // Risk: the card hides a character of the command, or its answer is one that the home does not take.
    func testPermissionKeepsServerOrderAndNamesTheZoneForThisPhone() throws {
        let wire = #"{"kind":"connection_card","card_id":"c","state":"pending","words":{"title":"Change event","parts":[{"strong":"Meeting"},{"row":"Start","v":"8 January 2027, 13:00","date":"2027-01-08T13:00:00+01:00"},{"row":"End","v":"8 January 2027, 12:30 (UTC)","date":"2027-01-08T12:30Z"},{"text":"Notes"}]},"card":{"type":"action","service":"calendar","service_name":"Calendar","input":"{}"}}"#
        let request = try APIClient.decoder().decode(ConversationBody.self, from: Data(wire.utf8))
        let parts = request.requestParts
        XCTAssertEqual(parts.compactMap { $0.strong ?? $0.row ?? $0.text }, ["Meeting", "Start", "End", "Notes"])
        let utc = try XCTUnwrap(TimeZone(secondsFromGMT: 0))
        XCTAssertEqual(parts.first { $0.row == "Start" }?.value(in: utc), "8 January 2027, 13:00 (UTC+1)")
        XCTAssertEqual(parts.first { $0.row == "End" }?.value(in: utc), "8 January 2027, 12:30")
    }

    func testFileChangesKeepMovesAndGrantsBesideTheChangedFiles() {
        let files = PermissionPart.agentRequest(title: "Change files", detail: "update shop/page → new page\nadd shop/cart\ndelete old\nFrom now on, every file in shop")
        XCTAssertEqual(files, [.init(row: "shop/page → new page", v: "Changed"), .init(row: "shop/cart", v: "New"),
                               .init(row: "old", v: "Deleted"), .init(code: "From now on, every file in shop")])
    }

    func testScriptAccountCarriesItsServiceIconThroughTheSavedCard() throws {
        let wire = #"{"title":"Run the script","parts":[{"row":"Shopify","v":"shop@example.com","service_id":"shopify"},{"row":"SHOP_TOKEN","v":"Key"}]}"#
        let words = try APIClient.decoder().decode(ConnectionCardWords.self, from: Data(wire.utf8))
        XCTAssertEqual(words.parts?.compactMap(\.serviceId), ["shopify"])
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        XCTAssertEqual(try APIClient.decoder().decode(ConnectionCardWords.self, from: encoder.encode(words)), words)
    }

    func testACommandCardShowsItsTextAndAllowsOnlyThatCommand() throws {
        func card(_ runs: String, _ state: String) throws -> ConversationBody {
            let json = #"{"kind":"connection_card","card_id":"cc2","state":"\#(state)","words":{"title":"Let Regular Staff run the command “Check”","line":"If the command changes, it asks again.","detail":"It runs with full access.","settled":null},"delivery":null,"card":{"type":"command","approval_id":"a1","runs":"\#(runs)","name":"Check","text":"echo \u202Ehi","secret_names":[],"place":null,"counts_later":false,"accounts":[]}}"#
            return try APIClient.decoder().decode(ConversationBody.self, from: Data(json.utf8))
        }
        let waiting = try card("command", "pending")
        XCTAssertTrue(waiting.isConnectionAsk)
        XCTAssertEqual(waiting.card?.text, "echo \u{202E}hi")
        XCTAssertEqual(waiting.connectionPermission?.options.map(\.label), ["Allow this command", "No"])
        XCTAssertEqual(waiting.connectionPermission?.options.map(\.optionId), ["allow_command", "decline"])
        XCTAssertEqual(try card("watch_script", "pending").connectionPermission?.options.first?.label, "Allow this script")
        XCTAssertTrue(try card("command", "allowed_once").took("allow_command"))
        XCTAssertFalse(try card("command", "canceled").took("allow_command"))
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        XCTAssertEqual(try APIClient.decoder().decode(ConversationBody.self, from: encoder.encode(waiting)), waiting)
    }

    // Risk: a command that opens a preview shows without the line of Regular Staff.
    func testACommandThatOpensAPreviewSaysWhatThePreviewCanDo() {
        for command in ["staff preview register --port 4000", "staff preview prepare",
                        "panels preview register --ticket t_one --port 4000", "panels --output json preview --json register --port 4000",
                        #""/home/me/Regular Staff/panels" "preview" register --port 4000"#, "cd app && PORT=1 panels preview \\\n  register --port 4000",
                        "port=`panels preview prepare`", #"echo "$(panels preview prepare)""#, #"["bash","-lc","cd app && panels preview prepare"]"#,
                        #"bash -lc "panels --name 'a b' preview prepare""#, #"pan""els preview pre\pare"#] {
            XCTAssertNotNil(CommandNote.of(command), command)
        }
        for command in ["npm run preview", "panels preview show --ticket t_one", "panels preview show; npm run prepare",
                        #"panels ticket propose --message "The preview is ready to register""#, "[ -f preview ] && npm run prepare"] {
            XCTAssertNil(CommandNote.of(command), command)
        }
    }

    func testACardOfAnUnknownTypeShowsTheWordsOfTheHomeAndTakesNoAnswer() throws {
        let card = #"{"kind":"connection_card","card_id":"cc1","state":"pending","words":{"title":"Needs a new thing","line":"Later","detail":null,"settled":null},"delivery":null,"card":{"type":"not_yet_made","reason":{"deep":1}}}"#
        let ask = try APIClient.decoder().decode(ViewPendingAsk.self, from: Data(#"{"kind":"connection_card","card":\#(card)}"#.utf8))
        XCTAssertEqual(ask.unknownCard?.words?.title, "Needs a new thing")
        XCTAssertEqual(ask.unknownCard?.shownText, "Needs a new thing\nLater")
        XCTAssertNil(ask.state)
        XCTAssertEqual(ask.unknownCard?.isConnectionAsk, false)
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        XCTAssertEqual(try APIClient.decoder().decode(ViewPendingAsk.self, from: encoder.encode(ask)), ask)
    }

    @MainActor func testTheStoppedCardHidesOnlyTheStopsThatItShowed() throws {
        func account(_ id: String, _ service: String, stopped: Double?) -> ConnectionAccount {
            .init(accountId: id, service: service.lowercased(), serviceName: service, name: nil, authType: "oauth2", permission: "none",
                  state: stopped == nil ? "connected" : "signed_out", stoppedAt: stopped, scripts: [])
        }
        let mail = account("a", "Gmail", stopped: 10), notes = account("b", "Notion", stopped: 20), chat = account("c", "Slack", stopped: nil)
        let cards = SidebarCards(defaults: defaults)
        cards.show([try XCTUnwrap(.stopped([mail, chat], hidden: []))])
        XCTAssertEqual(cards.visible?.title, "Gmail stopped")
        XCTAssertEqual(cards.visible?.action, .connections(mail))
        cards.dismiss()
        XCTAssertNil(cards.visible)
        let later = SidebarCards(defaults: defaults).hiddenStops
        XCTAssertNil(SidebarCard.stopped([mail, chat], hidden: later))
        XCTAssertEqual(SidebarCard.stopped([mail, notes], hidden: later)?.title, "Notion stopped")
        XCTAssertEqual(SidebarCard.stopped([account("a", "Gmail", stopped: 30), notes], hidden: later)?.line, "Gmail and Notion")
    }
}
