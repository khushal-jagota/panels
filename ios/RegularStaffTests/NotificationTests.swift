import XCTest
import UserNotifications
import os
@testable import RegularStaff

final class NotificationTests: XCTestCase {
    func testExistingWebRoutesAndReviewItemBecomeNativeDestinations() {
        XCTAssertEqual(NotificationRouting.destination("/#/"), .review(ticketID: nil))
        XCTAssertNil(NotificationRouting.destination("/#/?redirect=elsewhere"))
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/t_42"), .ticket("t_42"))
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/item/m_9"), .orchestrator("m_9"))
        XCTAssertEqual(NotificationRouting.destination("/#/workspace/manager/m_9"), .orchestrator("m_9"))
        XCTAssertEqual(NotificationRouting.destination("/#/agents/chief-of-staff"), .chief)
        XCTAssertEqual(NotificationRouting.destination("/#/review?ticket=t_42"), .review(ticketID: "t_42"))
        XCTAssertEqual(NotificationRouting.destination("/#/review"), .review(ticketID: nil))
        for route in ["https://evil.example/#/workspace/t_42", "//#/workspace/t_42", "/#/workspace/a%2Fb", "/#/workspace/..", "/#/workspace/", "/#/review?ticket=", "/#/unknown", "/#/workspace/t_42?redirect=evil", "/#/workspace/manager/m_9/t_42"] {
            XCTAssertNil(NotificationRouting.destination(route), route)
        }
    }

    /// The server's push content-state reaches the widget only if these keys decode; a mismatch
    /// fails silently.
    func testReviewLiveActivityContentStateDecodesTheSharedServerFixture() throws {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "review-live-activity", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "review-live-activity", withExtension: "json"))
