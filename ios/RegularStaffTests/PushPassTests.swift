import CryptoKit
import XCTest
import UserNotifications
import os
@testable import RegularStaff

/// The push service and the homes behind one stand-in. It refuses what the real service refuses: a
/// wrong form, a lower revision, another phone key, a missing proof, and a pass that was deleted.
private final class PushStandIn: Sendable {
    struct Call: @unchecked Sendable {
        let method: String, host: String, path: String, body: String
        let authorization: String?
        var fields: [String: Any] { (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any] ?? [:] }
        var addresses: [String: [String: String]] { fields["addresses"] as? [String: [String: String]] ?? [:] }
        var id: String { String(path.split(separator: "/").last ?? "") }
        var key: String { String((authorization ?? "").dropFirst("Bearer ".count)) }
        func address(_ kind: String) -> [String: String]? { addresses[kind] }
    }
    struct Pass { var key: String, revision: Int, body: String, addresses: [String: [String: String]], deleted: Bool }
    struct State {
        var calls: [Call] = []
        var passes: [String: Pass] = [:]
        var ways: [String: String] = [:]
        /// How often each home registered each address.
        var versions: [String: Int] = [:]
        var down = Set<String>()
        /// The service saves the pass, but its answer does not arrive.
        var losesAnswers = false
        /// The service asks the phone to wait an hour before it deletes these passes.
        var busy = Set<String>()
        /// The service answers these methods with a limit, or with "bad_request".
        var limits = Set<String>()
        /// The service answers these methods with a fault that states no wait.
        var faults = Set<String>()
        var refuses = Set<String>()
        /// A registration at this host gets its answer only at `release`. The service also takes a
        /// pass only then, so a later delete can overtake it.
        var held: String?
        var waiting: [Call] = []
    }
    static let service = "push.regularstaff.com"
    static let devices = "/api/notifications/apns/devices"
    static let cards = "/api/notifications/apns/live-activity"
    let state = OSAllocatedUnfairLock(uncheckedState: State())

    func start() {
        HomesStub.reset()
        HomesStub.answer { [self] in answer($0) }
    }
    func release() {
        set { state in
            state.held = nil
            for call in state.waiting { _ = Self.take(call, &state) }
            state.waiting = []
        }
        HomesStub.release("PUT")
    }
    static func proof(of token: String) -> String {
        SHA256.hash(data: Data(token.utf8)).map { String(format: "%02x", $0) }.joined()
    }
    func set(_ change: (inout State) -> Void) { state.withLockUnchecked { change(&$0) } }
    var passes: [String: Pass] { state.withLockUnchecked { $0.passes } }
    func calls(_ method: String? = nil, _ host: String? = nil, _ path: String = "") -> [Call] {
        state.withLockUnchecked { $0.calls }.filter { (method == nil || $0.method == method) && (host == nil || $0.host == host) && $0.path.hasPrefix(path) }
    }

