import XCTest
import UserNotifications
import os
@testable import Panels

/// The push service and the homes behind one stand-in. It keeps the rules of the real service for
/// a pass: a higher revision only, one phone key, and no way back after a delete.
private final class PushStandIn: Sendable {
    struct Call: @unchecked Sendable {
        let method: String, host: String, path: String, body: String
        let authorization: String?
        var fields: [String: Any] { (try? JSONSerialization.jsonObject(with: Data(body.utf8))) as? [String: Any] ?? [:] }
        func address(_ kind: String) -> [String: String]? { (fields["addresses"] as? [String: Any])?[kind] as? [String: String] }
    }
    struct Pass { var key: String, revision: Int, body: String, deleted: Bool }
    struct State {
        var calls: [Call] = []
        var passes: [String: Pass] = [:]
        var ways: [String: String] = [:]
        var down = Set<String>()
        /// The ID of the home at a host. The host itself is the ID of each other home.
        var homeIDs: [String: String] = [:]
        /// What each home answers to a card report.
        var generations: [String: Int] = [:]
        /// A registration at this host gets its answer only at `HomesStub.release`.
        var held: String?
    }
    static let service = "push.regularstaff.com"
    static let devices = "/api/notifications/apns/devices"
    static let cards = "/api/notifications/apns/live-activity"
    let state = OSAllocatedUnfairLock(uncheckedState: State())

