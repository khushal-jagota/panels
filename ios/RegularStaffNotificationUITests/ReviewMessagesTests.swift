import XCTest

final class ReviewMessagesTests: XCTestCase {
    @MainActor func testSplitCardsSkipAndReturn() async throws {
        // Its writes change the fixture, so it runs alone on a fresh stub. The runner sets the
        // split gate when this method is selected alone; a shared run fails here, never skips.
        guard ProcessInfo.processInfo.environment["REGULAR_STAFF_REVIEW_SPLIT"] == "1" else {
            return XCTFail("Run alone: REGULAR_STAFF_OFFLINE_TEST=ReviewMessagesTests/testSplitCardsSkipAndReturn")
        }
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["REGULAR_STAFF_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        _ = try await URLSession.shared.data(from: URL(string: base + "/proof/review-owner/ticket-split")!)
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        let summary = app.readableText("review.summary.headline")
        let back = app.buttons["review.return"]
        let approve = app.buttons["review.approve"]
        XCTAssertTrue(summary.waitForExistence(timeout: 12))
        XCTAssertEqual(back.label, "Review new")
        XCTAssertFalse(approve.exists)
        capture(app, "review-open-summary")
        back.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 12))
        app.openDestination("sidebar-review")
        XCTAssertTrue(summary.waitForExistence(timeout: 10))
        XCTAssertFalse(approve.exists)
        back.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 10))
        app.openDestination("sidebar-chief")
        XCTAssertTrue(app.descendants(matching: .any)["chief-screen"].waitForExistence(timeout: 8))
        app.openDestination("sidebar-review")
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 10))
        let message = app.readableText("First unread message")

        XCTAssertTrue(message.waitForExistence(timeout: 8), "The message and proposal share one page")
        let note = app.textFields["review.revision"].firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 8))
        note.tap(); note.typeText("Keep this decision note")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        tapReviewGutter(app)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "An inert Review tap must end editing")
        let skip = app.buttons["review.skip"]
        let otherPass = app.buttons["review.otherPass"]
        let replies = app.textViews.matching(identifier: "conversation-input")
        let reply = replies.element(boundBy: 1)
        XCTAssertTrue(reply.waitForExistence(timeout: 5))
        reply.tap(); reply.typeText("Keep this Review reply")
        tapReviewGutter(app)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
        capture(app, "review-message-card")
        let artifact = app.links.matching(NSPredicate(format: "label CONTAINS %@", "proof.html")).firstMatch
        XCTAssertTrue(artifact.waitForExistence(timeout: 5))
        artifact.tap()
        XCTAssertTrue(app.buttons["File actions"].waitForExistence(timeout: 8))
        let viewerReply = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(viewerReply.waitForExistence(timeout: 5))
        XCTAssertEqual(viewerReply.value as? String, "Keep this Review reply", "The viewer's reply is the card's draft")
        XCTAssertTrue(app.buttons["review.markRead"].exists)
        app.backButton.tap()
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        XCTAssertEqual(reply.value as? String, "Keep this Review reply")
        skip.tap()
        let historical = app.readableText("Historical message")
        XCTAssertTrue(historical.waitForExistence(timeout: 8))
        XCTAssertFalse(approve.exists)
        XCTAssertFalse(message.exists)
        XCTAssertTrue(otherPass.waitForExistence(timeout: 5))
        XCTAssertEqual(otherPass.label, "Review skipped (1)")
        capture(app, "review-top-bar-skipped-pass")
        app.openDestination("sidebar-review")
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        back.tap()
        XCTAssertTrue(historical.waitForExistence(timeout: 8))
        XCTAssertFalse(approve.exists)
        skip.tap()
        XCTAssertTrue(summary.waitForExistence(timeout: 8))
        XCTAssertEqual(summary.readableContent, "2 skipped.")
        XCTAssertEqual(app.readableText("review.summary.detail").readableContent, "Nothing new.")
        XCTAssertEqual(back.label, "Review skipped")
        XCTAssertFalse(app.buttons["review.returnSkipped"].exists)
        capture(app, "review-summary-skipped-only")
        app.openDestination("sidebar-review")
        XCTAssertTrue(back.waitForExistence(timeout: 10))
        XCTAssertEqual(back.label, "Review skipped")
        back.tap()
        XCTAssertTrue(approve.waitForExistence(timeout: 10))
        XCTAssertEqual(note.value as? String, "Keep this decision note")
        XCTAssertFalse(otherPass.exists, "Nothing new: the skipped pass offers no other pass")
        capture(app, "review-skipped-pass")
        XCTAssertEqual(reply.value as? String, "Keep this Review reply")
        approve.tap()
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        XCTAssertTrue(approve.waitForNonExistence(timeout: 8))
        app.buttons["review.actions"].tap()
        app.buttons["Mark all read"].tap()
        XCTAssertTrue(historical.waitForExistence(timeout: 10))
        XCTAssertTrue(message.waitForNonExistence(timeout: 8))
        let (data, _) = try await URLSession.shared.data(from: URL(string: base + "/proof/writes")!)
        let writes = try JSONSerialization.jsonObject(with: data) as! [Any]
        XCTAssertEqual(writes.first as? String, "approve")
        XCTAssertEqual(writes.flatMap { ($0 as? [String: Any])?["finished_sequences"] as? [Int] ?? [] }.sorted(), [2, 3])
    }

    @MainActor func testUnreadReplyRefusalQueueAndHistoricalNavigation() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["REGULAR_STAFF_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        app.openDestination("sidebar-chief", timeout: 8)
        XCTAssertTrue(app.descendants(matching: .any)["chief-screen"].waitForExistence(timeout: 8))
        let back = app.backButton
        let parentInput = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(parentInput.waitForExistence(timeout: 8))
        parentInput.tap(); app.tapKeys("retain")
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        capture(app, "chief-parent-focused-before-chat")
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 5)); line.tap()
        XCTAssertTrue(app.buttons["conversation-actions"].waitForExistence(timeout: 8))
        XCTAssertTrue(app.keyboards.firstMatch.exists, "The keyboard must stay up across the push")
        let focusedInput = app.textViews.matching(NSPredicate(format: "identifier == 'conversation-input' AND hasKeyboardFocus == true")).firstMatch
        XCTAssertTrue(focusedInput.waitForExistence(timeout: 5), "The page's composer must hold the keyboard")
        app.collectionViews["conversation-thread"].coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.5)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "An inert chat tap must end editing")
        back.tap()
        XCTAssertTrue(line.waitForExistence(timeout: 8))
        capture(app, "chief-parent-return-before-focus-check")
        XCTAssertFalse(app.buttons["conversation-actions"].exists)
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5), "Back must not restore the retained parent's keyboard")
        XCTAssertTrue(line.isHittable)
        XCTAssertEqual(parentInput.value as? String, "Retain")
        capture(app, "chief-parent-return-without-keyboard")
        app.openDestination("sidebar-review", timeout: 8)
        app.openReviewCards()
        XCTAssertTrue(app.readableText("First unread message").waitForExistence(timeout: 12))
        let input = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 8))
        input.tap()
        input.typeText("Reply kept after refusal")
        app.buttons["Send message"].firstMatch.tap()
        let retry = app.buttons["Try again"]
        XCTAssertTrue(retry.waitForExistence(timeout: 8))
        // The refusal returns below the message that stayed on screen.
        let replies = app.textViews.matching(identifier: "conversation-input")
        let returned = replies.element(boundBy: 1)
        XCTAssertTrue(returned.waitForExistence(timeout: 5))
        XCTAssertEqual(input.value as? String, "")
        XCTAssertEqual(returned.value as? String, "Reply kept after refusal")
        XCTAssertTrue(returned.isEnabled)
        returned.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap()
        returned.typeText(" corrected")
        app.buttons["Send message"].firstMatch.tap()
        XCTAssertTrue(app.readableText("First unread message").waitForNonExistence(timeout: 8))
        let mark = app.buttons["review.markRead"].firstMatch
        XCTAssertTrue(mark.waitForExistence(timeout: 8))
        mark.tap()
        XCTAssertTrue(app.buttons["review.approve"].waitForExistence(timeout: 12))
        let skip = app.buttons["review.skip"]
        XCTAssertTrue(skip.waitForExistence(timeout: 8))
        skip.tap()
        XCTAssertTrue(app.readableText("Historical message").waitForExistence(timeout: 10))
        let openConversation = app.buttons["review.openConversation"]
        XCTAssertTrue(openConversation.waitForExistence(timeout: 8))
        openConversation.tap()
        XCTAssertTrue(app.readableText("Historical transcript").waitForExistence(timeout: 8))
        XCTAssertTrue(app.readableText("Historical conversation, read only").waitForExistence(timeout: 8))
        back.tap()
        XCTAssertTrue(app.readableText("Historical message").waitForExistence(timeout: 8))
        let (data, _) = try await URLSession.shared.data(from: URL(string: base + "/proof/writes")!)
        let writes = try JSONSerialization.jsonObject(with: data) as! [[String: Any]]
        let sends = writes.filter { $0["sender_message_id"] != nil }
        XCTAssertEqual(sends.count, 2)
        XCTAssertEqual(sends.compactMap { $0["owner_finished_sequences"] as? [Int] }, [[2], [2]])
        XCTAssertEqual((sends.last?["content"] as? [[String: Any]])?.first?["text"] as? String, "Reply kept after refusal corrected")
    }

    @MainActor private func tapReviewGutter(_ app: XCUIApplication) {
        let scroll = app.scrollViews["review-content"]
        XCTAssertTrue(scroll.exists)
        scroll.coordinate(withNormalizedOffset: CGVector(dx: 0.01, dy: 0.25)).tap()
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