    private func answer(_ request: URLRequest) -> HomesStub.Answer {
        let url = request.url!, host = url.host ?? "", method = request.httpMethod ?? "GET"
        let call = Call(method: method, host: host, path: url.path, body: Self.body(request),
                        authorization: request.value(forHTTPHeaderField: "Authorization"))
        return state.withLockUnchecked { state in
            // The app checks the version of a home before other requests.
            if url.path != "/api/meta" { state.calls.append(call) }
            if state.down.contains(host) { return .fails(.timedOut) }
            guard host == Self.service else {
                if url.path == "/api/notifications/settings" {
                    return .json(state.ways[host].map { #"{"subjects":[],"iphone_push":"\#($0)"}"# } ?? #"{"subjects":[]}"#)
                }
                let row = host + " " + (call.fields["device_token"] as? String ?? "")
                if url.path == Self.devices { state.versions[row] = method == "PUT" ? (state.versions[row] ?? 0) + 1 : nil }
                let answer = #"{"registered":true,"removed":true,"applied":true,"generation":0,"registration_version":\#(state.versions[row] ?? 1)}"#
                return method == "PUT" && url.path == Self.devices && state.held == host ? .held(answer) : .json(answer)
            }
            if state.limits.contains(method) { return .location(429, #"{"code":"limit","retry_after":3600}"#, nil) }
            if state.faults.contains(method) { return .location(503, #"{"code":"unavailable"}"#, nil) }
            if state.refuses.contains(method) { return .location(400, #"{"code":"bad_request"}"#, nil) }
            if url.path == "/v1/proofs" {
                let token = call.fields["token"] as? String
                return method == "POST" && call.authorization == nil && call.fields.count == 1 && token?.wholeMatch(of: /([0-9a-f]{2}){32,256}/) != nil
                    ? .json(#"{"code":"asked"}"#) : .location(400, #"{"code":"bad_request"}"#, nil)
            }
            let id = call.id, key = call.key
            guard id.wholeMatch(of: /[0-9a-f]{32}/) != nil, key.wholeMatch(of: /[0-9a-f]{64}/) != nil,
                  method == "DELETE" ? call.body.isEmpty : Self.isPass(call) else { return .location(400, #"{"code":"bad_request"}"#, nil) }
            if state.busy.contains(id) { return .location(503, #"{"code":"unavailable","retry_after":3600}"#, nil) }
            if method == "DELETE" {
                if let pass = state.passes[id], pass.key != key { return .location(403, #"{"code":"wrong_key"}"#, nil) }
                state.passes[id]?.deleted = true
                return .json(#"{"code":"deleted"}"#)
            }
            if state.held == host {
                state.waiting.append(call)
                return .held(#"{"code":"saved"}"#)
            }
            return Self.take(call, &state)
        }
    }

    private static func take(_ call: Call, _ state: inout State) -> HomesStub.Answer {
        let id = call.id, key = call.key, pass = state.passes[id]
        if let pass, pass.key != key { return .location(403, #"{"code":"wrong_key"}"#, nil) }
        let revision = call.fields["revision"] as? Int ?? 0
        if pass?.deleted == true || (pass == nil && revision > 1) { return .location(410, #"{"code":"deleted"}"#, nil) }
        if let pass, revision < pass.revision || (revision == pass.revision && call.addresses != pass.addresses) {
            return .location(409, #"{"code":"old_revision","revision":\#(pass.revision)}"#, nil)
        }
        let token = call.address("alert")?["token"] ?? ""
        if pass?.addresses["alert"]?["token"] != token, call.fields["proof"] as? String != Self.proof(of: token) {
            return .location(403, #"{"code":"proof_needed"}"#, nil)
        }
        state.passes[id] = Pass(key: key, revision: revision, body: call.body, addresses: call.addresses, deleted: false)
        if state.losesAnswers { return .fails(.networkConnectionLost) }
        return .json(#"{"code":"saved"}"#)
    }

    private static func isPass(_ call: Call) -> Bool {
        guard call.body.utf8.count <= 8192, Set(call.fields.keys).subtracting(["proof"]) == ["revision", "addresses"], let revision = call.fields["revision"] as? Int, revision >= 1,
              let addresses = call.fields["addresses"] as? [String: [String: String]], addresses["alert"] != nil,
              Set(addresses.keys).isSubset(of: ["alert", "card_start", "card_update"]) else { return false }
        return Set(addresses.values.map { $0["address"] }).count == addresses.count && Set(addresses.values.map { $0["token"] }).count == addresses.count
            && addresses.values.allSatisfy {
                Set($0.keys) == ["address", "token"] && $0["address"]?.wholeMatch(of: /[0-9a-f]{64}/) != nil
                    && $0["token"]?.wholeMatch(of: /([0-9a-f]{2}){32,256}/) != nil
            }
    }

    private static func body(_ request: URLRequest) -> String {
        if let body = request.httpBody { return String(decoding: body, as: UTF8.self) }
        guard let stream = request.httpBodyStream else { return "" }
        stream.open(); defer { stream.close() }
        var body = Data(), buffer = [UInt8](repeating: 0, count: 1024)
        while case let count = stream.read(&buffer, maxLength: buffer.count), count > 0 { body.append(buffer, count: count) }
        return String(decoding: body, as: UTF8.self)
    }
}

/// Time stands still until the test moves it.
private final class TestClock: Sendable {
    private struct State {
        var now = Date(timeIntervalSinceReferenceDate: 800_000_000)
        var sleepers: [UUID: (end: Date, continuation: CheckedContinuation<Void, any Error>)] = [:]
    }
    private let state = OSAllocatedUnfairLock(uncheckedState: State())
    var now: Date { state.withLockUnchecked { $0.now } }
    /// Seconds that are left of each sleep.
    var waits: [Double] { state.withLockUnchecked { state in state.sleepers.values.map { $0.end.timeIntervalSince(state.now) }.sorted() } }

    func sleep(_ seconds: Double) async throws {
        let id = UUID()
        try await withTaskCancellationHandler {
            try await withCheckedThrowingContinuation { continuation in
                state.withLockUnchecked { $0.sleepers[id] = ($0.now.addingTimeInterval(seconds), continuation) }
                if Task.isCancelled { end(id) }
            }
        } onCancel: { end(id) }
    }
    func advance(_ seconds: Double) {
        let done = state.withLockUnchecked { state in
            state.now += seconds
            let done = state.sleepers.filter { $0.value.end <= state.now }
            for id in done.keys { state.sleepers[id] = nil }
            return done.values.map(\.continuation)
        }
        done.forEach { $0.resume() }
    }
    func stop() { state.withLockUnchecked { Array($0.sleepers.keys) }.forEach(end) }
    private func end(_ id: UUID) {
        state.withLockUnchecked { $0.sleepers.removeValue(forKey: id) }?.continuation.resume(throwing: CancellationError())
    }
}

@MainActor final class PushPassTests: XCTestCase {
    private var clock: TestClock!
    private var push: PushStandIn!
    private var storage: PushPassStorage!
    private var defaults: UserDefaults!
    private var suite = ""
    private var session: URLSession!
    private var permission = OSAllocatedUnfairLock(initialState: UNAuthorizationStatus.authorized)
    private let registered = "This device is registered for notifications."
    private let fern = URL(string: "https://fern-pass.invalid")!
    private let oak = URL(string: "https://oak-pass.invalid")!

    override func setUp() async throws {
        suite = "push-pass-\(UUID().uuidString)"
        defaults = UserDefaults(suiteName: suite)
        storage = .memory()
        // This iPhone has its proof.
        try storage.write(PushPasses(proof: PushProof(token: appleToken(0xA1), value: PushStandIn.proof(of: appleToken(0xA1)))))
        clock = TestClock()
        session = HomesStub.session()
        permission = OSAllocatedUnfairLock(initialState: .authorized)
        push = PushStandIn()
        push.start()
        push.set { $0.ways = ["fern-pass.invalid": "service", "oak-pass.invalid": "service"] }
    }
    override func tearDown() async throws {
        clock.stop()
        HomesStub.reset()
        UserDefaults().removePersistentDomain(forName: suite)
    }

    private func start(token: UInt8? = 0xA1, server: URL? = nil, deliveredProof: String? = nil) -> NotificationController {
        let permission = permission
        let controller = NotificationController(registrationEnabled: true, defaults: defaults, passStorage: storage, pushServiceSession: session,
            notificationAuthorization: { permission.withLock { $0 } }, bundleIdentifier: { "app.regularstaff.test" }, selectedServer: { server },
            takeDeliveredProof: { deliveredProof }, now: { [clock] in clock!.now }, sleep: { [clock] in try await clock!.sleep($0) })
        if let token { controller.receivedDeviceToken(Data(repeating: token, count: 32)) }
        return controller
    }
    private func client(_ home: URL) -> APIClient { APIClient(baseURL: home, session: session) }
    /// The person opens the app at this home. A new address is a change that no home announced.
    private func open(_ controller: NotificationController, at home: URL, id: String? = nil) async throws {
        if SettingsServerAddress.saved(in: defaults) != home {
            let proof = HomeLocation(address: home, id: id ?? home.host() ?? "", number: 0)
            try SettingsServerAddress.select(SavedHome(address: home, location: proof), in: defaults)
        }
        await controller.refresh(using: client(home))
    }
    private func openWithoutID(_ controller: NotificationController, at home: URL) async throws {
        try SettingsServerAddress.select(SavedHome(address: home, location: nil), in: defaults)
        await controller.refresh(using: client(home))
    }
    /// The home in use announces its move.
    private func move(_ controller: NotificationController, to home: URL) async throws {
        let saved = try XCTUnwrap(SettingsServerAddress.selection(in: defaults)), known = try XCTUnwrap(saved.location)
        try SettingsServerAddress.confirm(HomeLocation(address: home, id: known.id, number: known.number + 1), replacing: saved, in: defaults)
        await controller.refresh(using: client(home))
    }
    private func appleToken(_ byte: UInt8) -> String { String(repeating: String(format: "%02x", byte), count: 32) }
    private func waitFor(_ what: String, _ predicate: () -> Bool, line: UInt = #line) async throws {
        for _ in 0..<2_000 {
            if predicate() { return }
            try? await Task.sleep(for: .milliseconds(1))
        }
        XCTFail(what, line: line)
        throw URLError(.timedOut)
    }
    private func lastRenewal(_ date: Date) throws {
        var all = try storage.read()
        for index in all.passes.indices { all.passes[index].renewedAt = date }
        try storage.write(all)
    }
    private var aDayAgo: Date { clock.now.addingTimeInterval(-86_401) }
    /// The settings as a build with the old product name left them, after the first start of this one.
    private func updateFromTheEarlierName() throws {
        let saved = try XCTUnwrap(defaults.persistentDomain(forName: suite))
        for (key, value) in saved where key.hasPrefix(EarlierNames.settingsPrefix) {
            defaults.removeObject(forKey: key)
            defaults.set(value, forKey: EarlierNames.earlierSettingsPrefix + key.dropFirst(EarlierNames.settingsPrefix.count))
        }
        EarlierNames.moveSettings(in: defaults, domain: suite)
        XCTAssertEqual(defaults.persistentDomain(forName: suite) as NSDictionary?, saved as NSDictionary)
    }
    private func settle() async throws { try await Task.sleep(for: .milliseconds(30)) }

    /// Risk: a home that uses the service learns the Apple token, or gets an address that the
    /// service does not know.
    func testTheServiceKnowsEachAddressBeforeTheHomeAndTheHomeNeverSeesTheAppleToken() async throws {
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.calls().prefix(3).map { $0.method + " " + $0.host }, ["GET fern-pass.invalid", "PUT push.regularstaff.com", "PUT fern-pass.invalid"])
        let pass = try XCTUnwrap(push.calls("PUT", PushStandIn.service).first)
        let device = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).first)
        let address = try XCTUnwrap(pass.address("alert")?["address"])
        XCTAssertEqual(pass.address("alert")?["token"], appleToken(0xA1))
        XCTAssertNotNil(address.wholeMatch(of: /[0-9a-f]{64}/))
        XCTAssertNotNil(pass.path.wholeMatch(of: /\/v1\/passes\/[0-9a-f]{32}/))
        XCTAssertEqual(device.fields["device_token"] as? String, address)
        let key = try XCTUnwrap(device.fields["message_key"] as? String)
        XCTAssertNotNil(key.wholeMatch(of: /[0-9a-f]{64}/))
        XCTAssertFalse(pass.body.contains(key), "The service never gets the message key")

        // A card start and one card.
        try await waitFor("the first card report") { push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).count == 1 }
        var tokens = LiveActivityTokens(pushToStart: appleToken(0xC0), activities: [.init(id: "card", generation: 1, state: "active")],
                                        selectedActivityID: "card", updateToken: appleToken(0xD0))
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the card tokens") { push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).count == 2 }
        let cards = try XCTUnwrap(push.calls("PUT", PushStandIn.service).last), report = try XCTUnwrap(push.calls().last)
        XCTAssertEqual(cards.address("card_start")?["token"], appleToken(0xC0))
        XCTAssertEqual(report.fields["push_to_start_token"] as? String, cards.address("card_start")?["address"])
        XCTAssertEqual(report.fields["update_token"] as? String, cards.address("card_update")?["address"])
        XCTAssertEqual(report.fields["device_token"] as? String, address)
        XCTAssertNil(report.fields["message_key"])

        // A new token of the card gets a new address, and the other addresses stay.
        tokens.updateToken = appleToken(0xE0)
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the new card token") { push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).count == 3 }
        let renewed = try XCTUnwrap(push.calls("PUT", PushStandIn.service).last)
        XCTAssertNotEqual(renewed.address("card_update")?["address"], cards.address("card_update")?["address"])
        XCTAssertEqual(renewed.address("card_start"), cards.address("card_start"))
        XCTAssertEqual(renewed.address("alert"), cards.address("alert"))

        // At the next start ActivityKit has given no token yet. The renewal must not delete the cards.
        try lastRenewal(aDayAgo)
        let next = start()
        try await open(next, at: fern)
        let restarted = try XCTUnwrap(push.calls("PUT", PushStandIn.service, pass.path).dropFirst(3).first)
        XCTAssertEqual(restarted.address("card_update"), renewed.address("card_update"))

        // A new Apple token gets a new address in the same pass.
        next.receivedDeviceToken(Data(repeating: 0xB2, count: 32))
        try await waitFor("the question for a proof") { next.registrationMessage.hasPrefix("Waiting for Apple") }
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count, 2, "The home keeps the old registration meanwhile")
        await next.receivedProof(PushStandIn.proof(of: appleToken(0xB2)))
        try await waitFor("the new Apple token") { push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count == 3 }
        let device2 = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
        XCTAssertNotEqual(device2.fields["device_token"] as? String, address)
        XCTAssertEqual(device2.fields["message_key"] as? String, key)
        XCTAssertEqual(push.passes.count, 1)
        for secret in [appleToken(0xA1), appleToken(0xB2), appleToken(0xC0), appleToken(0xD0), appleToken(0xE0)] {
            XCTAssertFalse(push.calls(nil, "fern-pass.invalid").contains { $0.body.contains("\"\(secret)\"") })
        }
    }

    /// Risk: a failed read of the home counts as "direct" and gives it the Apple token, or the home
    /// gets an address that the service did not take.
    func testNothingGoesToTheHomeUntilTheHomeAndTheServiceAnswer() async throws {
        push.set { $0.down = ["fern-pass.invalid"] }
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertTrue(push.calls("PUT").isEmpty)

        push.set { $0.down = [PushStandIn.service] }
        try await open(controller, at: fern)
        XCTAssertEqual(push.calls("PUT", PushStandIn.service).count, 1)
        XCTAssertTrue(push.calls("PUT", "fern-pass.invalid").isEmpty)
        XCTAssertNotEqual(controller.registrationMessage, registered)

        push.set { $0.down = [] }
        try await open(controller, at: fern)
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.passes.count, 1, "The retry uses the pass that was saved before the first try")
    }

    /// Risk: a home that sends directly, or that an update took back, loses its notifications, or
    /// keeps a pass that nobody deletes. An update of the app from the old product name is the same.
    func testADirectHomeGetsTheAppleTokenAndAHomeThatIsOffGetsNothing() async throws {
        try await open(start(), at: fern)
        for way in ["direct", nil] {
            push.set { $0.ways["fern-pass.invalid"] = way }
            let controller = start()
            try await open(controller, at: fern)
            XCTAssertEqual(controller.registrationMessage, registered)
            let device = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
            XCTAssertEqual(device.fields as? [String: String], ["device_token": appleToken(0xA1), "bundle_id": "app.regularstaff.test", "environment": "development"])
        }
        try await waitFor("the delete of the pass") { push.passes.values.allSatisfy(\.deleted) }
        XCTAssertEqual(push.passes.count, 1)

        let before = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices)
        try updateFromTheEarlierName()
        let updated = start()
        try await open(updated, at: fern)
        XCTAssertEqual(updated.registrationMessage, registered)
        let after = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices)
        XCTAssertEqual(after.count, before.count + 1)
        XCTAssertEqual(after.last?.fields as? [String: String], before.last?.fields as? [String: String])
        XCTAssertTrue(push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).isEmpty)

        push.set { $0.ways["fern-pass.invalid"] = "service" }
        try await open(start(), at: fern)
        let sent = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count
        push.set { $0.ways["fern-pass.invalid"] = "off" }
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertEqual(controller.registrationMessage, "This home sends no iPhone notifications.")
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count, sent)
        try await waitFor("the delete of the second pass") { push.passes.count == 2 && push.passes.values.allSatisfy(\.deleted) }
    }

    /// Risk: the home that the person left is off and can still send, or the app warns although the
    /// service already took the right back.
    func testALeftHomeLosesItsRightWhenItIsOffAndTheWarningWaitsForTheServiceOnly() async throws {
        let first = start()
        try await open(first, at: fern)
        push.set { $0.down = ["fern-pass.invalid"] }
        try await open(first, at: oak)
        try await waitFor("the request to the old home") { !push.calls("DELETE", "fern-pass.invalid").isEmpty }
        try await waitFor("the delete of the old pass") { push.passes.values.filter(\.deleted).count == 1 }
        try await settle()
        XCTAssertNil(first.leftHomeStillNotifies)
        XCTAssertEqual(first.registrationMessage, registered)

        push.set { $0.down = ["oak-pass.invalid", PushStandIn.service] }
        try await open(first, at: fern)
        try await waitFor("the warning") { first.leftHomeStillNotifies == oak }
        XCTAssertTrue(first.waitsForPushService(oak))

        push.set { $0.down = [] }
        try await open(start(), at: fern)
        try await waitFor("the second delete") { push.passes.values.filter(\.deleted).count == 2 }
        XCTAssertEqual(push.passes.count, 3, "The person came back, so this home has a new pass")
    }

    /// Risk: Turn off depends on the home, or Turn on uses the secrets that were taken back.
    func testTurnOffDeletesThePassAndTurnOnMakesNewSecrets() async throws {
        let controller = start()
        try await open(controller, at: fern)
        push.set { $0.down = ["fern-pass.invalid", PushStandIn.service] }
        await controller.turnOff()
        XCTAssertTrue(controller.homeStillNotifies)
        XCTAssertTrue(controller.waitsForPushService(fern))

        push.set { $0.down = ["fern-pass.invalid"] }
        try await open(controller, at: fern)
        try await waitFor("the delete") { push.passes.values.allSatisfy(\.deleted) && !controller.homeStillNotifies }

        push.set { $0.down = [] }
        await controller.turnOn()
        try await waitFor("the new registration") { controller.registrationMessage == registered && push.passes.values.contains { !$0.deleted } }
        let devices = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices)
        XCTAssertNotEqual(devices.first?.fields["message_key"] as? String, devices.last?.fields["message_key"] as? String)
    }

    func testAWithdrawnPermissionDeletesThePassAndAsksTheHome() async throws {
        let controller = start()
        try await open(controller, at: fern)
        permission.withLock { $0 = .denied }
        try await open(controller, at: fern)
        XCTAssertEqual(push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).count, 1)
        try await waitFor("the delete") { push.passes.values.allSatisfy(\.deleted) }
    }

    /// Risk: Remove erases the only secret that can take the right back, or keeps the name of a home.
    func testAFailedDeleteSurvivesRemoveAndNamesNoHome() async throws {
        let controller = start()
        try await open(controller, at: fern)
        push.set { $0.down = ["fern-pass.invalid", PushStandIn.service] }
        controller.forgetHomes()
        try controller.forgetPasses()
        try await waitFor("the failed delete") { !push.calls("DELETE", PushStandIn.service).isEmpty }
        let kept = try storage.read()
        XCTAssertTrue(kept.passes.isEmpty)
        XCTAssertEqual(kept.deletes.count, 1)
        XCTAssertFalse(String(decoding: try JSONEncoder().encode(kept), as: UTF8.self).contains("fern"))

        push.set { $0.down = [] }
        UserDefaults().removePersistentDomain(forName: suite)
        await start(token: nil).sendPassDeletes()
        XCTAssertTrue(push.passes.values.allSatisfy(\.deleted))
        XCTAssertTrue(try storage.read().deletes.isEmpty)
    }

    func testAMovedHomeKeepsItsPass() async throws {
        let new = URL(string: "https://fern-new.invalid")!
        push.set { $0.ways["fern-new.invalid"] = "service" }
        let controller = start()
        try await open(controller, at: fern)
        try await move(controller, to: new)
        try await settle()
        XCTAssertEqual(push.passes.count, 1)
        XCTAssertTrue(push.calls("DELETE").isEmpty)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["message_key"] as? String,
                       push.calls("PUT", "fern-new.invalid", PushStandIn.devices).last?.fields["message_key"] as? String)
    }

    func testAnotherHomeAtAnEarlierAddressGetsItsOwnPass() async throws {
        let new = URL(string: "https://fern-new.invalid")!
        push.set { $0.ways["fern-new.invalid"] = "service" }
        let controller = start()
        try await open(controller, at: fern)
        try await move(controller, to: new)
        let first = try XCTUnwrap(push.calls("PUT", "fern-new.invalid", PushStandIn.devices).last)

        push.set { $0.down = ["fern-new.invalid", PushStandIn.service] }
        try await open(controller, at: fern, id: "elm")
        try await waitFor("the warning about the first home") { controller.leftHomeStillNotifies == new }

        push.set { $0.down = ["fern-new.invalid"] }
        try await open(controller, at: fern)
        try await waitFor("the end of the first pass") { push.passes.values.filter(\.deleted).count == 1 }
        XCTAssertEqual(push.passes.values.filter { !$0.deleted }.count, 1)
        let second = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
        XCTAssertNotEqual(first.fields["message_key"] as? String, second.fields["message_key"] as? String)
        XCTAssertNotEqual(first.fields["device_token"] as? String, second.fields["device_token"] as? String)
    }

    /// Risk: the stated ID of a home decides which pass it gets, or hides the home that the person left.
    func testEachChangeOfHomeMakesNewSecretsAlsoForTheSameID() async throws {
        func secrets(_ host: String) throws -> [String] {
            let device = try XCTUnwrap(push.calls("PUT", host, PushStandIn.devices).last)
            return try ["device_token", "message_key"].map { try XCTUnwrap(device.fields[$0] as? String) }
        }
        let controller = start()
        try await open(controller, at: fern, id: "fern")
        let first = try secrets("fern-pass.invalid"), firstPass = try XCTUnwrap(push.passes.keys.first)

        push.set { $0.down = ["fern-pass.invalid", PushStandIn.service] }
        try await open(controller, at: oak, id: "fern")
        try await waitFor("the warning about the first home") { controller.leftHomeStillNotifies == fern }
        XCTAssertEqual(try storage.read().deletes.map(\.id), [firstPass])

        push.set { $0.down = [] }
        let stops = push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).count
        try await open(controller, at: oak)
        try await waitFor("the stop and the delete") {
            push.passes[firstPass]?.deleted == true && push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).count > stops
        }
        let secondPass = try XCTUnwrap(storage.read().passes.first?.id)

        try await open(controller, at: fern, id: "fern")
        try await waitFor("the delete of the second pass") {
            push.passes[secondPass]?.deleted == true && !push.calls("DELETE", "oak-pass.invalid", PushStandIn.devices).isEmpty
        }
        XCTAssertEqual(Set(try first + secrets("oak-pass.invalid") + secrets("fern-pass.invalid")).count, 6)
        for call in push.calls(nil, "oak-pass.invalid") {
            for secret in first { XCTAssertFalse(call.body.contains(secret)) }
        }
    }

    /// Risk: each return takes a place in the daily limit of the service, or a failed renewal counts
    /// as one.
    func testAPassWithoutAChangeRenewsOnceADay() async throws {
        func renewals() -> Int { push.calls("PUT", PushStandIn.service).count }
        let controller = start()
        for _ in 0..<3 { try await open(controller, at: fern) }
        try await open(start(), at: fern)
        XCTAssertEqual(renewals(), 1)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count, 4, "The home still hears of each return")

        try lastRenewal(clock.now.addingTimeInterval(-86_000))
        try await open(controller, at: fern)
        XCTAssertEqual(renewals(), 1)
        // A clock that went back must not stop the renewals.
        for (index, date) in [aDayAgo, clock.now.addingTimeInterval(3_600)].enumerated() {
            try lastRenewal(date)
            for _ in 0..<2 { try await open(controller, at: fern) }
            XCTAssertEqual(renewals(), 2 + index)
        }

        try lastRenewal(aDayAgo)
        push.set { $0.down = [PushStandIn.service] }
        try await open(controller, at: fern)
        XCTAssertNotEqual(controller.registrationMessage, registered)
        push.set { $0.down = [] }
        for _ in 0..<2 { try await open(controller, at: fern) }
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(renewals(), 5, "One that failed, and one at the next return")
    }

    /// Risk: the service lost the pass and the home removed this iPhone, but the app waits a day.
    func testAHomeThatForgotThisIPhoneGetsANewPassAtTheNextReturn() async throws {
        for restarted in [false, true] {
            var controller = start()
            try await open(controller, at: fern)
            let lost = try XCTUnwrap(storage.read().passes.first?.id)
            push.set { $0.passes[lost] = nil; $0.versions = [:] }
            if restarted { controller = start() }
            let before = push.calls("PUT", PushStandIn.service).count
            try await open(controller, at: fern)
            XCTAssertEqual(controller.registrationMessage, registered)
            let new = try XCTUnwrap(storage.read().passes.first)
            XCTAssertNotEqual(new.id, lost)
            XCTAssertNotNil(push.passes[new.id])
            XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["message_key"] as? String, new.messageKey)
            XCTAssertEqual(push.calls("PUT", PushStandIn.service).count, before + 2, "The lost pass, then the new one")
        }
    }

    /// Risk: the service has the pass, but the phone does not know it and makes a second one.
    func testALostAnswerOfTheServiceKeepsThePass() async throws {
        push.set { $0.losesAnswers = true }
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertEqual(push.passes.count, 1)
        XCTAssertTrue(push.calls("PUT", "fern-pass.invalid").isEmpty)
        push.set { $0.losesAnswers = false }
        try await open(controller, at: fern)
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.passes.count, 1)
        let address = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["device_token"] as? String)
        XCTAssertTrue(try XCTUnwrap(push.passes.values.first).body.contains(address))
    }

    // MARK: Proof of this iPhone

    private func seedProof(_ value: String?, asked: Date) throws {
        try storage.write(PushPasses(proof: PushProof(token: appleToken(0xA1), value: value, asked: asked)))
    }
    private var questions: [PushStandIn.Call] { push.calls("POST", PushStandIn.service, "/v1/proofs") }

    /// Risk: a new iPhone never registers, asks Apple at each return, or gives its proof to a home.
    func testANewIPhoneWaitsForItsProofBeforeItRegisters() async throws {
        try storage.write(PushPasses())
        let proof = PushStandIn.proof(of: appleToken(0xA1))
        let controller = start()
        try await open(controller, at: fern)
        try await open(controller, at: fern)
        XCTAssertEqual(questions.map(\.body), [#"{"token":"\#(appleToken(0xA1))"}"#])
        XCTAssertTrue(push.calls("PUT").isEmpty)
        XCTAssertTrue(controller.registrationMessage.hasPrefix("Waiting for Apple"))

        // The app was closed when the alert arrived.
        let next = start(deliveredProof: proof)
        try await open(next, at: fern)
        XCTAssertEqual(next.registrationMessage, registered)
        XCTAssertEqual(questions.count, 1)
        XCTAssertEqual(push.calls("PUT", PushStandIn.service).first?.fields["revision"] as? Int, 1)
        XCTAssertFalse(push.calls(nil, "fern-pass.invalid").contains { $0.body.contains(proof) })
    }

    /// Risk: a wrong proof stays, or a failed first try leaves a number that the service refuses.
    func testAWrongProofIsReplacedAndTheNewPassKeepsItsFirstRevision() async throws {
        try seedProof(String(repeating: "0d", count: 32), asked: clock.now.addingTimeInterval(-700))
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertEqual(questions.count, 1)
        XCTAssertTrue(push.passes.isEmpty)
        await controller.receivedProof(PushStandIn.proof(of: appleToken(0xA1)))
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.calls("PUT", PushStandIn.service).prefix(2).map { $0.fields["revision"] as? Int }, [1, 1])
    }

    func testAStartWithoutAScreenNeverAsksAndAFutureQuestionCountsAsNone() async throws {
        try seedProof(nil, asked: clock.now.addingTimeInterval(86_400))
        let keeper = PushPassKeeper(storage: storage, session: session, now: { [clock] in clock!.now })
        for canAsk in [false, true] {
            do {
                _ = try await keeper.renew(for: UUID(), appleToken: appleToken(0xA1), canAsk: canAsk)
                XCTFail("There is no proof yet")
            } catch is PushPassKeeper.WaitsForProof {}
            XCTAssertEqual(questions.count, canAsk ? 1 : 0)
        }
    }

    /// Risk: an iPhone that no person holds asks for a proof.
    func testAnAppThatStartsWithoutAScreenNeverAsksForAProof() async throws {
        try storage.write(PushPasses())
        let location = HomeLocation(address: fern, id: "fern", number: 0)
        try SettingsServerAddress.select(SavedHome(address: fern, location: location), in: defaults)
        let controller = start(token: nil, server: fern)
        await controller.resumeWithoutScene()
        controller.receivedDeviceToken(Data(repeating: 0xA1, count: 32))
        try await waitFor("the end of the registration") { controller.registrationMessage.hasPrefix("Apple did not confirm") }
        XCTAssertTrue(questions.isEmpty)
        XCTAssertTrue(push.calls("PUT").isEmpty)
    }

    /// Risk: the app says that an alert is on its way when the service sent none, or it repeats a
    /// request that the service refused.
    func testARefusedRequestIsNotRepeatedAtEachReturn() async throws {
        for limited in [true, false] {
            func refuse(_ method: String) {
                push.set {
                    $0.limits = limited ? [method] : []
                    $0.refuses = limited ? [] : [method]
                    $0.calls = []
                }
            }
            try storage.write(PushPasses())
            refuse("POST")
            var controller = start()
            for _ in 0..<2 {
                try await open(controller, at: fern)
                XCTAssertTrue(controller.registrationMessage.hasPrefix("Apple did not confirm"))
            }
            XCTAssertEqual(questions.count, 1)
            XCTAssertEqual(try storage.read().proof?.wait, limited ? 3600 : PushProof.usualWait, "Only a limit is saved")

            try seedProof(PushStandIn.proof(of: appleToken(0xA1)), asked: clock.now)
            refuse("PUT")
            controller = start()
            for _ in 0..<2 { try await open(controller, at: fern) }
            XCTAssertEqual(push.calls("PUT", PushStandIn.service).count, 1)

            refuse("DELETE")
            try controller.forgetPasses()
            for _ in 0..<2 { await controller.sendPassDeletes() }
            XCTAssertEqual(push.calls("DELETE", PushStandIn.service).count, 1)
            XCTAssertEqual(try storage.read().deletes.count, 1)
        }
    }

    /// Risk: one refused request also holds back a new token or a new pass.
    func testARefusedPassDoesNotHoldBackOtherRequests() async throws {
        push.set { $0.refuses = ["PUT"] }
        let controller = start()
        try await open(controller, at: fern)
        let refused = try XCTUnwrap(push.calls("PUT", PushStandIn.service).first)
        push.set { $0.refuses = [] }
        await controller.turnOff()
        await controller.turnOn()
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.passes.count, 1)
        XCTAssertNil(push.passes[refused.id])

        push.set { $0.refuses = ["PUT"] }
        var tokens = LiveActivityTokens(pushToStart: appleToken(0xC0))
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the refused card token") { push.calls("PUT", PushStandIn.service).contains { $0.address("card_start")?["token"] == appleToken(0xC0) } }
        try await settle()
        push.set { $0.refuses = [] }
        tokens.pushToStart = appleToken(0xC1)
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the new card token") { push.passes.values.contains { $0.addresses["card_start"]?["token"] == appleToken(0xC1) } }
    }

    // MARK: Retry

    private var renewals: Int { push.calls("PUT", PushStandIn.service).count }
    private func waitForRetry(in seconds: Double, line: UInt = #line) async throws {
        try await waitFor("one retry in \(seconds) seconds, not \(clock.waits)", { clock.waits == [seconds] }, line: line)
    }
    /// Risk: a new iPhone never registers while the app stays open, or it asks before the service
    /// permits it.
    func testAnOpenAppAsksAgainForItsProofAfterTheStatedWait() async throws {
        try storage.write(PushPasses())
        push.set { $0.limits = ["POST"] }
        let controller = start()
        for _ in 0..<2 { try await open(controller, at: fern) }
        try await waitForRetry(in: 3_600)
        push.set { $0.limits = [] }
        clock.advance(3_599)
        try await open(controller, at: fern)
        try await waitForRetry(in: 1)
        XCTAssertEqual(questions.count, 1)

        clock.advance(1)
        try await waitFor("the second question") { questions.count == 2 }
        // Apple brought no proof.
        try await waitForRetry(in: 600)
        clock.advance(600)
        try await waitFor("the third question") { questions.count == 3 }
        try await waitForRetry(in: 600)
        await controller.receivedProof(PushStandIn.proof(of: appleToken(0xA1)))
        XCTAssertEqual(controller.registrationMessage, registered)
        try await waitFor("the end of the wait") { clock.waits.isEmpty }
    }

    /// Risk: a pass that the service did not take counts as renewed, or a restart forgets the wait.
    func testAnOpenAppSavesItsPassAfterTheStatedWaitAlsoAfterARestart() async throws {
        let first = start()
        try await open(first, at: fern)
        first.receivedDeviceToken(Data(repeating: 0xB2, count: 32))
        try await waitFor("the question for a proof") { questions.count == 1 }
        try await waitForRetry(in: 600)
        push.set { $0.limits = ["PUT"] }
        await first.receivedProof(PushStandIn.proof(of: appleToken(0xB2)))
        try await waitForRetry(in: 3_600)
        first.leftScreen()

        push.set { $0.limits = [] }
        clock.advance(3_000)
        let controller = start(token: 0xB2)
        try await open(controller, at: fern)
        try await waitForRetry(in: 600)
        XCTAssertEqual(renewals, 2)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count, 1, "The home hears of no address that the service did not take")
        clock.advance(600)
        try await waitFor("the registration") { controller.registrationMessage == registered }
        XCTAssertEqual(renewals, 3)
        let address = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["device_token"] as? String)
        XCTAssertEqual(push.passes.values.first?.addresses["alert"], ["address": address, "token": appleToken(0xB2)])
    }

    /// Risk: a fault without a stated wait repeats each second, or a home that is off ends the retries.
    func testEachFurtherFaultMakesTheWaitLonger() async throws {
        push.set { $0.faults = ["PUT"] }
        let controller = start()
        try await open(controller, at: fern)
        for (index, seconds) in [60.0, 120, 240].enumerated() {
            try await waitForRetry(in: seconds)
            XCTAssertEqual(renewals, index + 1)
            clock.advance(seconds)
        }
        try await waitForRetry(in: 480)
        push.set { $0.faults = []; $0.down = ["fern-pass.invalid"] }
        clock.advance(480)
        try await waitForRetry(in: 960)
        XCTAssertEqual(renewals, 4)
        push.set { $0.down = [] }
        clock.advance(960)
        try await waitFor("the registration") { controller.registrationMessage == registered }
        XCTAssertTrue(clock.waits.isEmpty)
    }

    /// Risk: a card that the service did not take waits until the person opens the app again.
    func testAnOpenAppSavesACardAfterTheWait() async throws {
        let controller = start()
        try await open(controller, at: fern)
        push.set { $0.faults = ["PUT"] }
        controller.liveActivityTokensChanged(LiveActivityTokens(pushToStart: appleToken(0xC0)))
        try await waitForRetry(in: 60)
        push.set { $0.faults = [] }
        clock.advance(60)
        try await waitFor("the report of the card address") {
            push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).contains { $0.fields["push_to_start_token"] is String }
        }
        XCTAssertEqual(push.passes.values.first?.addresses["card_start"]?["token"], appleToken(0xC0))
    }

    /// Risk: the app asks in the background, or for a home that the person turned off or removed.
    func testTheWaitEndsWithTheScreenAtTurnOffAndAtRemove() async throws {
        let ends: [(NotificationController) async throws -> Void] = [
            { $0.leftScreen() }, { await $0.turnOff() }, { $0.forgetHomes(); try $0.forgetPasses() },
            { [self] in permission.withLock { $0 = .denied }; try await open($0, at: fern) },
        ]
        for (index, end) in ends.enumerated() {
            try storage.write(PushPasses())
            defaults.removePersistentDomain(forName: suite)
            permission.withLock { $0 = .authorized }
            push.set { $0.calls = []; $0.limits = ["POST"] }
            let controller = start()
            try await open(controller, at: fern)
            try await waitForRetry(in: 3_600)
            push.set { $0.limits = [] }
            try await end(controller)
            try await waitFor("the end of the wait") { clock.waits.isEmpty }
            clock.advance(3_600)
            try await settle()
            XCTAssertEqual(questions.count, 1)
            guard index == 0 else { continue }
            try await open(controller, at: fern)
            XCTAssertEqual(questions.count, 2, "The next opening asks")
            controller.leftScreen()
        }
    }

    /// Risk: a home puts a proof into its own alert.
    func testOnlyAnAlertThatIsNotLockedBringsAProof() throws {
        let proof = PushStandIn.proof(of: appleToken(0xA1)), pass = String(repeating: "0a", count: 16), key = String(repeating: "0b", count: 32)
        XCTAssertEqual(PushProof.value(in: ["proof": proof]), proof)
        XCTAssertNil(PushProof.value(in: ["proof": proof, "pass": pass]))
        XCTAssertNil(PushProof.value(in: ["proof": proof, "sealed": "AQ=="]))
        XCTAssertNil(PushProof.value(in: ["proof": "short"]))
        let lock = HKDF<SHA256>.deriveKey(inputKeyMaterial: SymmetricKey(data: Data(repeating: 0x0B, count: 32)), salt: Data(),
                                          info: Data("rs-alert-lock-1".utf8), outputByteCount: 32)
        let text = Data(#"{"aps":{},"route":"/#/review","proof":"\#(proof)"}"#.utf8)
        let box = try AES.GCM.seal(text, using: lock, authenticating: Data("rs-alert-1".utf8))
        let sealed = (Data([1]) + (try XCTUnwrap(box.combined))).base64EncodedString()
        let fields = try XCTUnwrap(LockedAlert.open(["pass": pass, "sealed": sealed]) { $0 == pass ? key : nil })
        XCTAssertEqual(fields["route"] as? String, "/#/review")
        XCTAssertNil(PushProof.value(in: fields))
    }

    /// Risk: a home that the person left keeps its card, or its number ends the card of the next home.
    func testACardOfAPassThatThisIPhoneDoesNotHaveEnds() {
        let left = LiveActivityTokens.Activity(id: "left", generation: 9, state: "active", pass: "old")
        let own = LiveActivityTokens.Activity(id: "own", generation: 5, state: "active", pass: "new")
        let direct = LiveActivityTokens.Activity(id: "direct", generation: 4, state: "active")
        let snapshot = ReviewActivityInventory.snapshot(activities: [left, own, direct], tokens: [:], pushToStart: nil, hasPass: { $0 == "new" })
        XCTAssertEqual(snapshot.selectedActivityID, "own")
        XCTAssertEqual(snapshot.activities, [direct, own])
        XCTAssertEqual(snapshot.observedGeneration, 5)
    }

    /// Risk: one delete that must wait holds back the others, also at a start without a screen.
    func testAStartWithoutAScreenSendsEachDeleteThatCanGo() async throws {
        let ids = ["0a", "0b"].map { String(repeating: $0, count: 16) }
        try storage.write(PushPasses(deletes: ids.map { PushPassDelete(id: $0, phoneKey: String(repeating: "0c", count: 32)) }))
        push.set { $0.busy = [ids[0]] }
        let controller = start(token: nil)
        await controller.resumeWithoutScene()
        try await waitFor("the second delete") { (try? storage.read())?.deletes.count == 1 }
        await controller.sendPassDeletes()
        XCTAssertEqual(try storage.read().deletes.map(\.id), [ids[0]])
        XCTAssertEqual(push.calls("DELETE", PushStandIn.service, "/v1/passes/" + ids[0]).count, 1, "It waits as long as the service asked")
    }

    /// Risk: the app says that it is registered, but its pass ended while the answer was on its way.
    private func turnOffAndOn(whileWaitingFor host: String) async throws {
        push.set { $0.held = host }
        let controller = start()
        let refresh = Task { try await open(controller, at: fern) }
        try await waitFor("the held answer") { HomesStub.held("PUT") == 1 }
        await controller.turnOff()
        await controller.turnOn()
        push.release()
        try await refresh.value
        try await waitFor("a registration with a pass that the service has") {
            let last = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["device_token"] as? String
            return controller.registrationMessage == registered && last != nil
                && push.passes.values.filter { !$0.deleted }.count == 1
                && push.passes.values.contains { !$0.deleted && $0.body.contains(last!) }
        }
    }
    func testTurnOffAndOnWhileTheHomeAnswersSlowlyRegistersAgain() async throws {
        try await turnOffAndOn(whileWaitingFor: "fern-pass.invalid")
    }
    func testTurnOffAndOnWhileTheServiceAnswersSlowlyRegistersAgain() async throws {
        try await turnOffAndOn(whileWaitingFor: PushStandIn.service)
    }

    /// Risk: the service takes a pass after its delete, and the phone forgot the pass.
    func testAPassThatArrivesAfterItsDeleteIsDeletedAgain() async throws {
        push.set { $0.held = PushStandIn.service }
        let controller = start()
        let refresh = Task { try await open(controller, at: fern) }
        try await waitFor("the held answer") { HomesStub.held("PUT") == 1 }
        await controller.turnOff()
        try await waitFor("the first delete") { !push.calls("DELETE", PushStandIn.service).isEmpty }
        try await settle()
        XCTAssertEqual(try storage.read().deletes.count, 1, "The entry stays while the pass is on its way")
        push.release()
        try await refresh.value
        try await waitFor("the last delete") { (try? storage.read())?.deletes.isEmpty == true }
        XCTAssertEqual(push.passes.count, 1)
        XCTAssertTrue(push.passes.values.allSatisfy(\.deleted))
    }

    /// Risk: the pass of the last home stays, because the next home gives no ID to compare.
    func testAPassEndsAlsoWhenTheNextHomeStatesNoID() async throws {
        let controller = start()
        try await open(controller, at: fern)
        push.set { $0.down = ["fern-pass.invalid"] }
        try await openWithoutID(controller, at: oak)
        try await waitFor("the delete of the pass") { push.passes.values.allSatisfy(\.deleted) }
        XCTAssertEqual(push.passes.count, 1, "A home without an ID gets no pass")
        XCTAssertTrue(push.calls("PUT", "oak-pass.invalid").isEmpty)
        XCTAssertNotEqual(controller.registrationMessage, registered)
    }

    /// Risk: the stop for a direct home goes to the next home, which states the same ID.
    func testANextHomeWithTheSameIDNeverGetsTheAppleTokenOfADirectHome() async throws {
        push.set { $0.ways["fern-pass.invalid"] = "direct" }
        let controller = start()
        try await open(controller, at: fern, id: "fern")
        XCTAssertEqual(controller.registrationMessage, registered)
        push.set { $0.down = [PushStandIn.service] }
        try await open(controller, at: oak, id: "fern")
        try await waitFor("the stop at the direct home") { !push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).isEmpty }
        permission.withLock { $0 = .denied }
        await controller.refresh(using: client(oak))
        await controller.turnOff()
        try await settle()
        XCTAssertFalse(push.calls(nil, "oak-pass.invalid").contains { $0.body.contains(appleToken(0xA1)) })
    }

    /// Risk: the app closed during Turn off, and the pass stays until a person opens the app.
    func testAStartWithoutAScreenFinishesTurnOff() async throws {
        try await open(start(), at: fern)
        defaults.set(true, forKey: "regularstaff.push.turnedOff")
        try updateFromTheEarlierName()
        await start(server: fern).resumeWithoutScene()
        try await waitFor("the delete of the pass") { push.passes.values.allSatisfy(\.deleted) }
        XCTAssertEqual(push.passes.count, 1)
    }

    /// Risk: a pass that the service closed, or a lost number, ends the notifications for good.
    func testAClosedPassIsReplacedAndAnOldRevisionIsSentAgain() async throws {
        try await open(start(), at: fern)
        let id = try XCTUnwrap(push.passes.keys.first)
        push.set { $0.passes[id]?.revision = 40 }
        try lastRenewal(aDayAgo)
        try await open(start(), at: fern)
        XCTAssertEqual(push.passes[id]?.revision, 41)

        push.set { $0.passes[id]?.deleted = true }
        try lastRenewal(aDayAgo)
        let controller = start()
        try await open(controller, at: fern)
        XCTAssertEqual(controller.registrationMessage, registered)
        let new = try XCTUnwrap(storage.read().passes.first)
        XCTAssertNotEqual(new.id, id)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["message_key"] as? String, new.messageKey)
    }

    // MARK: Locked alerts

    private struct Examples {
        let pass: String, storage: PushPassStorage, alerts: [(sealed: String, open: [String: Any])]
    }
    /// The home locks these alerts in its own test.
    private func examples() throws -> Examples {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "locked-alerts", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "locked-alerts", withExtension: "json"))
#endif
        let file = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let pass = try XCTUnwrap(file["pass"] as? String), storage = PushPassStorage.memory()
        try storage.write(PushPasses(passes: [PushPass(id: pass, phoneKey: "", messageKey: try XCTUnwrap(file["message_key"] as? String), connection: UUID())]))
        let alerts = try XCTUnwrap(file["examples"] as? [[String: Any]]).map {
            (sealed: try XCTUnwrap($0["sealed"] as? String), open: try XCTUnwrap($0["open"] as? [String: Any]))
        }
        return Examples(pass: pass, storage: storage, alerts: alerts)
    }
    private func locked(_ sealed: String, pass: String) -> UNMutableNotificationContent {
        let content = UNMutableNotificationContent()
        content.title = "Regular Staff"
        content.body = "Something needs you."
        content.userInfo = ["pass": pass, "sealed": sealed]
        return content
    }

    func testEachSharedAlertShowsItsWordsAndKeepsItsTarget() throws {
        let examples = try self.examples()
        XCTAssertEqual(examples.alerts.count, 3)
        for (sealed, open) in examples.alerts {
            let shown = LockedAlert.shown(locked(sealed, pass: examples.pass), storage: examples.storage)
            XCTAssertEqual(shown.userInfo as NSDictionary, open as NSDictionary)
            let aps = try XCTUnwrap(open["aps"] as? [String: Any]), alert = try XCTUnwrap(aps["alert"] as? [String: String])
            XCTAssertEqual(shown.title, alert["title"])
            XCTAssertEqual(shown.body, alert["body"])
            XCTAssertEqual(shown.threadIdentifier, aps["thread-id"] as? String)
            XCTAssertEqual(shown.categoryIdentifier, aps["category"] as? String ?? "")
            // A tap on an alert that stayed locked opens it with the same code.
            let tapped = try XCTUnwrap(LockedAlert.open(locked(sealed, pass: examples.pass).userInfo, storage: examples.storage))
            XCTAssertEqual(NotificationRouting.parse(tapped)?.destination, NotificationRouting.parse(open)?.destination)
            XCTAssertNotNil(NotificationRouting.parse(tapped))
        }
    }