#endif
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
        func state(_ key: String) throws -> ReviewActivityContentState {
            try JSONDecoder().decode(ReviewActivityContentState.self, from: JSONSerialization.data(withJSONObject: fixture[key]!))
        }
        XCTAssertEqual(try state("update"), ReviewActivityContentState(count: 4, skipped: 1, arrivedTitle: "Work move feels live and finishes clearly"))
        XCTAssertEqual(try state("clear"), ReviewActivityContentState(count: 0, skipped: 0, arrivedTitle: nil))
        // A server that sends no skipped count still decodes, and its words stay neutral.
        let legacy = try JSONDecoder().decode(ReviewActivityContentState.self, from: Data(#"{"count":3}"#.utf8))
        XCTAssertNil(legacy.skipped)
        XCTAssertEqual([legacy.headline, legacy.detail], ["3 to review.", "Ready to review."])
    }

    func testReviewLiveActivitySaysWhatReviewSays() {
        for (new, skipped) in [(0, 0), (3, 0), (0, 2), (2, 1)] {
            let activity = ReviewActivityContentState(count: new + skipped, skipped: skipped, arrivedTitle: nil)
            let review = ReviewSummary(newCount: new, skippedCount: skipped)
            XCTAssertEqual([activity.headline, activity.detail], [review.headline, review.detail], "\(new) new, \(skipped) skipped")
            if skipped > 0 { XCTAssertFalse(activity.headline.contains("\(new + skipped) new"), activity.headline) }
        }
        XCTAssertEqual(ReviewActivityContentState(count: 3, skipped: 1, arrivedTitle: nil).detail, "2 new, 1 skipped.")
        XCTAssertEqual(ReviewActivityContentState(count: 1, skipped: 1, arrivedTitle: nil).detail, "Nothing new.")
        XCTAssertTrue(ReviewActivityContentState(count: 1, skipped: 1, arrivedTitle: nil).onlySkipped)
    }

    /// Risk: reversed callbacks select and keep the older activity.
    func testInventorySelectsStartGenerationBeforeTokensAndKeepsLegacyOrderStable() throws {
        let older = LiveActivityTokens.Activity(id: "z-old", generation: 1, state: "active")
        let newer = LiveActivityTokens.Activity(id: "a-new", generation: 2, state: "active")
        let retained = LiveActivityTokens.Activity(id: "retained", generation: 0, state: "ended")
        let beforeTokens = ReviewActivityInventory.snapshot(activities: [older, newer, retained], tokens: [:], pushToStart: nil)
        XCTAssertEqual(beforeTokens.selectedActivityID, "a-new")
        XCTAssertNil(beforeTokens.updateToken)
        let afterReversedCallbacks = ReviewActivityInventory.snapshot(activities: [newer, older],
            tokens: ["a-new": "new-token", "z-old": "late-old-token"], pushToStart: nil)
        XCTAssertEqual(afterReversedCallbacks.selectedActivityID, "a-new")
        XCTAssertEqual(afterReversedCallbacks.updateToken, "new-token")
        let legacy = ["b", "a"].map { LiveActivityTokens.Activity(id: $0, generation: nil, state: "active") }
        XCTAssertEqual(ReviewActivityInventory.selectedID(legacy), ReviewActivityInventory.selectedID(Array(legacy.reversed())))
        XCTAssertNil(ReviewActivityInventory.selectedID([retained]))
        let newestRetained = LiveActivityTokens.Activity(id: "retained-new", generation: 3, state: "stale")
        XCTAssertEqual(ReviewActivityInventory.selectedID([older, newestRetained]), "retained-new")
        let newestEnded = LiveActivityTokens.Activity(id: "ended-new", generation: 4, state: "ended")
        XCTAssertNil(ReviewActivityInventory.selectedID([older, newestEnded]))
        // ActivityKit removes the newer activity, so its generation must survive the removal.
        let watermark = try XCTUnwrap(beforeTokens.activities.compactMap(\.generation).max())
        let lateOldCallback = ReviewActivityInventory.snapshot(activities: [older], tokens: [older.id: "late-old-token"],
            pushToStart: nil, minimumGeneration: watermark)
        XCTAssertNil(lateOldCallback.selectedActivityID)
        XCTAssertNil(lateOldCallback.updateToken)
        XCTAssertEqual(lateOldCallback.observedGeneration, watermark)
        XCTAssertNil(ReviewActivityInventory.selectedID(legacy, minimumGeneration: watermark))
        XCTAssertEqual(ReviewActivityInventory.selectedID([newer], minimumGeneration: watermark), newer.id)
        XCTAssertEqual(ReviewActivityInventory.selectedID([newestRetained], minimumGeneration: 3), newestRetained.id)
    }

    func testLiveActivityInventoryEncoding() throws {
        let empty = try JSONSerialization.jsonObject(with: JSONEncoder().encode(LiveActivityTokens())) as! [String: Any]
        XCTAssertEqual((empty["activities"] as? [Any])?.count, 0)
        XCTAssertTrue(empty["selected_activity_id"] is NSNull)
        XCTAssertTrue(empty["update_token"] is NSNull)
        XCTAssertNil(empty["push_to_start_token"])
        let legacy = LiveActivityTokens.Activity(id: "legacy", generation: nil, state: "stale")
        let fields = try JSONSerialization.jsonObject(with: JSONEncoder().encode(legacy)) as! [String: Any]
        XCTAssertTrue(fields["generation"] is NSNull)
    }

    /// Reports must never overtake a request or acknowledge a generation unseen by that snapshot.
    func testInventoryReportsSerializeAndRetainObservedGeneration() throws {
        var reports = ReviewActivityReports()
        let empty = LiveActivityTokens()
        var token = empty
        token.selectedActivityID = "new"
        token.updateToken = "token"
        reports.append(empty, observedGeneration: 0)
        XCTAssertEqual(try XCTUnwrap(reports.next()).revision, 1)
        reports.append(token, observedGeneration: 2)
        XCTAssertNil(reports.next())
        reports.finish(success: true)
        let next = try XCTUnwrap(reports.next())
        XCTAssertEqual(next.snapshot, token)
        XCTAssertEqual(next.observedGeneration, 2)
        XCTAssertEqual(next.revision, 2)
        reports.finish(success: false)
        XCTAssertEqual(try XCTUnwrap(reports.next()).revision, 3)
        reports.finish(success: true)
        reports.append(empty, observedGeneration: 2)
        XCTAssertEqual(try XCTUnwrap(reports.next()).observedGeneration, 2)
    }

    @MainActor func testControllerSerializesReportsAndRejectsLateRegistrationScope() async throws {
        SerialLiveActivityURLProtocol.reset()
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, SerialLiveActivityURLProtocol.self]
        let session = URLSession(configuration: configuration)
        // The session stays open: a controller that a test left behind must not end the process.
        defer { SerialLiveActivityURLProtocol.reset() }
        let suite = "serial-push-\(UUID().uuidString)"
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let controller = NotificationController(registrationEnabled: true, defaults: UserDefaults(suiteName: suite)!,
                                                notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
        let api = APIClient(baseURL: URL(string: "https://serial-push.invalid")!, session: session)
        var empty = LiveActivityTokens()
        var enumerationGenerations: [Int] = []
        controller.refreshInventory = { generation in
            enumerationGenerations.append(generation)
            controller.liveActivityTokensChanged(empty)
        }
        defer { controller.refreshInventory = nil }
        controller.receivedDeviceToken(Data([1]))
        let refresh = Task { await controller.refresh(using: api) }
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 1 }
        let first = try XCTUnwrap(SerialLiveActivityURLProtocol.reports.first)
        XCTAssertEqual(first.fields["registration_version"] as? Int, 1)
        empty.activities = [LiveActivityTokens.Activity(id: "new", generation: nil, state: "active")]
        empty.selectedActivityID = "new"
        empty.updateToken = "new-token"
        controller.liveActivityTokensChanged(empty)
        for _ in 0..<20 { await Task.yield() }
        XCTAssertEqual(SerialLiveActivityURLProtocol.reports.count, 1, "The second request cannot overtake the held first request")
        first.transport.complete(generation: 0)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 2 }
        let second = SerialLiveActivityURLProtocol.reports[1]
        XCTAssertEqual(second.fields["revision"] as? Int, 2)
        XCTAssertEqual(second.fields["update_token"] as? String, "new-token")
        controller.receivedDeviceToken(Data([2]))
        try await waitFor { SerialLiveActivityURLProtocol.registrations == 2 }
        second.transport.complete(generation: 99)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 3 }
        let replacement = SerialLiveActivityURLProtocol.reports[2]
        XCTAssertEqual(replacement.fields["registration_version"] as? Int, 2)
        XCTAssertEqual(replacement.fields["revision"] as? Int, 1)
        XCTAssertEqual(replacement.fields["observed_generation"] as? Int, 0, "The old scope's late generation cannot affect this registration")
        replacement.transport.complete(generation: 3)
        try await waitFor { SerialLiveActivityURLProtocol.reports.count == 4 }
        let reenumerated = SerialLiveActivityURLProtocol.reports[3]
        XCTAssertEqual(enumerationGenerations.last, 3, "The fresh ActivityKit enumeration receives the acknowledged watermark")
        XCTAssertEqual(reenumerated.fields["observed_generation"] as? Int, 3)
        XCTAssertEqual(reenumerated.fields["revision"] as? Int, 2)
        reenumerated.transport.complete(generation: 3)
        await refresh.value
    }

    /// The iPhone's part of `ReviewLiveActivityController`: it keeps the highest generation that it saw.
    @MainActor private final class CardScreen {
        var highest = 0
        var cards: [LiveActivityTokens.Activity] = []
        var left = Set<String>()
        var last = LiveActivityTokens()
    }

    /// The first home names `generation` in its answer to a card report, and can have a card with the
    /// generation `card`. The next one starts a card now.
    @MainActor private func selectedCard(afterAHomeWith generation: Int, card: Int? = nil) async throws -> String? {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "card-generations-\(UUID().uuidString)"
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        HomesStub.answer { request in
            let number = request.url?.host == "fern-cards.invalid" ? generation : 0
            return .json(#"{"registered":true,"applied":true,"generation":\#(number),"registration_version":1}"#)
        }
        func reports(_ host: String) -> Int {
            HomesStub.requests.count { $0.url?.host == host && $0.url?.path == "/api/notifications/apns/live-activity" }
        }
        let controller = NotificationController(registrationEnabled: true, defaults: UserDefaults(suiteName: suite)!,
            notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
        let screen = CardScreen()
        if let card { screen.cards = [.init(id: "old", generation: card, state: "active")] }
        controller.refreshInventory = { [weak controller] minimum in
            screen.highest = max(screen.highest, minimum)
            screen.last = ReviewActivityInventory.snapshot(activities: screen.cards.filter { !screen.left.contains($0.id) }, tokens: [:],
                                                           pushToStart: "start", minimumGeneration: screen.highest)
            controller?.liveActivityTokensChanged(screen.last)
        }
        controller.leaveCards = { screen.highest = 0; screen.left.formUnion(screen.cards.map(\.id)) }
        controller.receivedDeviceToken(Data([1]))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://fern-cards.invalid")!, session: session))
        try await waitFor { reports("fern-cards.invalid") > 0 }
        try await Task.sleep(for: .milliseconds(30))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://oak-cards.invalid")!, session: session))
        try await waitFor { reports("oak-cards.invalid") > 0 }
        screen.cards.append(.init(id: "card", generation: Self.now, state: "active"))
        controller.refreshInventory?(0)
        return screen.last.selectedActivityID
    }
    private static var now: Int { Int(Date.now.timeIntervalSince1970 * 1000) }

    /// The cards of each home start with their own generations.
    @MainActor func testTheNextHomeKeepsItsCardAfterALargeGeneration() async throws {
        let selected = try await selectedCard(afterAHomeWith: 1 << 60)
        XCTAssertEqual(selected, "card")
    }

    /// The clock of the first home is a little fast.
    @MainActor func testAChangeOfHomeForgetsTheGenerations() async throws {
        let selected = try await selectedCard(afterAHomeWith: Self.now + 1_800_000)
        XCTAssertEqual(selected, "card")
    }

    /// ActivityKit can still list a card of the last home.
    @MainActor func testACardOfTheLastHomeDoesNotEndTheCardOfTheNextHome() async throws {
        let selected = try await selectedCard(afterAHomeWith: 0, card: Self.now + 1_800_000)
        XCTAssertEqual(selected, "card")
    }

    /// A background reply can save the move before the open app has the new address.
    @MainActor func testAnAnnouncedMoveKeepsTheCardsAlsoForARefreshWithTheOldAddress() async throws {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "moved-cards-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        let old = URL(string: "https://former-cards.invalid")!, new = URL(string: "https://current-cards.invalid")!
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0))
        try SettingsServerAddress.select(saved, in: defaults)
        let controller = NotificationController(registrationEnabled: false, defaults: defaults, notificationAuthorization: { .authorized })
        var left = 0
        controller.leaveCards = { left += 1 }
        await controller.refresh(using: APIClient(baseURL: old, session: session))
        try SettingsServerAddress.confirm(HomeLocation(address: new, id: "fern", number: 1), replacing: saved, in: defaults)
        for address in [old, new, old, new] {
            await controller.refresh(using: APIClient(baseURL: address, session: session))
        }
        XCTAssertEqual(left, 0)
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://oak-cards.invalid")!, session: session))
        XCTAssertEqual(left, 1)
    }

    func testACardWithALargeGenerationEndsAndTheOthersStay() {
        let far = LiveActivityTokens.Activity(id: "far", generation: 1 << 60, state: "active")
        let good = LiveActivityTokens.Activity(id: "good", generation: Self.now, state: "active")
        let snapshot = ReviewActivityInventory.snapshot(activities: [far, good], tokens: [:], pushToStart: nil)
        XCTAssertEqual(snapshot.selectedActivityID, "good")
        XCTAssertEqual(snapshot.activities, [good])
        XCTAssertEqual(snapshot.observedGeneration, good.generation)
    }

    /// Risk: a home that the person left still sends its messages to this iPhone, also when that
    /// home was off during the change, or the stop reaches the home that the person uses now.
    @MainActor func testTheHomeThatThePhoneLeftStopsItsNotificationsAlsoWhenItWasOff() async throws {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "left-home-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        func start() -> NotificationController {
            let controller = NotificationController(registrationEnabled: true, defaults: defaults,
                notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
            controller.receivedDeviceToken(Data([1]))
            return controller
        }
        func sent(_ method: String, _ host: String) -> Int {
            HomesStub.requests.filter { $0.httpMethod == method && $0.url?.host == host && $0.url?.path == "/api/notifications/apns/devices" }.count
        }
        func registered(_ controller: NotificationController, _ host: String, times: Int) -> Bool {
            sent("PUT", host) == times && controller.registrationMessage == "This device is registered for notifications."
        }
        let fern = APIClient(baseURL: URL(string: "https://fern-home.invalid")!, session: session)
        let oak = APIClient(baseURL: URL(string: "https://oak-home.invalid")!, session: session)
        let answer = #"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#
        HomesStub.answer { _ in .json(answer) }
        let id = try NativeClientIdentity.deviceID()

        let first = start()
        await first.refresh(using: fern)
        XCTAssertEqual(sent("PUT", "fern-home.invalid"), 1)
        await first.refresh(using: oak)
        try await waitFor { sent("DELETE", "fern-home.invalid") == 1 && registered(first, "oak-home.invalid", times: 2) }
        XCTAssertNil(first.leftHomeStillNotifies)

        await first.refresh(using: fern)
        try await waitFor { sent("DELETE", "oak-home.invalid") == 1 && registered(first, "fern-home.invalid", times: 3) }
        await first.refresh(using: oak)
        try await waitFor { sent("DELETE", "fern-home.invalid") == 2 && registered(first, "oak-home.invalid", times: 4) }
        HomesStub.answer { $0.url?.host == "oak-home.invalid" ? .fails(.timedOut) : .json(answer) }
        try NativeClientIdentity.adopt(UUID().uuidString)
        await first.refresh(using: fern)
        try await waitFor { first.leftHomeStillNotifies == oak.baseURL }
        first.toldAboutLeftHome()
        await first.refresh(using: fern)
        try await waitFor { sent("DELETE", "oak-home.invalid") == 3 }
        XCTAssertNil(first.leftHomeStillNotifies, "The person hears it once")

        HomesStub.answer { _ in .json(answer) }
        let next = start()
        await next.refresh(using: fern)
        try await waitFor { sent("DELETE", "oak-home.invalid") == 4 }
        XCTAssertEqual(HomesStub.requests.last { $0.httpMethod == "DELETE" }.flatMap(HomesStub.deviceID), id)
        try await waitFor { defaults.data(forKey: "regularstaff.push.registrations").map { !String(decoding: $0, as: UTF8.self).contains("oak-home") } ?? false }
        await next.refresh(using: fern)
        for _ in 0..<50 { await Task.yield() }
        XCTAssertEqual(sent("DELETE", "oak-home.invalid"), 4, "A home that stopped is not asked again")
        XCTAssertEqual(sent("DELETE", "fern-home.invalid"), 2, "The home in use is never asked to stop")
    }

    /// Risk: an iPhone that is off gets notifications again after a new start of the app or a change
    /// of home, or its home never hears of it because it was off at that moment.
    @MainActor func testTurnOffHoldsAfterARestartAndAChangeOfHome() async throws {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "turned-off-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        func start() -> NotificationController {
            let controller = NotificationController(registrationEnabled: true, defaults: defaults,
                notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
            controller.receivedDeviceToken(Data([1]))
            return controller
        }
        func sent(_ method: String, _ host: String) -> Int {
            HomesStub.requests.filter { $0.httpMethod == method && $0.url?.host == host && $0.url?.path == "/api/notifications/apns/devices" }.count
        }
        let fern = APIClient(baseURL: URL(string: "https://fern-off.invalid")!, session: session)
        let oak = APIClient(baseURL: URL(string: "https://oak-off.invalid")!, session: session)
        let answer = #"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#
        HomesStub.answer { $0.httpMethod == "DELETE" ? .fails(.timedOut) : .json(answer) }

        let first = start()
        await first.refresh(using: fern)
        XCTAssertEqual(sent("PUT", "fern-off.invalid"), 1)
        await first.turnOff()
        XCTAssertEqual(sent("DELETE", "fern-off.invalid"), 1)
        XCTAssertTrue(first.homeStillNotifies, "The home did not answer, so the page says so")
        XCTAssertNil(first.leftHomeStillNotifies, "The home in use is not a home that the person left")

        HomesStub.answer { _ in .json(answer) }
        let next = start()
        XCTAssertTrue(next.turnedOff)
        await next.refresh(using: fern)
        try await waitFor { sent("DELETE", "fern-off.invalid") == 2 && !next.homeStillNotifies }
        await next.refresh(using: oak)
        for _ in 0..<50 { await Task.yield() }
        XCTAssertEqual(sent("PUT", "fern-off.invalid") + sent("PUT", "oak-off.invalid"), 1)

        await next.turnOn()
        XCTAssertEqual(sent("PUT", "oak-off.invalid"), 1)
        XCTAssertFalse(start().turnedOff)
    }

    /// Risk: the home gets a new address, and the stop at the old address deletes the one token
    /// that the home keeps for both. Notifications are then off until the next start.
    @MainActor func testVerifiedMoveCarriesPushWithoutRevokingAtTheOldAddress() async throws {
        let suite = "moved-push-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let session = HomesStub.session()
        HomesStub.reset()
        defer { HomesStub.reset(); defaults.removePersistentDomain(forName: suite) }
        let old = URL(string: "https://former.invalid")!
        let new = URL(string: "https://current.invalid")!
        HomesStub.answer { _ in .json(#"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#) }
        let controller = NotificationController(registrationEnabled: true, defaults: defaults,
            notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
        controller.receivedDeviceToken(Data([1]))
        for (number, url) in [old, new].enumerated() {
            let proof = HomeLocation(address: url, id: "fern", number: number)
            // The home announces the move.
            if let saved = SettingsServerAddress.selection(in: defaults) { try SettingsServerAddress.confirm(proof, replacing: saved, in: defaults) }
            else { try SettingsServerAddress.select(SavedHome(address: url, location: proof), in: defaults) }
            await controller.refresh(using: APIClient(baseURL: url, session: session))
        }
        XCTAssertTrue(HomesStub.requests.contains { $0.httpMethod == "PUT" && $0.url?.host == new.host })
        XCTAssertFalse(HomesStub.requests.contains { $0.httpMethod == "DELETE" })
        XCTAssertNil(controller.leftHomeStillNotifies)
    }

    @MainActor func testReplyUsesSavedMoveProofAndWaitsForTheRequiredUpdate() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        let old = URL(string: "https://former-reply.invalid")!
        let new = URL(string: "https://updated-reply.invalid")!
        let gate = "regularstaff.updateRequired.\(NativeBuildGate.build).https://updated-reply.invalid:443"
        HomesStub.reset()
        defer {
            HomesStub.reset()
            UserDefaults.standard.removeObject(forKey: gate)
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            try? FileManager.default.removeItem(at: directory)
        }
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0))
        try SettingsServerAddress.select(saved)
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let controller = NotificationController(registrationEnabled: false, replyOutbox: outbox,
            notificationAuthorization: { .denied }, postLocalNotification: { _ in XCTFail("Reply must stay queued") })
        await controller.refresh(using: APIClient(baseURL: old, session: HomesStub.session()))
        HomesStub.answer { request in
            if request.url?.host == "former-reply.invalid" {
                return .location(503, #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://updated-reply.invalid"}"#, nil)
            }
            let header = Data(#"{"state":"active","server_id":"fern","move_number":1}"#.utf8).base64EncodedString()
            return .location(426, "{}", header)
        }
        let reply = NotificationReply(serverURL: new, conversationID: "c_original", messageID: "source:7", owner: .chief)
        await controller.receivedReply(reply, text: "Private reply", notificationID: "push")
        XCTAssertEqual(SettingsServerAddress.saved(), new)
        XCTAssertTrue(NativeBuildGate.requiresUpdate(new))
        XCTAssertEqual(outbox.waitingMessages(LocalStore.server(new)), 1)
        // A late registration of the test before can still arrive here, for a home of its own.
        let asked = HomesStub.requests.filter { [old.host, new.host].contains($0.url?.host) }
        XCTAssertTrue(asked.allSatisfy { $0.httpMethod == "GET" && $0.url?.path == "/api/server-link" })
    }

    @MainActor func testOldNotificationKeepsItsReplyIDAndMovesTheOpenApp() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let previous = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        let old = URL(string: "https://old-notification.invalid")!
        let new = URL(string: "https://new-notification.invalid")!
        let session = HomesStub.session()
        HomesStub.reset()
        defer {
            HomesStub.reset()
            UserDefaults.standard.set(previous, forKey: "regularstaff.baseURL")
            try? FileManager.default.removeItem(at: directory)
        }
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0))
        try SettingsServerAddress.select(saved)
        let app = AppStore(baseURL: old, session: session)
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let controller = NotificationController(registrationEnabled: false, replyOutbox: outbox,
            notificationAuthorization: { .denied }, postLocalNotification: { _ in XCTFail("The same home must accept the reply") })
        await controller.refresh(using: app.client)
        let reply = NotificationReply(serverURL: old, conversationID: "c_original", messageID: "source:7", owner: .chief)
        let id = try NotificationReplies.work(reply: reply, text: "Fictional reply", notificationID: "push", selectedServer: old).id
        HomesStub.answer { request in
            if request.url?.host == "old-notification.invalid" {
                return .location(503, #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://new-notification.invalid"}"#, nil)
            }
            let active = #"{"state":"active","server_id":"fern","move_number":1}"#
            if request.url?.path == "/api/server-link" { return .json(active) }
            if request.url?.path.contains("/owner-sends/") == true {
                return .location(200, #"{"outcome":{"outcome":"delivered"}}"#, Data(active.utf8).base64EncodedString())
            }
            return .location(200, #"{"conversation_id":"c_original","fate":"accepted","message_id":"m"}"#, Data(active.utf8).base64EncodedString())
        }
        await controller.receivedReply(reply, text: "Fictional reply", notificationID: "push")
        XCTAssertEqual(controller.verifiedMove, new)
        app.adoptSavedMove()
        XCTAssertEqual(app.baseURL, new)
        await controller.receivedReply(reply, text: "Fictional reply", notificationID: "push")
        XCTAssertEqual(HomesStub.requests.filter { $0.httpMethod == "POST" }.map { $0.url?.host }, [new.host])
        XCTAssertEqual(outbox.work(LocalStore.server(new), id: id)?.state, .sent)
    }

    @MainActor func testTheSameHomeAtANewAddressKeepsItsNotifications() async throws {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "same-home-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        let home = OSAllocatedUnfairLock(initialState: (holdsToken: false, stops: 0))
        HomesStub.answer { request in
            if request.url?.path == "/api/notifications/apns/devices" {
                home.withLock { $0.holdsToken = request.httpMethod == "PUT"; if !$0.holdsToken { $0.stops += 1 } }
            }
            return .json(#"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#)
        }
        let controller = NotificationController(registrationEnabled: true, defaults: defaults,
            notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
        controller.receivedDeviceToken(Data([1]))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://studio.invalid")!, session: session))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://studio-new.invalid")!, session: session))
        try await waitFor { home.withLock { $0.stops == 1 && $0.holdsToken } }
        XCTAssertNil(controller.leftHomeStillNotifies)
        // The third registration is the one after the stop. Its answer ends this part, so no late
        // request of this part gets an answer of the next one.
        try await waitFor {
            HomesStub.requests.count { $0.httpMethod == "PUT" && $0.url?.path == "/api/notifications/apns/devices" } == 3
                && controller.registrationMessage == "This device is registered for notifications."
        }

        // The person goes to another home, and comes back at the first address while the stop of
        // the second one is still on its way. The home takes the registration before that stop.
        let answer = #"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#
        HomesStub.answer { request in
            guard request.url?.path == "/api/notifications/apns/devices" else { return .json(answer) }
            if request.url?.host == "oak-home.invalid" { return request.httpMethod == "PUT" ? .json(answer) : .fails(.timedOut) }
            if request.httpMethod == "PUT" { home.withLock { $0.holdsToken = true } }
            return .held(answer)
        }
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://oak-home.invalid")!, session: session))
        try await waitFor { HomesStub.held("DELETE") == 1 }
        let back = Task { await controller.refresh(using: APIClient(baseURL: URL(string: "https://studio.invalid")!, session: session)) }
        try await waitFor { HomesStub.held("PUT") == 1 }
        home.withLock { $0.holdsToken = false }
        HomesStub.release("DELETE")
        // The phone hears the stop first, while its registration is still open.
        try await waitFor { defaults.data(forKey: "regularstaff.push.registrations").map { !String(decoding: $0, as: UTF8.self).contains("studio-new") } ?? false }
        HomesStub.release("PUT")
        try await waitFor { HomesStub.held("PUT") == 1 }
        XCTAssertTrue(home.withLock { $0.holdsToken }, "The last thing that the home hears is a registration")
        HomesStub.release("PUT")
        await back.value
    }

    /// Risk: after Remove, another home that the person used before still sends its messages to
    /// this iPhone, or the iPhone keeps an address, a token or an old ID to stop them.
    @MainActor func testRemoveKeepsNothingAndAsksEachOtherHomeOnceToStop() async throws {
        HomesStub.reset()
        let session = HomesStub.session()
        let suite = "removed-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { HomesStub.reset(); UserDefaults().removePersistentDomain(forName: suite) }
        let answer = #"{"registered":true,"applied":true,"generation":0,"registration_version":1}"#
        func asked(_ method: String, _ host: String) -> [URLRequest] {
            HomesStub.requests.filter { $0.httpMethod == method && $0.url?.host == host && $0.url?.path == "/api/notifications/apns/devices" }
        }
        HomesStub.answer { $0.httpMethod == "DELETE" ? .held(answer) : .json(answer) }
        let id = try NativeClientIdentity.deviceID()
        let controller = NotificationController(registrationEnabled: true, defaults: defaults,
            notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
        controller.receivedDeviceToken(Data([1]))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://pine-home.invalid")!, session: session))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://elm-home.invalid")!, session: session))
        try await waitFor { HomesStub.held("DELETE") == 1 }
        XCTAssertEqual(asked("PUT", "elm-home.invalid").count, 1)

        // Apple's token can arrive during the erase: it must make no new ID, and must not bring
        // this iPhone back to the Devices list.
        let real = DeviceRemoval.announce
        DeviceRemoval.announce = { _ in }
        defer { DeviceRemoval.announce = real; DeviceRemoval.startAgain() }
        DeviceRemoval.refused(by: URL(string: "https://elm-home.invalid")!, deviceID: id)
        try NativeClientIdentity.forget()
        controller.receivedDeviceToken(Data([2]))
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(asked("PUT", "elm-home.invalid").count, 1)
        XCTAssertNil(NativeClientIdentity.current())

        controller.forgetHomes()
        XCTAssertNil(defaults.object(forKey: "regularstaff.push.registrations"))
        try NativeClientIdentity.adopt(UUID().uuidString)
        try await waitFor { HomesStub.held("DELETE") == 2 }
        XCTAssertEqual(asked("DELETE", "pine-home.invalid").last.flatMap(HomesStub.deviceID), id, "The other home knows the old ID")
        XCTAssertTrue(asked("DELETE", "elm-home.invalid").isEmpty)

        controller.receivedDeviceToken(Data([1]))
        await controller.refresh(using: APIClient(baseURL: URL(string: "https://pine-home.invalid")!, session: session))
        try await waitFor { asked("PUT", "pine-home.invalid").count == 2 && controller.registrationMessage == "This device is registered for notifications." }
        HomesStub.release("DELETE")
        try await waitFor { asked("PUT", "pine-home.invalid").count >= 3 }
    }

    @MainActor private func waitFor(_ predicate: () -> Bool, file: StaticString = #filePath, line: UInt = #line) async throws {
        for _ in 0..<2_000 {
            if predicate() { return }
            try? await Task.sleep(for: .milliseconds(1))
        }
        XCTFail("The held transport did not reach the expected boundary", file: file, line: line)
        throw URLError(.timedOut)
    }

    @MainActor func testColdLaunchRetainsTapAndRejectsAnotherServer() throws {
        let controller = NotificationController()
        let payload: [AnyHashable: Any] = ["server_url": "https://home.example:443/", "route": "/#/workspace/t_42"]
        controller.receivedTap(NotificationRouting.parse(payload))
        XCTAssertNotNil(controller.pendingOpen)
        XCTAssertEqual(controller.consumeOpen(for: URL(string: "https://home.example")!), .ticket("t_42"))
        XCTAssertNil(controller.consumeOpen(for: URL(string: "https://home.example")!))
        controller.receivedTap(nil, notificationID: NotificationActions.homeBack)
        XCTAssertNil(controller.pendingOpen)
        XCTAssertNil(controller.routingError)
        controller.receivedTap(nil, notificationID: "unknown-push")
        XCTAssertNotNil(controller.routingError)
        controller.routingError = nil
        var failure = payload
        failure["failed_reply_conversation"] = "c_original"
        controller.receivedTap(NotificationRouting.parse(failure))
        XCTAssertEqual(controller.pendingOpen?.conversationID, "c_original")
        XCTAssertNil(controller.consumeOpen(for: URL(string: "https://other.example")!))
        XCTAssertNotNil(controller.routingError)
        XCTAssertNil(NotificationRouting.parse(["route": "/#/workspace/t_42"]))
        XCTAssertNil(NotificationRouting.parse(["server_url": "https://user:pass@home.example", "route": "/#/review"]))
    }

    func testReplyRequiresOriginalConversationAndSupportedRecipient() throws {
        var payload: [AnyHashable: Any] = ["server_url": "https://home.example", "reply": [
            "conversation_id": "c_original", "message_id": "c_original:7", "recipient_kind": "manager", "recipient_id": "m_original"
        ]]
        payload["aps"] = ["alert": ["title": "Garden", "body": "Private message"]]
        let reply = try XCTUnwrap(NotificationRouting.reply(payload))
        XCTAssertEqual(reply.name, "Garden")
        XCTAssertEqual(reply.conversationID, "c_original")
        XCTAssertEqual(reply.owner, .manager("m_original"))
        let work = try NotificationReplies.work(reply: reply, text: "Keep this conversation", notificationID: "push-1", selectedServer: reply.serverURL)
        XCTAssertEqual(work.message?.conversationId, "c_original")
        XCTAssertThrowsError(try NotificationReplies.work(reply: reply, text: "Reply", notificationID: "push-1", selectedServer: URL(string: "https://other.example")!))
        XCTAssertThrowsError(try NotificationReplies.work(reply: reply, text: " \n", notificationID: "push-1", selectedServer: reply.serverURL))
        payload["reply"] = ["recipient_kind": "manager", "recipient_id": "m_new"]
        XCTAssertNil(NotificationRouting.reply(payload), "A legacy alert cannot borrow the recipient's current conversation")
        payload["reply"] = ["conversation_id": "../other", "message_id": "source", "recipient_kind": "manager", "recipient_id": "m_original"]
        XCTAssertNil(NotificationRouting.reply(payload))
        payload["reply"] = ["conversation_id": "c_original", "message_id": "source", "recipient_kind": "retired", "recipient_id": "r_retired"]
        XCTAssertNil(NotificationRouting.reply(payload))
    }

    @MainActor func testReplyBeforeHomeSelectionDoesNotEnqueueWorkForPayloadOrigin() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let reply = NotificationReply(serverURL: URL(string: "https://other-server.invalid")!, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { nil }, postLocalNotification: { notices.append($0) })

        await controller.receivedReply(reply, text: "Private reply", notificationID: "unconfigured-push")

        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(reply.serverURL)).isEmpty)
        XCTAssertEqual(notices.count, 1)
        XCTAssertNil(notices.first?.content.userInfo["server_url"])
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor func testReplyWithoutValidDestinationPostsLocalFailureNotification() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let selected = URL(string: "https://reply-test.invalid")!
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        let invalid = NotificationRouting.reply(["server_url": selected.absoluteString, "reply": ["conversation_id": "../wrong"]])
        await controller.receivedReply(invalid, text: "Private reply", notificationID: "invalid-push")
        assertUnsentNotice(notices, selectedServer: selected)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(selected)).isEmpty)
        XCTAssertNotNil(controller.routingError)
    }

    @MainActor func testReplyForAnotherServerPostsLocalFailureNotification() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("reply.store")))
        let selected = URL(string: "https://reply-test.invalid")!
        let reply = NotificationReply(serverURL: URL(string: "https://other-server.invalid")!, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        await controller.receivedReply(reply, text: "Private reply", notificationID: "other-server-push")
        assertUnsentNotice(notices, selectedServer: selected)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(selected)).isEmpty)
        XCTAssertTrue(try outbox.store.outgoing.allSummaries(server: LocalStore.server(reply.serverURL)).isEmpty)
        XCTAssertNotNil(controller.routingError)
    }

    /// Risk: the app registers without a press, so a passing loss leaves a raw system error in Settings.
    @MainActor func testAFailedRegistrationUsesTheSharedWordsForALoss() async throws {
        defer { HomesStub.reset() }
        let suite = "registration-words-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let api = APIClient(baseURL: URL(string: "https://fern-home.invalid")!, session: HomesStub.session())
        for (answer, words) in [(HomesStub.Answer.fails(.notConnectedToInternet), ServerActionFailure.notDone),
                                (.status(502), ServerActionFailure.notConfirmed),
                                (.status(500), "Could not register this device: Server returned HTTP 500.")] {
            HomesStub.reset()
            HomesStub.answer { _ in answer }
            let controller = NotificationController(registrationEnabled: true, defaults: defaults,
                notificationAuthorization: { .authorized }, bundleIdentifier: { "com.regularstaff.ios.test" })
            controller.receivedDeviceToken(Data([1]))
            await controller.refresh(using: api)
            XCTAssertEqual(controller.registrationMessage, words)
        }
    }

    @MainActor func testNotificationReplySaveFailurePostsLocalFailureWithoutDispatchableWork() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        var fail = false
        let store = LocalStore(url: directory.appendingPathComponent("reply.store"), beforeSave: { if fail { throw CocoaError(.fileWriteUnknown) } })
        let outbox = Outbox(store: store)
        let selected = URL(string: "https://reply-test.invalid")!
        let server = LocalStore.server(selected)
        try store.put(server: server, kind: "draft", id: "composer", data: Data("Unfinished draft".utf8))
        let reply = NotificationReply(serverURL: selected, conversationID: "c_original", messageID: "source:7", owner: .chief)
        var notices: [UNNotificationRequest] = []
        let controller = NotificationController(replyOutbox: outbox, selectedServer: { selected }, postLocalNotification: { notices.append($0) })
        fail = true
        await controller.receivedReply(reply, text: "Private reply", notificationID: "save-failure-push")
        assertUnsentNotice(notices, selectedServer: selected, destination: .chief)
        XCTAssertEqual(NotificationRouting.parse(try XCTUnwrap(notices.first).content.userInfo)?.conversationID, "c_original")
        XCTAssertTrue(try store.outgoing.allSummaries(server: server).isEmpty)
        XCTAssertEqual(store.draft(server: server, id: "composer"), "Unfinished draft")
        XCTAssertNotNil(store.outgoingError)
        XCTAssertTrue(try XCTUnwrap(controller.routingError).hasPrefix("Reply not saved: "))
    }

    @MainActor private func assertUnsentNotice(_ requests: [UNNotificationRequest], selectedServer: URL,
                                              destination: NotificationDestination = .review(ticketID: nil),
                                              file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertEqual(requests.count, 1, file: file, line: line)
        guard let notice = requests.first else { return }
        XCTAssertEqual(notice.content.title, "Reply not saved", file: file, line: line)
        XCTAssertEqual(notice.content.body, "Write it again in Regular Staff.", file: file, line: line)
        XCTAssertNil(notice.trigger, "The failure notice must appear immediately", file: file, line: line)
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.serverURL, selectedServer, file: file, line: line)
        XCTAssertEqual(NotificationRouting.parse(notice.content.userInfo)?.destination, destination, file: file, line: line)
        XCTAssertFalse(notice.content.body.contains("Private reply"), file: file, line: line)
        XCTAssertFalse(notice.content.body.contains("fileWriteUnknown"), file: file, line: line)
        XCTAssertNil(notice.content.userInfo["reply"], file: file, line: line)
    }

    func testRegistrationEncodesNativeContractAndSurfacesRejection() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, NativePushURLProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let device = NativePushRegistration(deviceToken: "0011aaff", bundleId: "com.regularstaff.ios.pios-notify", environment: "development")
        try await NativePushAPI(client: APIClient(baseURL: URL(string: "https://push-stub.invalid")!, session: session)).register(device)
        let api = NativePushAPI(client: APIClient(baseURL: URL(string: "https://push-stub.invalid")!, session: session))
        let version = try await api.registerForLiveActivity(device)
        XCTAssertEqual(version, 7)
        let response = try await api.reportLiveActivity(device, LiveActivityTokens(), registrationVersion: version, revision: 1, observedGeneration: 0)
        XCTAssertEqual(response.generation, 1)
        XCTAssertTrue(response.applied)
        try await api.unregister(device)
        do {
            try await NativePushAPI(client: APIClient(baseURL: URL(string: "https://rejected.invalid")!, session: session)).register(device)
            XCTFail("A refused registration must not be reported as connected")
        } catch let error as APIError { XCTAssertEqual(error.status, 503) }
    }
}

