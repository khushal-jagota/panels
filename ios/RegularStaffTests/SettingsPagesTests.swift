import XCTest
@testable import RegularStaff

final class SettingsPagesTests: XCTestCase {
    // Risk: the page reads another format than the server sends, or tells the time of this
    // iPhone's own time zone.
    func testSchedulesReadTheServersFormatInTheirOwnTimeZone() throws {
        let json = #"""
        [{"manager":"The Boss","manager_id":"chief","schedules":[
          {"name":"Week plan","kind":"wake","timing":{"zone":"America/New_York","times":["08:30"],"repeat":{"weekly":["monday","friday"]}},"next_at":14406121800,"last_at":1782995400,"result":"sent","reason":null},
          {"name":"One check","kind":"ticket","timing":{"zone":"Europe/London","times":["09:00"],"repeat":{"once":"2026-07-04"}},"next_at":null,"last_at":1783152000,"result":"failed","reason":"The Manager is archived."},
          {"name":"New","kind":"ticket","timing":{"zone":"UTC","times":["07:00","19:00"],"repeat":{"daily":true}},"manager_state":"archived","next_at":1783148400,"last_at":null,"result":null,"reason":null}]}]
        """#
        let rows = try XCTUnwrap(APIClient.decoder().decode([ScheduleGroup].self, from: Data(json.utf8)).first).schedules
        XCTAssertEqual(rows.map(\.line), ["Mondays and Fridays at 08:30, New York. Note sent", "2026-07-04 at 09:00, London", "Daily at 07:00 and 19:00, UTC. The Manager is archived. Restore it to resume schedules."])
        XCTAssertEqual(rows.map(\.details), ["Next on Mon, Jul 6 at 08:30. Last run on Jul 2 at 08:30.", "No further runs. Last run on Jul 4 at 09:00. The Manager is archived.", ""])
        XCTAssertTrue(rows.allSatisfy { $0.change == nil })
        XCTAssertEqual(rows.map(\.failed), [false, true, false])

        let updated = #"""
        [{"manager":"Garden","manager_id":"g","schedules":[
          {"id":"s","paused":true,"name":"Water","kind":"wake","timing":{"zone":"UTC","times":["09:00"],"repeat":{"daily":true}},"last_at":1783152000,"result":"sent"},
          {"id":"p","paused":true,"name":"Plant","kind":"wake","timing":{"zone":"UTC","times":["09:00"],"repeat":{"once":"2020-05-01"}},"next_at":null}],
          "charts":[{"id":"c","name":"Water","on":false,"zone":"Europe/London","local_time":"09:00","revision":4,
            "last_at":1783152000,"result":"Missing data","failed":true,"ticket_title":"Watering"}]}]
        """#
        let groups = try APIClient.decoder().decode([ScheduleGroup].self, from: Data(updated.utf8))
        let group = try XCTUnwrap(AutomationGroup.all(groups, []).first)
        let chart = try XCTUnwrap(group.charts.first)
        XCTAssertEqual(group.schedules.first?.rowID, "s")
        XCTAssertEqual(group.schedules.first?.line, "Daily at 09:00, UTC. Note sent")
        XCTAssertEqual(group.schedules.first?.details, "Off. Last run on Jul 4 at 08:00.")
        var once = try XCTUnwrap(group.schedules.last?.change)
        XCTAssertEqual(once.once, "2020-05-01")
        once.once = "2030-05-02"
        let rescheduled = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(once)) as? [String: Any])
        XCTAssertEqual(rescheduled["once"] as? String, "2030-05-02")
        XCTAssertEqual(rescheduled["times"] as? [String], ["09:00"])
        XCTAssertNil(rescheduled["on"])
        XCTAssertEqual(chart.line, "Daily at 09:00, London")
        XCTAssertEqual(chart.details, "Watering. Last update on Jul 4 at 09:00")
        XCTAssertEqual(chart.result, "Missing data")
        XCTAssertTrue(chart.failed)
        let edit = ScheduleChange(kind: "chart", id: chart.id, revision: chart.revision, times: ["10:30"])
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(edit)) as? [String: Any])
        XCTAssertEqual(body["revision"] as? Int, 4)
        XCTAssertEqual(body["times"] as? [String], ["10:30"])
        XCTAssertNil(body["on"])
        XCTAssertNil(body["every_minutes"])
    }

    // Risk: the list reads another format than the server sends, or hides that a script is off or broken.
    func testScriptsStandUnderTheirManagerWithTheirState() throws {
        let json = #"""
        {"groups":[
          {"manager":"App Store","manager_id":"m1","scripts":[
            {"id":"a","name":"Refused versions","owner":"manager","ticket":null,"every_seconds":300,"services":["App Store Connect"],"on":true,"off_by":null,"off_at":null,"last_at":1783152000,"last_good_at":1783152000,"news_at":1783065600,"news":"held","broken":null,"waits_until":null},
            {"id":"b","name":"Low reviews","owner":"ticket","ticket":{"id":"t1","title":"Repair the sign-in"},"every_seconds":3600,"services":["App Store Connect"],"on":false,"off_by":"owner","off_at":1783152000,"last_at":null,"last_good_at":null,"news_at":null,"news":null,"broken":null,"waits_until":null}]},
          {"manager":"The Boss","manager_id":"chief","scripts":[
            {"id":"c","name":"New mails","owner":"chief","ticket":null,"every_seconds":172800,"services":["Gmail"],"on":true,"off_by":null,"off_at":null,"last_at":1783152000,"last_good_at":null,"news_at":null,"news":null,"broken":{"since":1783152000,"reason":"Gmail is signed out.","told_at":1783152060},"waits_until":null}]}],
         "reads":[{"service":"gmail","name":"Gmail","scripts":1,"per_minute":2,"per_hour":66}]}
        """#
        let list = try APIClient.decoder().decode(WatchList.self, from: Data(json.utf8))
        let schedules = [ScheduleGroup(manager: "App Store", managerId: "m1", schedules: [])]
        let groups = AutomationGroup.all(schedules, list.groups)
        XCTAssertEqual(groups.map(\.managerId), ["chief", "m1"])
        let scripts = groups.flatMap(\.scripts)
        let now = Date(timeIntervalSince1970: 1783152600), zone = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let legacy = try XCTUnwrap(scripts.first { $0.id == "a" }?.change)
        XCTAssertFalse(legacy.canEditTime)
        let interval = try APIClient.decoder().decode(WatchScript.self, from: Data(#"""
        {"id":"a","name":"Checks","owner":"manager","services":[],"every_seconds":300,"on":true,"timing":null}
        """#.utf8))
        XCTAssertEqual(interval.change?.everyMinutes, 5)
        XCTAssertEqual(interval.change?.canEditTime, true)
        XCTAssertEqual(scripts.map { $0.line(now: now, zone: zone) }, [
            "Every 2 days. Broken", "Every 5 minutes. Nothing new.", "Every hour. No checks yet."
        ])
        XCTAssertEqual(scripts.map { $0.details(now: now, zone: zone) }, [
            "Gmail, every 2 days. No good look yet. Broken since 08:00. Gmail is signed out. The Boss was told at 08:01.",
            "App Store Connect, every 5 minutes. Last look 08:00, nothing new. Told the Manager Jul 3 at 08:00, because the last Worker is still open.",
            "Repair the sign-in. App Store Connect, every hour. Off since 08:00, by you.",
        ])
        XCTAssertEqual(list.reads.map(\.line), ["At most 2 a minute, 66 an hour"])

        let changed = #"""
        [{"id":"a","name":"Idle sweep","owner":"manager","services":[],"every_seconds":300,"on":false,
          "last_at":1783152000,"last_good_at":1783152000,"completed_at":1783152000,"news_at":1783152000,"news":"woke",
          "usage":{"calls":1,"models":["Haiku"],"account":"Home Sample account","cost_usd":0.001}},
         {"id":"b","name":"Failed","owner":"manager","services":[],"every_seconds":300,"on":false,"off_by":"owner","off_at":1783152000,
          "timing":{"zone":"UTC","times":["11:30"],"repeat":{"once":"2026-07-04"}},"broken":{"since":1783152000,"reason":"Timeout."},
          "usage":{"calls":2,"models":["Haiku"],"account":"Home Sample account","cost_usd":null}}]
        """#
        let latest = try APIClient.decoder().decode([WatchScript].self, from: Data(changed.utf8))
        XCTAssertEqual(latest.map { $0.line(now: now, zone: zone) }, [
            "Every 5 minutes. Done. Woke the Manager. ~0.1¢",
            "2026-07-04 at 11:30, UTC. Broken"
        ])
        XCTAssertNil(latest.first?.change)
        XCTAssertEqual(latest.last?.change?.once, "2026-07-04")
        XCTAssertNil(latest.last?.change?.on)
        XCTAssertEqual(latest.last?.details(now: now, zone: zone), "2026-07-04 at 11:30, UTC. Off since 08:00, by you. No good look yet. Broken since 08:00. Timeout. 2 calls, Haiku, Home Sample account. Price unknown.")
        XCTAssertEqual(latest.first?.usage?.line, "1 call, Haiku, Home Sample account.")
        XCTAssertNil(WatchScript.Usage(calls: 1, models: ["Haiku"], costUsd: 0).price)
        XCTAssertEqual(WatchScript.Usage(calls: 0, models: [], costUsd: nil).line, "No model call.")
        let client = APIClient(baseURL: try XCTUnwrap(URL(string: "https://home.example")))
        let toggle = try client.scheduleWrite(ScheduleChange(kind: legacy.kind, id: legacy.id, on: false))
        XCTAssertEqual(toggle.url.path, "/api/watches/a/switch")
        XCTAssertEqual(try JSONDecoder().decode([String: Bool].self, from: toggle.body), ["on": false])
        let update = try client.scheduleWrite(ScheduleChange(kind: "script", id: "a", everyMinutes: 7))
        XCTAssertEqual(update.url.path, "/api/schedules/edit/control")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: update.body) as? [String: Any])
        XCTAssertEqual(body["every_minutes"] as? Int, 7)
        XCTAssertNil(body["on"])
        XCTAssertNil(body["times"])
    }

    // Risk: the menu offers a move that the server refuses, or a second move of the home.
    func testAMachineOffersOnlyTheMovesThatItCanTake() {
        let home = MachineCatalog.Machine(machineId: "home", name: "Studio", available: true, isHome: true)
        let garden = MachineCatalog.Machine(machineId: "m2", name: "Garden", available: true, isHome: false)
        let away = MachineCatalog.Machine(machineId: "m3", name: "Attic", available: false, isHome: false)
        let moving = ServerMove(targetMachineId: "m2", serverUrl: "https://new.example", phase: "copying", failure: nil)
        let failed = ServerMove(targetMachineId: "m2", serverUrl: "https://new.example", phase: "failed", failure: "No space.")
        XCTAssertEqual(MachineAction.offered(home, serverMove: nil, moveEverythingID: nil), [.edit])
        XCTAssertEqual(MachineAction.offered(garden, serverMove: failed, moveEverythingID: "m2"), [.edit, .moveServer, .moveEverything, .moveBoss])
        XCTAssertEqual(MachineAction.offered(garden, serverMove: moving, moveEverythingID: "home"), [.edit])
        XCTAssertEqual(MachineAction.offered(away, serverMove: nil, moveEverythingID: nil), [.edit])
    }

    // Risk: Sign in shows for a machine that is signed in or away, or a menu shows where nothing can be signed out.
    func testABackendOffersSignInOnlyWhereAMachineNeedsIt() throws {
        func machine(_ id: String, _ identity: String, available: Bool = true) throws -> BackendMachine {
            let json = #"{"backend_key":"codex","installed":true,"can_sign_in":true,"available_models":[],"diagnoses":[],"identity":\#(identity)}"#
            return .init(machineID: id, name: id, available: available, card: try APIClient.decoder().decode(BackendCard.self, from: Data(json.utf8)))
        }
        let machines = try [machine("in", #"{"status":"authenticated","account_label":"ana@work.example"}"#), machine("out", #"{"status":"unauthenticated"}"#),
                            machine("unsure", #"{"status":"unknown","detail":"The token is old."}"#), machine("away", #"{"status":"unauthenticated"}"#, available: false)]
        let actions = BackendRowActions(machines, signsOut: true)
        XCTAssertEqual(actions.needSignIn, ["out", "unsure"])
        XCTAssertEqual(actions.menu, [.switchAccount, .signOut])
        XCTAssertEqual(BackendRowActions([machines[1]], signsOut: true).menu, [])
        XCTAssertEqual(BackendWords.logins(machines.map { ($0.name, $0.available, $0.card) }),
                       "Signed in as ana@work.example on in. Signed out on out. Sign-in not confirmed on unsure. away is away")
        // With `readiness`, the login is the home's: a clean model list proves none.
        func card(_ state: String) throws -> BackendCard {
            let json = #"{"backend_key":"codex","installed":true,"can_sign_in":true,"available_models":[{"model_id":"a"}],"diagnoses":[],"identity":null,"readiness":{"selectable":true,"reason":null,"login":{"state":"\#(state)","last_good_at":null,"stale":false,"reason":null},"models":{"last_good_at":null,"stale":false,"reason":null}}}"#
            return try APIClient.decoder().decode(BackendCard.self, from: Data(json.utf8))
        }
        XCTAssertEqual(try ["signed_in", "signed_out", "unconfirmed", "unknown", "expired"].map { try card($0).login },
                       [.in(nil), .out, .unconfirmed, .unknown, .unknown])
    }

    // Risk: a new account looks signed in with the login of the first one, or a limit that has reset hides a full one.
    func testAnAccountShowsItsOwnLoginAndItsLowestLimit() throws {
        let json = #"{"backend_key":"claude","installed":true,"can_sign_in":true,"available_models":[],"diagnoses":[],"identity":{"status":"authenticated","account_label":"ana@home.example"},"accounts":[{"account_id":"acc_w","identity":{"status":"authenticated","account_label":"ana@work.example"},"cached_usage":{"windows":[{"used_percent":40,"remaining_percent":60,"resets_at":"2026-12-25T08:00:00Z"},{"used_percent":81,"remaining_percent":19,"resets_at":"2026-12-28T08:00:00Z"},{"used_percent":100,"remaining_percent":0,"resets_at":"2026-12-24T08:00:00Z"}]}}]}"#
        let card = try APIClient.decoder().decode(BackendCard.self, from: Data(json.utf8))
        func account(_ id: String) -> AgentAccounts.Account { .init(accountId: id, program: "claude", name: id, isDefault: false) }
        func words(_ id: String) -> String? { BackendWords.logins([("Mac 1", true, card.card(for: account(id)))], several: true) }
        XCTAssertEqual(words("claude"), "Signed in as ana@home.example on Mac 1")
        XCTAssertEqual(words("acc_w"), "Signed in as ana@work.example on Mac 1")
        XCTAssertEqual(words("acc_new"), "Not signed in")
        XCTAssertEqual(BackendWords.logins([("Mac 1", true, card.card(for: account("acc_w")))], several: true,
                                           shownLogin: "ana@work.example"), "Signed in on Mac 1")
        XCTAssertEqual(AgentAccounts.email("ana@work.example", under: ["Work"]), "ana@work.example")
        XCTAssertNil(AgentAccounts.email("ana@work.example", under: ["Work", "Ana@work.example"]))
        XCTAssertNil(AgentAccounts.email(nil, under: ["Work"]))
        let now = try XCTUnwrap(RegularStaffUpdateStatus.timestamp("2026-12-25T07:00:00Z"))
        XCTAssertEqual(card.accounts?.first?.cachedUsage?.leftText(now: now), "19% left")
        // A limit that nobody used yet has no reset time.
        let unused = try APIClient.decoder().decode(TicketBackend.Account.Usage.self, from: Data(#"{"windows":[{"used_percent":0,"remaining_percent":100,"resets_at":null}]}"#.utf8))
        XCTAssertEqual(unused.leftText(now: now), "100% left")
        XCTAssertNil(BackendRow(backend: "claude", label: "Claude", checksForUpdates: true, account: account("claude"), several: true).requestAccount)
        XCTAssertEqual(BackendRow(backend: "claude", label: "Claude", checksForUpdates: true, account: account("acc_w"), several: true).requestAccount, "acc_w")
        // Only the home opens "Add account". An older home sends no word about it.
        func shows(_ fields: String, testSwitch: Bool = false) throws -> Bool {
            try APIClient.decoder().decode(DriverPresentation.self, from: Data(#"{"driver_kind":"a","label":"A"\#(fields)}"#.utf8)).showsAddAccount(testSwitch: testSwitch)
        }
        XCTAssertTrue(try shows(#","several_accounts":true,"offers_add_account":true"#))
        XCTAssertFalse(try shows(#","several_accounts":true"#))
        XCTAssertTrue(try shows(#","several_accounts":true"#, testSwitch: true))
        XCTAssertFalse(try shows("", testSwitch: true))
    }

    // Risk: one machine that fails stops the others, or a sign-in starts on two machines at the same time.
    @MainActor func testASignInGoesFromMachineToMachineAndKeepsEachResult() async throws {
        let home = SignInHome()
        home.refusesSignOut = ["a"]
        let run = home.run(.switchAccount, on: ["a", "b", "c"])
        await run.run()
        XCTAssertEqual(home.log, ["out a", "reload a", "out b", "start b", "reload b", "out c", "start c", "reload c"])
        XCTAssertEqual(run.steps.map(\.status), [.failed, .done, .done])
        XCTAssertEqual(run.steps.map(\.detail), ["Not signed out. Busy.", "Signed in as ana@work.example.", "Signed in as ana@work.example."])
        XCTAssertTrue(run.finished)
        XCTAssertNil(run.signIn, "No code stays after the end")
    }

    // Risk: a closed sheet leaves a sign-in running on a machine, or goes on to the next machine.
    @MainActor func testAClosedSheetCancelsItsSignInAndStops() async throws {
        let shown = SignInHome()
        shown.confirms = false
        let run = shown.run(.signIn, on: ["a", "b"])
        let work = Task { await run.run() }
        try await until { run.signIn != nil }
        run.leave()
        await work.value
        try await until { shown.log.contains("cancel a s-a") }
        XCTAssertFalse(shown.log.contains("start b"))
        XCTAssertNil(run.signIn)

        let late = SignInHome()
        late.confirms = false
        let second = late.run(.signIn, on: ["late"])
        late.onStart = { second.leave() }
        await second.run()
        XCTAssertEqual(late.log.filter { $0.hasPrefix("cancel") }, ["cancel late s-late"])

        let other = SignInHome()
        other.confirms = false
        other.running = ["other"]
        let third = other.run(.signIn, on: ["other"])
        other.onStart = { third.leave() }
        await third.run()
        XCTAssertEqual(other.log.filter { $0.hasPrefix("cancel") }, [])
    }

    // Risk: the home answers 504 while the machine still signs out. Then the sheet says "Not signed
    // out", and a change of account leaves the machine with no login.
    @MainActor func testAChangeOfAccountGoesOnAfterASignOutThatGotNoAnswer() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, SlowMachineStub.self]
        let client = APIClient(baseURL: URL(string: "https://slow.invalid")!, session: URLSession(configuration: config))
        var requests = BackendSignInRequests.live(client, row: BackendRow(backend: "codex", label: "Codex", checksForUpdates: true))
        requests.pause = { _ in await Task.yield() }
        let card = BackendCard(backendKey: "codex", installed: true, version: nil, identity: nil, availableModels: [], updateAdvisory: nil, diagnoses: [])
        let machines = ["out", "in"].map { BackendMachine(machineID: $0, name: $0, available: true, card: card) }
        let run = BackendSignInRun(backend: "codex", action: .switchAccount, machines: machines, requests: requests) { _ in }
        await run.run()
        XCTAssertEqual(run.steps.map(\.detail), ["Signed in as ben@work.example.", ServerActionFailure.notConfirmed])
    }

    // Risk: a lost answer starts a second install, or a sign-in starts on a machine that still has no agent.
    @MainActor func testAMissingAgentIsInstalledOnceBeforeItsSignIn() async throws {
        let machine = Installs(), home = SignInHome()
        let missing = BackendCard(backendKey: "codex", installed: false, version: nil, identity: nil, availableModels: [], updateAdvisory: nil, diagnoses: [], canSignIn: true, canInstall: true)
        let machines = ["new", "refuses"].map { BackendMachine(machineID: $0, name: $0, available: true, card: missing) }
        XCTAssertEqual(BackendRowActions(machines, signsOut: true, chosen: "new").needSignIn, ["new"])
        var requests = home.requests
        requests.install = { try await machine.install($0, $1) }
        let run = BackendSignInRun(backend: "codex", action: .signIn, machines: machines, requests: requests) { _ in }
        await run.run()
        let numbers = await machine.numbers
        XCTAssertEqual(numbers.count, 3)
        XCTAssertEqual(Set(numbers).count, 1)
        XCTAssertEqual(home.log, ["start new"])
        XCTAssertEqual(run.steps.map(\.detail), ["Signed in as ana@work.example.", "Not installed. The machine is away."])
        XCTAssertEqual(run.steps.map(\.installFailed), [false, true])
    }

    // Risk: after a refusal the edit takes the newer text as its start, so the next save replaces that text with no warning.
    @MainActor func testARefusedSkillEditKeepsTheTypedTextAndItsStart() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, SkillStub.self]
        let client = APIClient(baseURL: URL(string: "https://skill.invalid")!, session: URLSession(configuration: config))
        let opened = "---\nname: garden\n---\nWater daily."
        SkillStub.stored = "Changed on the web."
        let edit = SkillEdit(ManagedSkill(name: "garden", description: "", markdownBody: opened), .instructions)
        edit.text = "Water weekly."
        for _ in 0..<2 {
            let saved = await edit.save(using: client)
            XCTAssertFalse(saved)
            XCTAssertEqual(edit.error, "This skill changed since you opened it.")
        }
        XCTAssertEqual(SkillStub.stored, "Changed on the web.")
        XCTAssertEqual(edit.text, "Water weekly.")
        SkillStub.stored = opened
        let saved = await edit.save(using: client)
        XCTAssertTrue(saved)
        XCTAssertEqual(SkillStub.stored, "Water weekly.")
    }

    // Risk: the app loses the answer of an update that the machine put in its queue. Then Update shows again.
    @MainActor func testAnUpdateThatLostItsAnswerFollowsTheQueueOfTheNewCard() async throws {
        let queued = BackendUpdate(outcome: "queued", updateId: "u1", workers: 2, detail: "Waits for 2 Workers")
        let sent = SentUpdate()
        let model = BackendsModel(machineID: "home")
        let requests = BackendCardRequests(
            cards: { _, _ in
                var card = BackendCard(backendKey: "codex", installed: true, version: "1", identity: nil, availableModels: [], updateAdvisory: nil, diagnoses: [])
                if await sent.done { card.pendingUpdate = queued }
                return [card]
            },
            update: { _, _ in await sent.send(); throw URLError(.networkConnectionLost) },
            queued: { _, _, _, _ in queued },
            pause: { _ in try? await Task.sleep(for: .seconds(60)) })
        await model.open(requests, others: [])
        model.update("codex")
        try await until { model.results["codex"] == queued }
        XCTAssertTrue(model.updating.contains("codex"))
        model.close()
    }

    // Risk: a line crosses a time without samples or a restart, or memory in use takes two moments.
    func testATrendBreaksWhereTheMachineWasNotRead() {
        func points(_ values: [(Double, Double?, String)]) -> [VPSHistory.Point] { values.map { .init(timestamp: $0.0, value: $0.1, bootId: $0.2) } }
        let trends = VPSTrends(["cpu_percent": points([(0, 1, "a"), (15, 2, "a"), (60, 3, "a"), (75, nil, "a"), (90, 4, "a"), (105, 5, "b")]),
                                "memory_total_bytes": points([(0, 10, "a"), (15, 10, "a"), (30, 10, "a")]),
                                "memory_available_bytes": points([(0, 4, "a"), (30, 3, "a")])], window: .minutes, start: 0, end: 300)
        XCTAssertEqual(trends[.cpu]?.primary.map { $0.map(\.value) }, [[1, 2], [3], [4], [5]])
        XCTAssertEqual(trends[.memory]?.primary.map { $0.map(\.value) }, [[6], [7]])
        XCTAssertEqual(trends[.cpu]?.primary.first?.last?.x, 0.05)
    }

    // Risk: rows of one name add up wrong, change places at each sample, or hide a new busy process.
    func testProcessesOfOneNameAreOneRowThatKeepsItsPlace() throws {
        func process(_ pid: Int, _ name: String, _ cpu: String, _ memory: Int) -> String {
            #"{"identity":{"boot_id":"b","pid":\#(pid),"start_ticks":1},"name":"\#(name)","metrics":{"cpu_percent":{"value":\#(cpu),"unit":"%","reason":null},"rss_bytes":{"value":\#(memory),"unit":"bytes","reason":null}}}"#
        }
        func groups(_ rows: [String], shown: [String] = [], top: Int = 20) throws -> [VPSProcessGroup] {
            VPSProcessGroup.all(try APIClient.decoder().decode([VPSProcess].self, from: Data("[\(rows.joined(separator: ","))]".utf8)), cores: 4, shown: shown, top: top)
        }
        let first = try groups([process(1, "node", "40", 100), process(2, "node", "20", 50), process(3, "codex", "80", 10), process(4, "sh", "null", 1)])
        XCTAssertEqual(first, [.init(name: "codex", count: 1, cpu: 20, memory: 10, partial: false), .init(name: "node", count: 2, cpu: 15, memory: 150, partial: false),
                               .init(name: "sh", count: 1, cpu: nil, memory: 1, partial: true)])
        let next = try groups([process(1, "node", "90", 100), process(3, "codex", "8", 10), process(5, "git", "99", 1)], shown: first.map(\.name))
        XCTAssertEqual(next.map(\.name), ["codex", "node", "git"])
        let short = try groups([process(1, "node", "90", 100), process(3, "codex", "8", 10), process(5, "git", "99", 1)], shown: ["codex", "node"], top: 2)
        XCTAssertEqual(short.map(\.name), ["node", "git", "codex"])
    }

    @MainActor private func until(_ done: () -> Bool) async throws {
        for _ in 0..<500 where !done() { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertTrue(done())
    }
}

@MainActor private final class SignInHome {
    var log: [String] = []
    var refusesSignOut: Set<String> = []
    var running: Set<String> = []
    var confirms = true
    var onStart: () -> Void = {}

    private func signIn(_ machine: String, _ state: String) -> BackendSignIn {
        .init(sessionId: "s-" + machine, state: state, verificationUrl: nil, userCode: "ABCD", detail: nil, accountLabel: "ana@work.example")
    }
    var requests: BackendSignInRequests {
        BackendSignInRequests(
            install: { _, _ in .init(outcome: "succeeded", detail: "Installed.") },
            start: { id in await MainActor.run { self.log.append("start " + id); self.running.insert(id); self.onStart(); return self.signIn(id, "pending") } },
            read: { id in await MainActor.run { self.running.contains(id) ? self.signIn(id, self.confirms ? "confirmed" : "pending") : nil } },
            cancel: { id, session in await MainActor.run { self.log.append("cancel \(id) \(session)"); return nil } },
            answer: { _, _, _ in nil },
            signOut: { id in try await MainActor.run { self.log.append("out " + id); if self.refusesSignOut.contains(id) { throw APIError(status: 409, message: "Busy.") } } },
            login: { _ in nil },
            pause: { _ in await Task.yield() })
    }
    func run(_ action: BackendSignInAction, on ids: [String]) -> BackendSignInRun {
        let card = BackendCard(backendKey: "codex", installed: true, version: nil, identity: nil, availableModels: [], updateAdvisory: nil, diagnoses: [])
        return BackendSignInRun(backend: "codex", action: action, machines: ids.map { .init(machineID: $0, name: $0, available: true, card: card) },
                                requests: requests) { self.log.append("reload " + $0) }
    }
}

private actor Installs {
    private(set) var numbers: [String] = []
    func install(_ machine: String, _ number: String) throws -> BackendUpdate {
        if machine == "refuses" { throw APIError(status: 503, message: "The machine is away.") }
        numbers.append(number)
        if numbers.count == 1 { throw URLError(.networkConnectionLost) }
        return numbers.count == 2 ? .init(outcome: "queued", detail: "Installing") : .init(outcome: "succeeded", detail: "Installed.")
    }
}

private actor SentUpdate {
    private(set) var done = false
    func send() { done = true }
}

private final class SkillStub: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var stored = ""
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "skill.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var data = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var bytes = [UInt8](repeating: 0, count: 4096)
            while case let count = stream.read(&bytes, maxLength: bytes.count), count > 0 { data.append(contentsOf: bytes.prefix(count)) }
        }
        let body = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        let from = (body?["edited_from"] as? [String: String])?["markdown_body"]
        var status = 409, answer = #"{"error":{"code":"revision_conflict","message":"This skill changed since you opened it.","detail":{}}}"#
        if request.httpMethod == "PATCH", request.url?.path == "/api/skills/garden", from == Self.stored, let text = body?["markdown_body"] as? String {
            Self.stored = text; status = 200; answer = "{}"
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class SlowMachineStub: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "slow.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let signedOut = request.url!.query?.contains("machine_id=out") == true
        var status = 200, body = #"{"sign_in":null}"#
        switch (request.httpMethod, request.url!.path) {
        case ("DELETE", "/api/conversation/backends/codex/sign-in"): status = 504; body = #"{"detail":"The selected machine did not answer."}"#
        case ("POST", "/api/conversation/backends/codex/sign-in"): body = #"{"sign_in":{"session_id":"s1","state":"confirmed","account_label":"ben@work.example"}}"#
        case ("GET", "/api/conversation/backends"):
            body = #"{"backends":[{"backend_key":"codex","installed":true,"available_models":[],"diagnoses":[],"identity":{"status":"\#(signedOut ? "unauthenticated" : "authenticated")"}}]}"#
        default: break
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}

    // Risk: the row names the wrong mode, or tells the person that a working agent has the new mode when it does not.
    @MainActor func testAProgramShowsItsOwnModesAndWhatAChangeDoes() async throws {
        func answer(_ mode: String, working: Int, waits: String = "{}") throws -> AgentPrograms {
            let json = #"{"programs":[{"program":"claude","label":"Claude Code","modes":[{"id":"default","label":"Manual","detail":"Asks before edits.","acts":"asks","needs_sandbox":true},{"id":"bypass","label":"Bypass permissions","detail":"Never asks.","acts":"free"}],"mode":"\#(mode)","detail":"x","installed":true,"working":\#(working),"takes_change":"now","missing_sandbox":[{"computer":"Studio","tools":["bubblewrap","socat"],"install_command":"apt install socat"}]}],"waits_for_next_message":\#(waits)}"#
            return try APIClient.decoder().decode(AgentPrograms.self, from: Data(json.utf8))
        }
        let program = try XCTUnwrap(answer("bypass", working: 3).programs.first)
        XCTAssertEqual(program.chosen?.label, "Bypass permissions")
        XCTAssertEqual(program.sandboxNotes, [])
        XCTAssertEqual(program.with(mode: "default").detail, "Asks before edits.")
        XCTAssertEqual(program.with(mode: "default").sandboxNotes.map { $0.words(for: program.label) },
                       ["Claude Code's own sandbox is not set up on Studio, so it asks before almost everything there."])
        XCTAssertEqual([0, 1, 3].map { program.afterTheChange(late: $0) },
                       ["3 agents are at work. The new mode counts now.", "3 agents are at work. 1 takes the new mode after it finishes what it does now.",
                        "3 agents are at work. They take the new mode after they finish what they do now."])
        XCTAssertNil(try answer("default", working: 0).programs.first?.afterTheChange(late: 0))
        XCTAssertNil(try answer("future", working: 0).programs.first?.chosen)
    }
}