#if SWIFT_PACKAGE
    /// Risk: the extension looks for the key in another keychain group than the app. Each alert then
    /// keeps the fixed words, and nothing else fails.
    func testTheExtensionReadsTheKeychainGroupOfTheApp() throws {
        func list(_ name: String, _ type: String) throws -> [String: Any] {
            let url = try XCTUnwrap(Bundle.module.url(forResource: name, withExtension: type, subdirectory: "Fixtures/Signing"))
            return try XCTUnwrap(PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any])
        }
        let group = try XCTUnwrap(list("RegularStaff", "plist")[PushPassStorage.groupKey] as? String)
        XCTAssertEqual(try list("RegularStaffNotificationService", "plist")[PushPassStorage.groupKey] as? String, group)
        for target in ["RegularStaff", "RegularStaffNotificationService"] {
            XCTAssertEqual((try list(target, "entitlements")["keychain-access-groups"] as? [String])?.first, group, target)
        }
    }
#endif

    func testAnAlertThatDoesNotOpenKeepsTheFixedWords() throws {
        let examples = try self.examples()
        let sealed = try XCTUnwrap(examples.alerts.first?.sealed)
        var changed = try XCTUnwrap(Data(base64Encoded: sealed)), later = changed
        changed[100] ^= 1
        later[0] = 2
        let cases = [(changed.base64EncodedString(), examples.pass), (later.base64EncodedString(), examples.pass),
                     (sealed, "00000000000000000000000000000000"), ("", examples.pass), ("AQ==", examples.pass)]
        for (sealed, pass) in cases {
            let shown = LockedAlert.shown(locked(sealed, pass: pass), storage: examples.storage)
            XCTAssertEqual(shown.title, "Regular Staff")
            XCTAssertEqual(shown.body, "Something needs you.")
        }
    }
}