private final class NativePushURLProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
        }
        if request.url?.path == "/api/notifications/apns/live-activity" {
            guard let payload = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
                  payload["registration_version"] as? Int == 7,
                  payload["revision"] as? Int == 1,
                  payload["observed_generation"] as? Int == 0,
                  payload["selected_activity_id"] is NSNull,
                  payload["update_token"] is NSNull,
                  (payload["activities"] as? [Any])?.isEmpty == true else {
                client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
            }
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(#"{"registered":true,"applied":true,"generation":1}"#.utf8))
            client?.urlProtocolDidFinishLoading(self)
            return
        }
        guard ["PUT", "DELETE"].contains(request.httpMethod ?? ""), request.url?.path == "/api/notifications/apns/devices",
              request.value(forHTTPHeaderField: "Content-Type") == "application/json",
              let payload = try? JSONSerialization.jsonObject(with: body) as? [String: String],
              payload == ["device_token": "0011aaff", "bundle_id": "com.regularstaff.ios.pios-notify", "environment": "development"] else {
            client?.urlProtocol(self, didFailWithError: URLError(.badURL)); return
        }
        let status = request.url?.host == "rejected.invalid" ? 503 : 200
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(#"{"registered":true,"registration_version":7}"#.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

private final class SerialLiveActivityURLProtocol: URLProtocol, @unchecked Sendable {
    struct Report: Sendable {
        let transport: SerialLiveActivityURLProtocol
        let body: Data
        var fields: [String: Any] {
            (try? JSONSerialization.jsonObject(with: body)) as? [String: Any] ?? [:]
        }
    }
    private struct State: Sendable {
        var reports: [Report] = []
        var registrations = 0
    }
    private static let state = OSAllocatedUnfairLock(initialState: State())
    static var reports: [Report] { state.withLock { $0.reports } }
    static var registrations: Int { state.withLock { $0.registrations } }
    static func reset() { state.withLock { $0 = State() } }
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        var body = request.httpBody ?? Data()
        if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var buffer = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&buffer, maxLength: buffer.count)
                if count <= 0 { break }
                body.append(buffer, count: count)
            }
        }
        if request.url?.path == "/api/notifications/apns/devices" {
            let version = Self.state.withLock { state in
                state.registrations += 1
                return state.registrations
            }
            complete(body: #"{"registered":true,"registration_version":\#(version)}"#)
        } else if request.url?.path == "/api/notifications/settings" {
            complete(body: #"{"iphone_push":"direct"}"#)
        } else {
            let report = Report(transport: self, body: body)
            Self.state.withLock { $0.reports.append(report) }
        }
    }

    func complete(generation: Int) {
        complete(body: #"{"registered":true,"applied":true,"generation":\#(generation)}"#)
    }
    private func complete(body: String) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
