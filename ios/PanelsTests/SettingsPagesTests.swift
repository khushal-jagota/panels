import XCTest
@testable import Panels

final class SettingsPagesTests: XCTestCase {
    // Risk: the page reads another format than the server sends, or tells the time of this
    // iPhone's own time zone.
    func testSchedulesReadTheServersFormatInTheirOwnTimeZone() throws {
        let json = #"""
        [{"manager":"The Boss","manager_id":"chief","schedules":[
          {"name":"Week plan","kind":"wake","timing":{"zone":"America/New_York","times":["08:30"],"repeat":{"weekly":["monday","friday"]}},"next_at":1783341000,"last_at":1782995400,"result":"sent","reason":null},
          {"name":"One check","kind":"ticket","timing":{"zone":"Europe/London","times":["09:00"],"repeat":{"once":"2026-07-04"}},"next_at":null,"last_at":1783152000,"result":"failed","reason":"The Manager is archived."},
          {"name":"New","kind":"ticket","timing":{"zone":"UTC","times":["07:00","19:00"],"repeat":{"daily":true}},"next_at":1783148400,"last_at":null,"result":null,"reason":null}]}]
        """#
        let rows = try XCTUnwrap(APIClient.decoder().decode([ScheduleGroup].self, from: Data(json.utf8)).first).schedules
        XCTAssertEqual(rows.map(\.line), ["Manager wake · Mondays and Fridays at 08:30 · New York", "Ticket · Once · London", "Ticket · Daily at 07:00 and 19:00 · UTC"])
        XCTAssertEqual(rows.map(\.next), ["Next · Mon, Jul 6 at 08:30", "No further runs", "Next · Sat, Jul 4 at 07:00"])
        XCTAssertEqual(rows.map(\.last), ["Jul 2 at 08:30 · Note sent", "Jul 4 at 09:00 · Failed. The Manager is archived.", nil])
        XCTAssertEqual(rows.map(\.failed), [false, true, false])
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
                       "Signed in as ana@work.example on in · Signed out on out · Sign-in not confirmed on unsure · away is away")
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
    func run(_ action: BackendSignInAction, on ids: [String]) -> BackendSignInRun {
        let card = BackendCard(backendKey: "codex", installed: true, version: nil, identity: nil, availableModels: [], updateAdvisory: nil, diagnoses: [])
        let requests = BackendSignInRequests(
            start: { id in await MainActor.run { self.log.append("start " + id); self.running.insert(id); self.onStart(); return self.signIn(id, "pending") } },
            read: { id in await MainActor.run { self.running.contains(id) ? self.signIn(id, self.confirms ? "confirmed" : "pending") : nil } },
            cancel: { id, session in await MainActor.run { self.log.append("cancel \(id) \(session)"); return nil } },
            answer: { _, _, _ in nil },
            signOut: { id in try await MainActor.run { self.log.append("out " + id); if self.refusesSignOut.contains(id) { throw APIError(status: 409, message: "Busy.") } } },
            pause: { _ in await Task.yield() })
        return BackendSignInRun(backend: "codex", action: action, machines: ids.map { .init(machineID: $0, name: $0, available: true, card: card) },
                                requests: requests) { self.log.append("reload " + $0) }
    }
}
