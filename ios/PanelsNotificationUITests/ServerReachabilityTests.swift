import XCTest

/// One walk through the three reasons the phone names. The loopback stub counts as a
/// Tailscale home through `--connection-test-hooks`, and the test fakes the tunnel and the
/// network path. A real listener stops for the outages. The Tailscale cover covers an open
/// sheet and gives it back; the banners leave every screen usable; saved work reaches the
/// server once.
final class ServerReachabilityTests: XCTestCase {
    @MainActor func testConnectionReasonsCoverBannerAndRecover() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        addTeardownBlock { MainActor.assumeIsolated { app.terminate() } }
        addTeardownBlock { [self] in
            MainActor.assumeIsolated {
                guard (testRun?.totalFailureCount ?? 0) > 0 else { return }
                let hierarchy = XCTAttachment(string: app.debugDescription)
                hierarchy.name = "unreachable-app-hierarchy"
                hierarchy.lifetime = .keepAlways
                add(hierarchy)
                capture(app, "unreachable-failure")
            }
        }
        let env = ProcessInfo.processInfo.environment
        let base = try XCTUnwrap(env["PANELS_OFFLINE_STUB_URL"])
        let control = try XCTUnwrap(env["PANELS_REACHABILITY_CONTROL_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        func state(_ value: String) async throws {
            let (_, response) = try await URLSession.shared.data(from: URL(string: control + "/" + value)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        }
        ConnectionHook.tailscaleOn.post(); ConnectionHook.networkOn.post()
        app.launchArguments = ["--conversation-stub", base, "--connection-test-hooks"]
        app.launch()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 15))
        // Read the Chief online so its input and saved page are useful later, without a server.
        app.openDestination("sidebar-chief")
        let input = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 12))
        app.openDestination("sidebar-review")
        app.openReviewCards()
        let proposal = app.buttons["review.openTicket"]
        XCTAssertTrue(proposal.waitForExistence(timeout: 12))
        proposal.tap()
        let actions = app.buttons["ticket-actions"]
        XCTAssertTrue(actions.waitForExistence(timeout: 12))
        actions.tap()
        // The first row. A tall banner can push the last rows below the edge of the half sheet.
        let row = app.buttons["ticket-action-recap"]
        XCTAssertTrue(row.waitForExistence(timeout: 5))

        let open = app.buttons["tailscale-off.open"]
        let continueOffline = app.buttons["tailscale-off.offline"]
        let tailscaleBanner = app.buttons["connection-banner.tailscale"]
        let unreachable = app.otherElements["connection-banner.unreachable"]
        let offline = app.otherElements["connection-banner.offline"]
        let tellMe = app.buttons["connection-banner.tell-me"]
        // A real short refusal must remain quiet, including after the server returns.
        try await state("offline")
        try await Task.sleep(for: .seconds(2))
        XCTAssertFalse(unreachable.exists)
        try await state("online")
        XCTAssertTrue(row.isHittable)
        for _ in 0..<9 {
            XCTAssertFalse(unreachable.exists || open.exists, "A short drop must not leave a delayed banner or cover")
            try await Task.sleep(for: .seconds(1))
        }

        // Tailscale off: the cover rises above the open sheet.
        ConnectionHook.tailscaleOff.post()
        try await state("offline")
        leaveAndReturn(app)
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        XCTAssertTrue(hittable(open), "The cover's fade did not land")
        XCTAssertTrue(continueOffline.isHittable)
        XCTAssertFalse(row.isHittable, "The cover must block an already presented sheet")
        capture(app, "tailscale-off-above-sheet")
        continueOffline.tap()
        XCTAssertTrue(open.waitForNonExistence(timeout: 5))
        XCTAssertTrue(row.waitForExistence(timeout: 5))
        XCTAssertTrue(row.isHittable, "Continue offline must restore the same sheet")
        XCTAssertTrue(tailscaleBanner.waitForExistence(timeout: 5), "Continue offline leaves a sign")
        XCTAssertTrue(app.readableText("Tailscale is off. Messages will send when it’s back on.").exists)
        capture(app, "tailscale-off-banner-in-sheet")
        // The offline choice survives a background return during this outage.
        leaveAndReturn(app)
        for _ in 0..<10 {
            XCTAssertFalse(open.exists, "A background return must preserve Continue offline")
            try await Task.sleep(for: .seconds(1))
        }
        XCTAssertTrue(tailscaleBanner.exists)
        ConnectionHook.tailscaleOn.post()
        try await state("online")
        XCTAssertTrue(app.readableText("Back online.").waitForExistence(timeout: 35), "Tailscale's return says Back online.")
        XCTAssertFalse(tailscaleBanner.exists)
        capture(app, "tailscale-back-online")
        XCTAssertTrue(app.readableText("Back online.").waitForNonExistence(timeout: 10), "The note clears itself")

        // The home does not answer: a banner, and the sheet stays usable.
        try await state("offline")
        XCTAssertTrue(unreachable.waitForExistence(timeout: 30))
        XCTAssertFalse(open.exists, "With the tunnel up, the home itself does not answer")
        XCTAssertTrue(row.isHittable, "A home that does not answer must leave the open sheet usable")
        XCTAssertTrue(app.readableText("Can’t reach 127.0.0.1. It may be asleep, or its internet is down. Work waits until it’s back.").exists)
        capture(app, "unreachable-banner-in-sheet")
        app.buttons["Cancel"].tap()
        XCTAssertTrue(actions.waitForExistence(timeout: 5))
        tellMe.tap()
        XCTAssertTrue(app.readableText("We’ll tell you when it’s back.").waitForExistence(timeout: 5))
        XCTAssertFalse(tellMe.exists)
        capture(app, "unreachable-banner-tell-me")
        app.backButton.tap()
        XCTAssertTrue(proposal.waitForExistence(timeout: 8))
        app.openDestination("sidebar-chief")
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap()
        let message = "Written while the home was away"
        input.typeText(message)
        app.buttons["Send message"].tap()
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        line.tap()
        let savedMessage = app.collectionViews["conversation-thread"].readableTexts.matching(
            NSPredicate(format: "label == %@ OR value == %@", message, message)
        ).firstMatch
        XCTAssertTrue(savedMessage.waitForExistence(timeout: 5))
        capture(app, "unreachable-saved-message")

        // No network wins over the home, and its return does not forget the home's outage.
        ConnectionHook.networkOff.post()
        XCTAssertTrue(offline.waitForExistence(timeout: 8))
        XCTAssertTrue(app.readableText("You’re offline. Messages will send when you’re back.").exists)
        XCTAssertFalse(unreachable.exists)
        capture(app, "offline-banner")
        ConnectionHook.networkOn.post()
        XCTAssertTrue(unreachable.waitForExistence(timeout: 10), "A home that is still down is named again")
        XCTAssertTrue(app.readableText("We’ll tell you when it’s back.").exists, "Tell me survives the network flap")
        app.backButton.tap()

        // The home answers: "is back" because Tell me was tapped, and the message lands once.
        try await state("online")
        XCTAssertTrue(app.readableText("127.0.0.1 is back.").waitForExistence(timeout: 35))
        XCTAssertFalse(unreachable.exists)
        capture(app, "unreachable-recovered")
        let delivered = try await waitForMessage(base)
        XCTAssertEqual(delivered.messages.map(\.text), [message])
        XCTAssertEqual(delivered.writes.filter { $0 == "message" }.count, 1)

        // No network alone, then its return: "Back online.".
        try await Task.sleep(for: .seconds(5))
        ConnectionHook.networkOff.post()
        XCTAssertTrue(offline.waitForExistence(timeout: 8))
        ConnectionHook.networkOn.post()
        XCTAssertTrue(app.readableText("Back online.").waitForExistence(timeout: 10))
        XCTAssertFalse(offline.exists)

        // Large text: a fresh launch with the tunnel down finds the cover again, and it scrolls.
        app.terminate()
        app.launchArguments += ["--fake-tailscale-off", "-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        try await state("offline")
        app.launch()
        XCTAssertTrue(open.waitForExistence(timeout: 30))
        XCTAssertTrue(hittable(open), "The cover's fade did not land")
        if !continueOffline.isHittable { app.swipeUp() }
        XCTAssertTrue(continueOffline.isHittable)
        capture(app, "tailscale-off-large-text")
        try await state("online")
        XCTAssertTrue(open.waitForNonExistence(timeout: 35), "A real answer must dismiss the cover without a tap")
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 8))
    }

    private struct Delivery: Decodable {
        struct Message: Decodable { let id: String; let text: String }
        let writes: [String]
        let messages: [Message]
    }

    @MainActor private func delivery(_ base: String) async throws -> Delivery {
        let (data, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/delivery")!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        return try JSONDecoder().decode(Delivery.self, from: data)
    }

    @MainActor private func waitForMessage(_ base: String) async throws -> Delivery {
        let deadline = Date().addingTimeInterval(45)
        var value = try await delivery(base)
        while value.messages.isEmpty, Date() < deadline {
            try await Task.sleep(for: .seconds(1))
            value = try await delivery(base)
        }
        return value
    }

    /// The cover fades in, so a control exists a moment before it takes taps.
    @MainActor private func hittable(_ element: XCUIElement) -> Bool {
        let wait = XCTNSPredicateExpectation(predicate: NSPredicate(format: "isHittable == true"), object: element)
        return XCTWaiter().wait(for: [wait], timeout: 5) == .completed
    }

    /// A return is lost while the app still counts as the front app, and it then stays behind Home.
    @MainActor private func leaveAndReturn(_ app: XCUIApplication) {
        XCUIDevice.shared.press(.home)
        expectation(for: NSPredicate { _, _ in
            MainActor.assumeIsolated { app.state == .runningBackground || app.state == .runningBackgroundSuspended }
        }, evaluatedWith: nil)
        waitForExpectations(timeout: 10)
        app.activate()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 10), "The app did not come back to the front")
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