    func start() {
        HomesStub.reset()
        HomesStub.answer { [self] in answer($0) }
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
                    let location = #"{"state":"active","server_id":"\#(state.homeIDs[host] ?? host)","move_number":0}"#
                    return .location(200, state.ways[host].map { #"{"subjects":[],"iphone_push":"\#($0)"}"# } ?? #"{"subjects":[]}"#,
                                     Data(location.utf8).base64EncodedString())
                }
                let answer = #"{"registered":true,"removed":true,"applied":true,"generation":\#(state.generations[host] ?? 0),"registration_version":1}"#
                return method == "PUT" && url.path == Self.devices && state.held == host ? .held(answer) : .json(answer)
            }
            let id = url.lastPathComponent, key = String((call.authorization ?? "").dropFirst("Bearer ".count))
            let pass = state.passes[id]
            if let pass, pass.key != key { return .location(403, #"{"code":"wrong_key"}"#, nil) }
            if method == "DELETE" {
                state.passes[id] = Pass(key: key, revision: pass?.revision ?? 0, body: "", deleted: true)
                return .json(#"{"code":"deleted"}"#)
            }
            if pass?.deleted == true { return .location(410, #"{"code":"deleted"}"#, nil) }
            let revision = call.fields["revision"] as? Int ?? 0
            if let pass, revision < pass.revision || (revision == pass.revision && call.body != pass.body) {
                return .location(409, #"{"code":"old_revision","revision":\#(pass.revision)}"#, nil)
            }
            state.passes[id] = Pass(key: key, revision: revision, body: call.body, deleted: false)
            return state.held == host ? .held(#"{"code":"saved"}"#) : .json(#"{"code":"saved"}"#)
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

@MainActor final class PushPassTests: XCTestCase {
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
        session = HomesStub.session()
        permission = OSAllocatedUnfairLock(initialState: .authorized)
        push = PushStandIn()
        push.start()
        push.set { $0.ways = ["fern-pass.invalid": "service", "oak-pass.invalid": "service"] }
    }
    override func tearDown() async throws {
        HomesStub.reset()
        UserDefaults().removePersistentDomain(forName: suite)
    }

    private func start(token: UInt8? = 0xA1) -> NotificationController {
        let permission = permission
        let controller = NotificationController(registrationEnabled: true, defaults: defaults, passStorage: storage, pushServiceSession: session,
            notificationAuthorization: { permission.withLock { $0 } }, bundleIdentifier: { "app.panels.test" })
        if let token { controller.receivedDeviceToken(Data(repeating: token, count: 32)) }
        return controller
    }
    private func client(_ home: URL) -> APIClient { APIClient(baseURL: home, session: session) }
    private func appleToken(_ byte: UInt8) -> String { String(repeating: String(format: "%02x", byte), count: 32) }
    private func waitFor(_ what: String, _ predicate: () -> Bool, line: UInt = #line) async throws {
        for _ in 0..<2_000 {
            if predicate() { return }
            try? await Task.sleep(for: .milliseconds(1))
        }
        XCTFail(what, line: line)
        throw URLError(.timedOut)
    }
    private func settle() async throws { try await Task.sleep(for: .milliseconds(30)) }

    /// Risk: a home that uses the service learns the Apple token, or gets an address that the
    /// service does not know.
    func testTheServiceKnowsEachAddressBeforeTheHomeAndTheHomeNeverSeesTheAppleToken() async throws {
        let controller = start()
        await controller.refresh(using: client(fern))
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
        var tokens = LiveActivityTokens(pushToStart: "c0c0", activities: [.init(id: "card", generation: 1, state: "active")],
                                        selectedActivityID: "card", updateToken: "d0d0")
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the card tokens") { push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).count == 2 }
        let cards = try XCTUnwrap(push.calls("PUT", PushStandIn.service).last), report = try XCTUnwrap(push.calls().last)
        XCTAssertEqual(cards.address("card_start")?["token"], "c0c0")
        XCTAssertEqual(report.fields["push_to_start_token"] as? String, cards.address("card_start")?["address"])
        XCTAssertEqual(report.fields["update_token"] as? String, cards.address("card_update")?["address"])
        XCTAssertEqual(report.fields["device_token"] as? String, address)
        XCTAssertNil(report.fields["message_key"])

        // A new token of the card gets a new address, and the other addresses stay.
        tokens.updateToken = "e0e0"
        controller.liveActivityTokensChanged(tokens)
        try await waitFor("the new card token") { push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).count == 3 }
        let renewed = try XCTUnwrap(push.calls("PUT", PushStandIn.service).last)
        XCTAssertNotEqual(renewed.address("card_update")?["address"], cards.address("card_update")?["address"])
        XCTAssertEqual(renewed.address("card_start"), cards.address("card_start"))
        XCTAssertEqual(renewed.address("alert"), cards.address("alert"))

        // At the next start ActivityKit has given no token yet. The renewal must not delete the cards.
        let next = start()
        await next.refresh(using: client(fern))
        let restarted = try XCTUnwrap(push.calls("PUT", PushStandIn.service, pass.path).dropFirst(3).first)
        XCTAssertEqual(restarted.address("card_update"), renewed.address("card_update"))

        // A new Apple token gets a new address in the same pass.
        next.receivedDeviceToken(Data(repeating: 0xB2, count: 32))
        try await waitFor("the new Apple token") { push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count == 3 }
        let device2 = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
        XCTAssertNotEqual(device2.fields["device_token"] as? String, address)
        XCTAssertEqual(device2.fields["message_key"] as? String, key)
        XCTAssertEqual(push.passes.count, 1)
        for secret in [appleToken(0xA1), appleToken(0xB2), "c0c0", "d0d0", "e0e0"] {
            XCTAssertFalse(push.calls(nil, "fern-pass.invalid").contains { $0.body.contains("\"\(secret)\"") })
        }
    }

    /// Risk: a failed read of the home counts as "direct" and gives it the Apple token, or the home
    /// gets an address that the service did not take.
    func testNothingGoesToTheHomeUntilTheHomeAndTheServiceAnswer() async throws {
        push.set { $0.down = ["fern-pass.invalid"] }
        let controller = start()
        await controller.refresh(using: client(fern))
        XCTAssertTrue(push.calls("PUT").isEmpty)

        push.set { $0.down = [PushStandIn.service] }
        await controller.refresh(using: client(fern))
        XCTAssertEqual(push.calls("PUT", PushStandIn.service).count, 1)
        XCTAssertTrue(push.calls("PUT", "fern-pass.invalid").isEmpty)
        XCTAssertNotEqual(controller.registrationMessage, registered)

        push.set { $0.down = [] }
        await controller.refresh(using: client(fern))
        XCTAssertEqual(controller.registrationMessage, registered)
        XCTAssertEqual(push.passes.count, 1, "The retry uses the pass that was saved before the first try")
    }

    /// Risk: a home that sends directly, or that an update took back, loses its notifications, or
    /// keeps a pass that nobody deletes.
    func testADirectHomeGetsTheAppleTokenAndAHomeThatIsOffGetsNothing() async throws {
        await start().refresh(using: client(fern))
        for way in ["direct", nil] {
            push.set { $0.ways["fern-pass.invalid"] = way }
            let controller = start()
            await controller.refresh(using: client(fern))
            XCTAssertEqual(controller.registrationMessage, registered)
            let device = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
            XCTAssertEqual(device.fields as? [String: String], ["device_token": appleToken(0xA1), "bundle_id": "app.panels.test", "environment": "development"])
        }
        try await waitFor("the delete of the pass") { push.passes.values.allSatisfy(\.deleted) }
        XCTAssertEqual(push.passes.count, 1)

        push.set { $0.ways["fern-pass.invalid"] = "service" }
        await start().refresh(using: client(fern))
        let sent = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count
        push.set { $0.ways["fern-pass.invalid"] = "off" }
        let controller = start()
        await controller.refresh(using: client(fern))
        XCTAssertEqual(controller.registrationMessage, "This home sends no iPhone notifications.")
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).count, sent)
        try await waitFor("the delete of the second pass") { push.passes.count == 2 && push.passes.values.allSatisfy(\.deleted) }
    }

    /// Risk: the home that the person left is off and can still send, or the app warns although the
    /// service already took the right back.
    func testALeftHomeLosesItsRightWhenItIsOffAndTheWarningWaitsForTheServiceOnly() async throws {
        let first = start()
        await first.refresh(using: client(fern))
        push.set { $0.down = ["fern-pass.invalid"] }
        await first.refresh(using: client(oak))
        try await waitFor("the request to the old home") { !push.calls("DELETE", "fern-pass.invalid").isEmpty }
        try await waitFor("the delete of the old pass") { push.passes.values.filter(\.deleted).count == 1 }
        try await settle()
        XCTAssertNil(first.leftHomeStillNotifies)
        XCTAssertEqual(first.registrationMessage, registered)

        push.set { $0.down = ["oak-pass.invalid", PushStandIn.service] }
        await first.refresh(using: client(fern))
        try await waitFor("the warning") { first.leftHomeStillNotifies == oak }
        XCTAssertTrue(first.waitsForPushService(oak))

        push.set { $0.down = [] }
        await start().refresh(using: client(fern))
        try await waitFor("the second delete") { push.passes.values.filter(\.deleted).count == 2 }
        XCTAssertEqual(push.passes.count, 3, "The person came back, so this home has a new pass")
    }

    /// Risk: Turn off depends on the home, or Turn on uses the secrets that were taken back.
    func testTurnOffDeletesThePassAndTurnOnMakesNewSecrets() async throws {
        let controller = start()
        await controller.refresh(using: client(fern))
        push.set { $0.down = ["fern-pass.invalid", PushStandIn.service] }
        await controller.turnOff()
        XCTAssertTrue(controller.homeStillNotifies)
        XCTAssertTrue(controller.waitsForPushService(fern))

        push.set { $0.down = ["fern-pass.invalid"] }
        await controller.refresh(using: client(fern))
        try await waitFor("the delete") { push.passes.values.allSatisfy(\.deleted) && !controller.homeStillNotifies }

        push.set { $0.down = [] }
        await controller.turnOn()
        try await waitFor("the new registration") { controller.registrationMessage == registered && push.passes.values.contains { !$0.deleted } }
        let devices = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices)
        XCTAssertNotEqual(devices.first?.fields["message_key"] as? String, devices.last?.fields["message_key"] as? String)
    }

    func testAWithdrawnPermissionDeletesThePassAndAsksTheHome() async throws {
        let controller = start()
        await controller.refresh(using: client(fern))
        permission.withLock { $0 = .denied }
        await controller.refresh(using: client(fern))
        XCTAssertEqual(push.calls("DELETE", "fern-pass.invalid", PushStandIn.devices).count, 1)
        try await waitFor("the delete") { push.passes.values.allSatisfy(\.deleted) }
    }

    /// Risk: Remove erases the only secret that can take the right back, or keeps the name of a home.
    func testAFailedDeleteSurvivesRemoveAndNamesNoHome() async throws {
        let controller = start()
        await controller.refresh(using: client(fern))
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
        push.set { $0.ways["fern-new.invalid"] = "service"; $0.homeIDs = ["fern-pass.invalid": "fern", "fern-new.invalid": "fern"] }
        let new = URL(string: "https://fern-new.invalid")!
        let controller = start()
        for (number, url) in [fern, new].enumerated() {
            try SettingsServerAddress.select(SavedHome(address: url, location: HomeLocation(address: url, id: "fern", number: number)), in: defaults)
            await controller.refresh(using: client(url))
        }
        try await settle()
        XCTAssertEqual(push.passes.count, 1)
        XCTAssertTrue(push.calls("DELETE").isEmpty)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["message_key"] as? String,
                       push.calls("PUT", "fern-new.invalid", PushStandIn.devices).last?.fields["message_key"] as? String)
    }

    func testAnotherHomeAtAnEarlierAddressGetsItsOwnPass() async throws {
        push.set { $0.ways["fern-new.invalid"] = "service"; $0.homeIDs = ["fern-pass.invalid": "fern", "fern-new.invalid": "fern"] }
        let new = URL(string: "https://fern-new.invalid")!
        let controller = start()
        for (number, url) in [fern, new].enumerated() {
            try SettingsServerAddress.select(SavedHome(address: url, location: HomeLocation(address: url, id: "fern", number: number)), in: defaults)
            await controller.refresh(using: client(url))
        }
        let first = try XCTUnwrap(push.calls("PUT", "fern-new.invalid", PushStandIn.devices).last)

        push.set { $0.homeIDs["fern-pass.invalid"] = "elm"; $0.down = ["fern-new.invalid", PushStandIn.service] }
        try SettingsServerAddress.select(SavedHome(address: fern, location: HomeLocation(address: fern, id: "elm", number: 0)), in: defaults)
        await controller.refresh(using: client(fern))
        try await waitFor("the warning about the first home") { controller.leftHomeStillNotifies == new }

        push.set { $0.down = ["fern-new.invalid"] }
        await controller.refresh(using: client(fern))
        try await waitFor("the end of the first pass") { push.passes.values.filter(\.deleted).count == 1 }
        XCTAssertEqual(push.passes.values.filter { !$0.deleted }.count, 1)
        let second = try XCTUnwrap(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last)
        XCTAssertNotEqual(first.fields["message_key"] as? String, second.fields["message_key"] as? String)
        XCTAssertNotEqual(first.fields["device_token"] as? String, second.fields["device_token"] as? String)
    }

    /// Risk: the app says that it is registered, but its pass ended while the answer was on its way.
    private func turnOffAndOn(whileWaitingFor host: String) async throws {
        push.set { $0.held = host }
        let controller = start()
        let refresh = Task { await controller.refresh(using: client(fern)) }
        try await waitFor("the held answer") { HomesStub.held("PUT") == 1 }
        await controller.turnOff()
        await controller.turnOn()
        push.set { $0.held = nil }
        HomesStub.release("PUT")
        await refresh.value
        try await waitFor("a registration with a pass that the service has") {
            let last = push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["device_token"] as? String
            return controller.registrationMessage == registered && last != nil
                && push.passes.values.contains { !$0.deleted && $0.body.contains(last!) }
        }
        XCTAssertEqual(push.passes.values.filter { !$0.deleted }.count, 1)
    }
    func testTurnOffAndOnWhileTheHomeAnswersSlowlyRegistersAgain() async throws {
        try await turnOffAndOn(whileWaitingFor: "fern-pass.invalid")
    }
    func testTurnOffAndOnWhileTheServiceAnswersSlowlyRegistersAgain() async throws {
        try await turnOffAndOn(whileWaitingFor: PushStandIn.service)
    }

    /// Risk: a pass that the service closed, or a lost number, ends the notifications for good.
    func testAClosedPassIsReplacedAndAnOldRevisionIsSentAgain() async throws {
        await start().refresh(using: client(fern))
        let id = try XCTUnwrap(push.passes.keys.first)
        push.set { $0.passes[id]?.revision = 40 }
        await start().refresh(using: client(fern))
        XCTAssertEqual(push.passes[id]?.revision, 41)

        push.set { $0.passes[id]?.deleted = true }
        let controller = start()
        await controller.refresh(using: client(fern))
        XCTAssertEqual(controller.registrationMessage, registered)
        let new = try XCTUnwrap(storage.read().passes.first)
        XCTAssertNotEqual(new.id, id)
        XCTAssertEqual(push.calls("PUT", "fern-pass.invalid", PushStandIn.devices).last?.fields["message_key"] as? String, new.messageKey)
    }

    // MARK: Generations of cards

    /// The iPhone's part of `ReviewLiveActivityController`: it has one card and keeps the highest
    /// generation that it saw.
    private final class CardScreen {
        var highest = 0
        var cards: [LiveActivityTokens.Activity] = []
        var last = LiveActivityTokens()
    }
    private func follow(_ controller: NotificationController) -> CardScreen {
        let screen = CardScreen()
        controller.refreshInventory = { [weak controller] minimum in
            screen.highest = max(screen.highest, minimum)
            screen.last = ReviewActivityInventory.snapshot(activities: screen.cards, tokens: ["card": "d0d0"], pushToStart: "c0c0",
                                                           minimumGeneration: screen.highest)
            controller?.liveActivityTokensChanged(screen.last)
        }
        return screen
    }
    private func now() -> Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    func testAFarGenerationOfOneHomeDoesNotEndTheCardsOfTheNextHome() async throws {
        push.set { $0.ways = [:]; $0.generations = ["fern-pass.invalid": 1 << 60] }
        let controller = start(), screen = follow(controller)
        await controller.refresh(using: client(fern))
        try await waitFor("the first report") { !push.calls("PUT", "fern-pass.invalid", PushStandIn.cards).isEmpty }
        try await settle()
        screen.cards = [.init(id: "card", generation: now(), state: "active")]
        await controller.refresh(using: client(oak))
        try await waitFor("a report to the next home") { !push.calls("PUT", "oak-pass.invalid", PushStandIn.cards).isEmpty }
        try await settle()
        XCTAssertEqual(screen.last.selectedActivityID, "card")
        for report in push.calls("PUT", nil, PushStandIn.cards) {
            XCTAssertLessThanOrEqual(report.fields["observed_generation"] as? Int ?? .max, now())
        }
    }

    /// Risk: a clock that is a little fast still ends the cards of the next home.
    func testAChangeOfHomeForgetsTheGenerationsAndAMoveKeepsThem() async throws {
        push.set { $0.ways = [:]; $0.generations = ["fern-pass.invalid": now() + 1_800_000] }
        let controller = start(), screen = follow(controller)
        var forgotten = 0
        controller.forgetGenerations = { forgotten += 1; screen.highest = 0 }
        let new = URL(string: "https://fern-new.invalid")!
        for (number, url) in [fern, new].enumerated() {
            try SettingsServerAddress.select(SavedHome(address: url, location: HomeLocation(address: url, id: "fern", number: number)), in: defaults)
            await controller.refresh(using: client(url))
            try await settle()
        }
        XCTAssertGreaterThan(screen.highest, now())
        XCTAssertEqual(forgotten, 0)
        screen.cards = [.init(id: "card", generation: now(), state: "active")]
        await controller.refresh(using: client(oak))
        try await waitFor("a report to the next home") { !push.calls("PUT", "oak-pass.invalid", PushStandIn.cards).isEmpty }
        XCTAssertEqual(forgotten, 1)
        XCTAssertEqual(screen.last.selectedActivityID, "card")
    }

    func testACardWithAFarGenerationCountsAsACardWithoutOne() {
        let limit = now() + 3_600_000
        XCTAssertNil(ReviewActivityInventory.accepted(limit + 60_000))
        XCTAssertEqual(ReviewActivityInventory.accepted(limit - 60_000), limit - 60_000)
        let far = LiveActivityTokens.Activity(id: "far", generation: 1 << 60, state: "active")
        let good = LiveActivityTokens.Activity(id: "good", generation: now(), state: "active")
        let snapshot = ReviewActivityInventory.snapshot(activities: [far, good], tokens: [:], pushToStart: nil)
        XCTAssertEqual(snapshot.selectedActivityID, "good")
        XCTAssertNil(snapshot.activities.first { $0.id == "far" }?.generation)
        XCTAssertEqual(ReviewActivityInventory.snapshot(activities: [far], tokens: [:], pushToStart: nil).selectedActivityID, "far")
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
        try storage.write(PushPasses(passes: [PushPass(id: pass, phoneKey: "", messageKey: try XCTUnwrap(file["message_key"] as? String), homeID: "fern")]))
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
