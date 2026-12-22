import XCTest

/// One-off native detail and Dynamic Type reviews. Excluded from permanent release checks.
final class ConversationOperationTests: XCTestCase {
    /// One-off replacement proof through the real shell and navigation stream.
    /// Model checks cannot prove that the Chief page follows a changed server reference.
    @MainActor func testOwnerReplacementAgainstLocalStub() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        defer { app.terminate() }
        try await proof(base, "replacement/old")
        app.launch()
        app.openDestination("sidebar-chief", timeout: 8)
        let chiefScreen = app.descendants(matching: .any)["chief-screen"]
        XCTAssertTrue(chiefScreen.waitForExistence(timeout: 8))
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 8))
        let input = app.descendants(matching: .any).matching(identifier: "conversation-input").firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        if input.value as? String != "Draft survives replacement" {
            input.tap(); input.typeText("Draft survives replacement")
        }
        line.tap()
        let old = app.readableText("Old Chief transcript")
        let replacement = app.readableText("New Chief transcript")
        XCTAssertTrue(old.waitForExistence(timeout: 8))
        capture(app, "replacement-before")
        try await proof(base, "replacement/clear")
        XCTAssertTrue(old.waitForNonExistence(timeout: 8), "An unlinked owner retained its old transcript")
        XCTAssertEqual(input.value as? String, "Draft survives replacement")
        capture(app, "replacement-cleared")
        try await proof(base, "replacement/new")
        XCTAssertTrue(replacement.waitForExistence(timeout: 8))
        XCTAssertFalse(old.exists)
        XCTAssertEqual(input.value as? String, "Draft survives replacement")
        capture(app, "replacement-after")

        // Persist the OLD navigation and display through the normal app before
        // relaunch. The fixture reads the owned app's store in read-only mode
        // and refuses the transition unless BOTH saved views still name OLD.
        // The server then returns NEW through the normal startup stream.
        try await proof(base, "replacement/old")
        XCTAssertTrue(old.waitForExistence(timeout: 8))
        XCUIDevice.shared.press(.home)
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 5))
        // The app saves its view in a task as it leaves the front. Wait for that save, so
        // ending the app does not race it.
        var saved = false
        for _ in 0..<50 where !saved {
            let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/replacement/saved")!)
            saved = (response as? HTTPURLResponse)?.statusCode == 200
            if !saved { try await Task.sleep(for: .milliseconds(200)) }
        }
        XCTAssertTrue(saved, "The app saved its old Chief reference")
        app.terminate()
        try await proof(base, "replacement/relaunch-new")
        app.launch()
        app.openDestination("sidebar-chief", timeout: 8)
        XCTAssertTrue(line.waitForExistence(timeout: 8)); line.tap()
        XCTAssertTrue(replacement.waitForExistence(timeout: 8))
        XCTAssertFalse(old.exists)
        XCTAssertEqual(input.value as? String, "Draft survives replacement")
        capture(app, "replacement-cold-fresh-new")

        // An explicit Review link must keep its historical destination.
        let back = app.backButton
        back.tap(); XCTAssertTrue(line.waitForExistence(timeout: 5))
        app.openDestination("sidebar-review", timeout: 5)
        try await proof(base, "replacement/unread")
        app.openReviewCards()
        XCTAssertTrue(app.readableText("First unread message").waitForExistence(timeout: 8))
        let open = app.buttons["review.openConversation"]
        XCTAssertTrue(open.waitForExistence(timeout: 8)); open.tap()
        XCTAssertTrue(old.waitForExistence(timeout: 8))
        XCTAssertTrue(app.readableText("Historical conversation · read only").waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["Send message"].exists)
        capture(app, "replacement-explicit-history")
        // The conversation opens on top of Review, so Back returns to the card.
        back.tap(); XCTAssertTrue(open.waitForExistence(timeout: 5))

        // Record the separate Review-card risk. This is an observation, not a
        // claim that this Ticket fixes Review or all failures on the phone.
        try await proof(base, "replacement/old")
        app.openDestination("sidebar-chief", timeout: 5)
        XCTAssertTrue(line.waitForExistence(timeout: 5)); line.tap()
        XCTAssertTrue(old.waitForExistence(timeout: 8))
        back.tap(); XCTAssertTrue(line.waitForExistence(timeout: 5))
        try await proof(base, "replacement/unread")
        app.openDestination("sidebar-review", timeout: 5)
        app.openReviewCards()
        XCTAssertTrue(app.readableText("First unread message").waitForExistence(timeout: 8))
        let historical = app.readableText("Historical conversation · read only")
        XCTAssertTrue(historical.waitForNonExistence(timeout: 5))
        try await proof(base, "replacement/new")
        // Observe the historical state through the next streamed snapshots.
        // This observation can remain false without failing the Chief proof.
        _ = historical.waitForExistence(timeout: 3)
        let observation = "replacement/review-observation?historical=" + String(historical.exists)
            + "&reply=" + String(app.buttons["Send message"].exists)
        try await proof(base, observation)
        capture(app, "replacement-review-observation")
        let (data, _) = try await URLSession.shared.data(from: URL(string: base + "/proof/replacement/state")!)
        let state = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        let tails = try XCTUnwrap(state["tails"] as? [String])
        XCTAssertTrue(tails.contains("stub")); XCTAssertTrue(tails.contains("replacement"))
        print("Replacement transcript requests: \(tails)")
    }

    /// Scaled layout needs a native render; reuse the same host and loopback fixture.
    /// Keeping this separate lets geometry fixes run without replaying delivery waits.
    @MainActor func testLargeTextAndAttributionAgainstLocalStub() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base, "--conversation-fixture-speech"]
        let input = app.descendants(matching: .any).matching(identifier: "conversation-input").firstMatch
        let line = app.buttons["conversation-line"]
        let close = app.backButton
        let keyboardVisible = NSPredicate { _, _ in
            MainActor.assumeIsolated { app.keyboards.firstMatch.frame.minY < app.frame.height - 200 }
        }
        // Same host and fixture, maximum Dynamic Type, no simulator preference changes.
        app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        capture(app, "largest-text-resting")
        // One tap: a second tap on the focused field opens the system edit menu, which
        // covers the conversation line.
        input.tap(); input.typeText("Large text draft")
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        let largeKeyboard = app.keyboards.firstMatch
        XCTAssertTrue(largeKeyboard.waitForExistence(timeout: 5))
        await fulfillment(of: [expectation(for: keyboardVisible, evaluatedWith: nil)], timeout: 5)
        for name in ["Choose model", "Add attachment or command", "Record voice input", "Send message"] {
            let button = app.buttons[name]
            XCTAssertTrue(button.isHittable, "Large text hid \(name)")
            XCTAssertGreaterThanOrEqual(button.frame.minX, 0)
            XCTAssertLessThanOrEqual(button.frame.maxX, app.frame.width)
            XCTAssertLessThanOrEqual(button.frame.maxY, largeKeyboard.frame.minY)
        }
        capture(app, "largest-text-composer")
        line.tap()
        XCTAssertTrue(close.waitForExistence(timeout: 5))
        capture(app, "largest-text-expanded")
        close.tap()
        app.terminate()
        app.launchArguments.removeLast(2)
        app.launch()
        XCTAssertTrue(line.waitForExistence(timeout: 8))
        try await proof(base, "recovery")
        let recoveryLine = app.buttons.matching(NSPredicate(format: "identifier == 'conversation-line' AND label CONTAINS 'Idle'")).firstMatch
        XCTAssertTrue(recoveryLine.waitForExistence(timeout: 5))
        capture(app, "recovery-system-rest-line")
        line.tap()
        let systemMessage = app.descendants(matching: .any)["conversation-panels-message"].firstMatch
        XCTAssertTrue(systemMessage.waitForExistence(timeout: 5))
        XCTAssertTrue(app.readableText("Inspect the interrupted work and continue the current authorized step.").exists)
        XCTAssertFalse(app.readableText("User: Inspect the interrupted work and continue the current authorized step.").exists)
        capture(app, "recovery-system-transcript")
        XCTAssertTrue(systemMessage.isHittable)
        close.tap()
        // Both cases share the persisted draft in this loopback host.
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: "Large text draft".count))
        XCTAssertEqual(input.value as? String, "")
        app.terminate()
        try await proof(base, "queue")
        app.launch()
        XCTAssertTrue(line.waitForExistence(timeout: 8))
        line.tap()
        let photo = app.buttons["Garden.png"]
        XCTAssertTrue(photo.waitForExistence(timeout: 8))
        photo.tap()
        let steer = app.buttons["Steer"]
        XCTAssertTrue(steer.waitForExistence(timeout: 8))
        XCTAssertTrue(app.readableText("Skip the appendix").waitForExistence(timeout: 8))
        capture(app, "queue")
        continueAfterFailure = true
        XCTAssertFalse(steer.isEnabled)
        XCTAssertTrue(photo.exists)
        XCTAssertTrue(app.readableText("discarded without being delivered").exists)
        let code = app.readableText("Run this check:")
        XCTAssertTrue(app.buttons.matching(identifier: "Copy").allElementsBoundByIndex.contains {
            $0.isHittable && $0.frame.midY > code.frame.midY
        })
        input.tap()
        input.typeText("Garden")
        app.buttons["Add attachment or command"].tap()
        app.buttons["Command"].tap()
        input.typeText("plan ")
        capture(app, "command")
        XCTAssertEqual(input.value as? String, "/plan Garden")
        app.terminate()
    }

    /// A recording started on the page keeps going into the page's own conversation, and
    /// leaving the screen finishes it into the draft instead of dropping it. The fixture
    /// hears one sentence as soon as recording starts.
    @MainActor func testVoiceRecordingFollowsIntoTheConversationAndSurvivesLeaving() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base, "--conversation-fixture-speech"]
        let input = app.descendants(matching: .any).matching(identifier: "conversation-input").firstMatch
        let line = app.buttons["conversation-line"]
        let record = app.buttons["Record voice input"].firstMatch
        let stop = app.buttons["Stop recording"]
        let heard = "Keep the newest message in view."
        app.launch()
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        XCTAssertEqual(input.value as? String ?? "", "")

        record.tap()
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        line.tap()
        XCTAssertTrue(app.backButton.waitForExistence(timeout: 5))
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "The recording stopped when the conversation opened")
        capture(app, "voice-recording-continues-in-conversation")
        app.backButton.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        XCTAssertTrue(stop.waitForExistence(timeout: 5), "The recording stopped on Back")
        line.tap()
        XCTAssertTrue(app.backButton.waitForExistence(timeout: 5))
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        stop.tap()
        let landed = NSPredicate { _, _ in MainActor.assumeIsolated { (input.value as? String)?.contains(heard) == true } }
        await fulfillment(of: [expectation(for: landed, evaluatedWith: nil)], timeout: 5)
        capture(app, "voice-words-in-conversation-composer")
        app.backButton.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 5))
        await fulfillment(of: [expectation(for: landed, evaluatedWith: nil)], timeout: 5)

        // Leaving the screen mid-recording keeps the words heard so far.
        record.tap()
        XCTAssertTrue(stop.waitForExistence(timeout: 5))
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        XCTAssertFalse(stop.exists)
        let twice = NSPredicate { _, _ in
            MainActor.assumeIsolated { (input.value as? String)?.components(separatedBy: heard).count == 3 }
        }
        await fulfillment(of: [expectation(for: twice, evaluatedWith: nil)], timeout: 5)
        capture(app, "voice-words-kept-after-leaving")

        // Leave the shared persisted draft empty for the next walk.
        let draft = input.value as? String ?? ""
        // The draft wraps: the bottom-right corner puts the cursor after its last word.
        input.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.9)).tap()
        input.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: draft.count))
        XCTAssertEqual(input.value as? String, "")
        app.terminate()
    }

    /// One-off walk: a key request is a card in Chat. The owner saves a pasted key, saves
    /// named fields with a key file from Files, and declines a third request. The stub keeps
    /// only each save's outline. Before the run, place AuthKey_TEST.p8 (a fake key) in the
    /// Simulator's On My iPhone folder.
    /// Trial only: a drag down through the chat, past the keyboard's top edge, closes the keyboard.
    @MainActor func testKeyboardDrag() async throws {
        continueAfterFailure = true
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 8)); line.tap()
        XCTAssertTrue(app.buttons["conversation-actions"].waitForExistence(timeout: 8))
        let input = app.textViews["conversation-input"].firstMatch, keyboard = app.keyboards.firstMatch
        let thread = app.collectionViews["conversation-thread"], bar = app.navigationBars.firstMatch
        for (name, velocity, hold) in [("slow", XCUIGestureVelocity.slow, 0.0), ("slow, then a stop", .slow, 0.5), ("normal", .default, 0.0)] {
            input.tap()
            XCTAssertTrue(keyboard.waitForExistence(timeout: 5))
            sleep(1)
            // The list reaches up under the bar, so the finger starts in the middle of the part that shows.
            let y = (bar.frame.maxY + thread.frame.maxY) / 2, top = keyboard.frame.minY, end = app.frame.height * 0.98
            let screen = app.coordinate(withNormalizedOffset: .zero)
            capture(app, "drag-\(name)-before")
            screen.withOffset(CGVector(dx: 200, dy: y))
                .press(forDuration: 0.05, thenDragTo: screen.withOffset(CGVector(dx: 200, dy: end)), withVelocity: velocity, thenHoldForDuration: hold)
            let closed = keyboard.waitForNonExistence(timeout: 3)
            print("KEYBOARD DRAG \(name): from \(Int(y)) to \(Int(end)), keyboard top \(Int(top)), closed=\(closed)")
            capture(app, "drag-\(name)-after")
            XCTAssertTrue(closed, "\(name): the drag did not close the keyboard")
        }
    }

    @MainActor func testCredentialRequestCardsSaveAndDecline() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        try await proof(base, "credentials")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        // A settled request is one conversation item, read by its spoken words.
        func item(_ spoken: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", spoken)).firstMatch }
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 8)); line.tap()
        XCTAssertTrue(app.readableText("I asked for the three keys above.").waitForExistence(timeout: 8))
        capture(app, "credential-cards-pending")

        let cards = app.descendants(matching: .any).matching(identifier: "credential-card")
        XCTAssertTrue(cards.firstMatch.waitForExistence(timeout: 5), "A pending key request draws no card in Chat")
        let secret = app.secureTextFields["credential-secret"].firstMatch
        XCTAssertTrue(secret.waitForExistence(timeout: 5))
        let save = app.buttons["credential-save"].firstMatch
        // TEMP: known fault, cured on the chat batch
        secret.tap(); secret.typeText("  ghp_exampleExampleExample1234  ")
        XCTAssertTrue(app.readableText("29 characters · Removes spaces at the ends").waitForExistence(timeout: 5))
        capture(app, "credential-key-entered")
        XCTAssertTrue(save.isEnabled)
        save.tap()
        XCTAssertTrue(item("API key saved, GitHub").waitForExistence(timeout: 8))

        // The fields request asks for each named value and a file for the private key.
        let keyID = app.secureTextFields["credential-field-key_id"]
        XCTAssertTrue(keyID.waitForExistence(timeout: 5))
        keyID.tap(); keyID.typeText("ABC123")
        let issuer = app.secureTextFields["credential-field-issuer_id"]
        issuer.tap(); issuer.typeText("issuer-1")
        let choose = app.buttons["credential-file-private_key"]
        if !choose.isHittable { app.swipeUp() }
        choose.tap()
        let onPhone = app.descendants(matching: .any)["On My iPhone"].firstMatch
        if !onPhone.waitForExistence(timeout: 8) {
            let browse = app.buttons["Browse"].firstMatch
            XCTAssertTrue(browse.waitForExistence(timeout: 5)); browse.tap()
        }
        if onPhone.waitForExistence(timeout: 5) { onPhone.tap() }
        let file = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'AuthKey_TEST'")).firstMatch
        XCTAssertTrue(file.waitForExistence(timeout: 8), "The Files picker shows no AuthKey_TEST.p8")
        capture(app, "credential-files-picker")
        file.tap()
        XCTAssertTrue(app.readableText("AuthKey_TEST.p8").waitForExistence(timeout: 8), "The chosen file was dropped")
        capture(app, "credential-fields-request")
        let saveFields = app.buttons["credential-save"].firstMatch
        XCTAssertTrue(saveFields.isEnabled, "Every field and the file are entered")
        saveFields.tap()
        XCTAssertTrue(item("API key saved, App Store Connect").waitForExistence(timeout: 8))

        let decline = app.buttons["credential-decline"].firstMatch
        XCTAssertTrue(decline.waitForExistence(timeout: 5))
        if !decline.isHittable { app.swipeUp() }
        decline.tap()
        XCTAssertTrue(item("API key declined, PostHog").waitForExistence(timeout: 8))
        XCTAssertFalse(app.secureTextFields["credential-secret"].exists)
        capture(app, "credential-cards-settled")

        let (data, _) = try await URLSession.shared.data(from: URL(string: base + "/proof/credential-writes")!)
        let writes = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [[String: Any]])
        XCTAssertEqual(writes.count, 3)
        XCTAssertEqual(writes.first?["name"] as? String, "GITHUB_CHARTS_TOKEN")
        XCTAssertEqual(writes.first?["value"] as? Int, 33, "The phone sends the key as typed; the server trims it")
        XCTAssertEqual(writes[1]["value"] as? [String], ["issuer_id", "key_id", "private_key"])
        XCTAssertEqual(writes.last?["rejected"] as? Bool, true)
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
    }

    @MainActor private func proof(_ base: String, _ operation: String) async throws {
        let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + operation)!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
    }
}
