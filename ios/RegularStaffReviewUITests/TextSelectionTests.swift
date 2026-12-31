import XCTest

final class TextSelectionTests: XCTestCase {
    /// Run with REGULAR_STAFF_ARTIFACT_DOCK_SMOKE=1 and the existing RegularStaffReview host.
    /// Copies stay inside this app: only the system Copy and Paste menus touch the clipboard.
    @MainActor func testCopyTextWithoutLosingNavigation() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["REGULAR_STAFF_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/copy-walk")!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200)
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        app.openReviewCards()

        let reviewTitle = readable("Approve offline", in: app)
        XCTAssertTrue(reviewTitle.waitForExistence(timeout: 8))
        let reviewNote = app.descendants(matching: .any).matching(identifier: "review.revision").firstMatch
        XCTAssertTrue(reviewNote.waitForExistence(timeout: 5))
        reviewTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.10, dy: 0.5)).press(forDuration: 1.1)
        let wordCopy = systemAction("Copy", in: app)
        XCTAssertTrue(wordCopy.waitForExistence(timeout: 3), "A native word selection must offer Copy")
        capture(app, "review-title-word-selection")
        wordCopy.tap()
        paste(into: reviewNote, expected: "Approve", in: app)
        clear(reviewNote, expected: "Approve", in: app)
        dismissKeyboard(in: app)

        let start = reviewTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.75, dy: 0.5))
        let end = reviewTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.5))
        start.press(forDuration: 1.1, thenDragTo: end)
        XCTAssertTrue(app.buttons["review.openTicket"].exists, "Text selection must not skip the Review card")
        XCTAssertTrue(reviewTitle.isHittable)
        // The drag starts past the text's leading edge, because a drag ending inside the first
        // glyph makes Copy omit the initial letter.
        reviewTitle.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: -0.2))
            .press(forDuration: 0.1, thenDragTo: reviewTitle.coordinate(withNormalizedOffset: CGVector(dx: -0.05, dy: -0.2)))
        let rangeCopy = systemAction("Copy", in: app)
        XCTAssertTrue(rangeCopy.waitForExistence(timeout: 3), "The selection drag must leave a real native Copy action")
        capture(app, "review-title-selection-without-card-swipe")
        rangeCopy.tap()
        paste(into: reviewNote, expected: "Approve offline", in: app)
        capture(app, "review-title-expanded-range-pasted")
        clear(reviewNote, expected: "Approve offline", in: app)
        dismissKeyboard(in: app)
        app.buttons["review.openTicket"].tap()

        let title = app.descendants(matching: .any).matching(identifier: "ticket-title").firstMatch
        XCTAssertTrue(title.waitForExistence(timeout: 8))
        let note = app.descendants(matching: .any).matching(identifier: "review.revision").firstMatch
        XCTAssertTrue(note.waitForExistence(timeout: 8))
        copy(title, in: app, capture: "ticket-title-system-menu")
        paste(into: note, expected: "Approve offline", in: app)
        capture(app, "ticket-title-copied-and-pasted")
        clear(note, expected: "Approve offline", in: app)
        dismissKeyboard(in: app)

        let recapContainer = app.descendants(matching: .any).matching(identifier: "ticket-recap").firstMatch
        XCTAssertTrue(recapContainer.waitForExistence(timeout: 5))
        // The recap's containing stack and its native text can share the identifier.
        // The readable text is the precise interaction target, not the disclosure.
        let recap = readable("Offline recovery proof", in: app)
        XCTAssertTrue(recap.waitForExistence(timeout: 5))
        copy(recap, in: app, capture: "ticket-recap-system-menu")
        paste(into: note, expected: "Offline recovery proof", in: app)
        capture(app, "ticket-recap-copied-and-pasted")
        clear(note, expected: "Offline recovery proof", in: app)
        dismissKeyboard(in: app)

        let setup = app.buttons["ticket-worker-setup"]
        XCTAssertTrue(setup.waitForExistence(timeout: 5))
        let setupText = setup.label
        XCTAssertTrue(setupText.hasPrefix("Claude"))
        copy(setup, in: app, capture: "ticket-worker-setup-copy")
        paste(into: note, expected: setupText, in: app)
        clear(note, expected: setupText, in: app)
        dismissKeyboard(in: app)
        setup.tap()
        let sheet = app.navigationBars["Task setup"]
        XCTAssertTrue(sheet.waitForExistence(timeout: 5))
        sheet.buttons["Cancel"].tap()
        XCTAssertTrue(sheet.waitForNonExistence(timeout: 5))

        // Risk: a rejected save takes the only copy of the draft out of the User's control.
        app.buttons["ticket-step-research"].tap()
        let edit = app.buttons["Edit Research"]
        XCTAssertTrue(edit.waitForExistence(timeout: 5))
        edit.tap()
        // The sheet's title is a text view too, with the same words as its value.
        let editor = app.textViews.matching(NSPredicate(format: "label == %@", "Research")).firstMatch
        XCTAssertTrue(editor.waitForExistence(timeout: 5))
        editor.tap()
        editor.typeText(" revised")
        let draft = editor.value as? String
        XCTAssertTrue(draft?.contains("revised") == true)
        app.buttons["sheet-confirm"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["sheet-error"].waitForExistence(timeout: 5))
        app.navigationBars["Research"].swipeDown()
        XCTAssertEqual(editor.value as? String, draft)
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Keep editing"].tap()
        XCTAssertEqual(editor.value as? String, draft)
        app.buttons["Cancel"].firstMatch.tap()
        app.buttons["Discard edit"].tap()
        XCTAssertTrue(editor.waitForNonExistence(timeout: 5))

        app.backButton.tap()
        XCTAssertTrue(app.buttons["review.openTicket"].waitForExistence(timeout: 5))

        let card = app.descendants(matching: .any).matching(identifier: "review-content").firstMatch
        XCTAssertTrue(card.waitForExistence(timeout: 5))
        let reviewRecap = readable("Offline recovery proof", in: app)
        XCTAssertTrue(reviewRecap.waitForExistence(timeout: 5))
        // The gesture belongs to the content stack, not the empty ScrollView below it.
        // Use the midpoint of its existing 18-point gap after the recap.
        let swipeY = reviewRecap.frame.maxY + 9 - card.frame.minY
        let swipeStart = card.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: card.frame.width * 0.92, dy: swipeY))
        let swipeEnd = card.coordinate(withNormalizedOffset: .zero)
            .withOffset(CGVector(dx: card.frame.width * 0.12, dy: swipeY))
        swipeStart.press(forDuration: 0.05, thenDragTo: swipeEnd)
        XCTAssertTrue(readable("Historical message", in: app).waitForExistence(timeout: 8), "Swipe skips the whole page")
        app.buttons["review.skip"].tap()
        XCTAssertTrue(app.buttons["review.return"].waitForExistence(timeout: 8))
        app.openReviewCards()
        let unread = readable("First unread message", in: app)
        XCTAssertTrue(unread.waitForExistence(timeout: 8))
        copy(unread, in: app, capture: "review-message-system-menu")
        let reply = app.textViews["conversation-input"].firstMatch
        paste(into: reply, expected: "First unread message", in: app)
        capture(app, "review-message-copied-and-pasted")
        clear(reply, expected: "First unread message", in: app)
        dismissKeyboard(in: app)

        XCTAssertTrue(readable("This file is not available", in: app).waitForExistence(timeout: 8))
        func closeAttachment(_ name: String) {
            let close = app.buttons["conversation-media-close"].firstMatch
            XCTAssertTrue(close.waitForExistence(timeout: 8))
            XCTAssertTrue(app.navigationBars[name].exists)
            capture(app, "review-open-" + name)
            close.tap()
            XCTAssertTrue(close.waitForNonExistence(timeout: 5))
        }
        let notes = app.buttons["Open notes.json"].firstMatch
        XCTAssertTrue(notes.waitForExistence(timeout: 8))
        notes.tap()
        closeAttachment("notes.json")

        app.descendants(matching: .any).matching(identifier: "picture").matching(NSPredicate(format: "label == %@", "Open photo.png")).firstMatch.tap()
        closeAttachment("photo.png")

        // Open this same Ticket from the message card before the conversation visit.
        // That visit earns read credit, so it follows the Review message copy proof.
        app.buttons["review.openTicket"].tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        let conversationRow = app.buttons["conversation-line"]
        XCTAssertTrue(conversationRow.waitForExistence(timeout: 5))
        conversationRow.tap()
        XCTAssertTrue(app.buttons["conversation-actions"].waitForExistence(timeout: 8))
        capture(app, "conversation-row-opened-with-one-tap")
        let message = app.textViews.matching(NSPredicate(format: "value BEGINSWITH %@ AND value CONTAINS %@", "Plain update 59", "two")).firstMatch
        XCTAssertTrue(message.waitForExistence(timeout: 8))
        // At the end of this transcript the bar can cover part of update 59 even
        // when XCTest reports it as hittable. Bring its selection handles clear.
        let bar = app.buttons["conversation-actions"]
        if message.frame.minY < bar.frame.maxY + 32 {
            let thread = app.collectionViews["conversation-thread"]
            let start = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.35))
            let end = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.65))
            start.press(forDuration: 0.05, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.2)
        }
        XCTAssertGreaterThan(message.frame.minY, bar.frame.maxY)
        let whole = "Plain update 59\n\n- one\n- two"
        message.press(forDuration: 1.1)
        let composer = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(composer.waitForExistence(timeout: 5))
        paste(into: composer, expected: whole, in: app)
        capture(app, "conversation-message-copied-and-pasted")
        clear(composer, expected: whole, in: app)
        dismissKeyboard(in: app)
        app.backButton.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 5))
        app.backButton.tap()

        app.openDestination("sidebar-settings")
        app.buttons["Notifications"].tap()
        let heading = readable("This device", in: app)
        XCTAssertTrue(heading.waitForExistence(timeout: 8))
        copy(heading, in: app, capture: "settings-list-text-system-menu")
        app.backButton.tap()
        app.openDestination("sidebar-chief")
        let chiefInput = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(chiefInput.waitForExistence(timeout: 8))
        paste(into: chiefInput, expected: "This device", in: app)
        capture(app, "settings-list-text-copied-and-pasted")
    }

    @MainActor private func readable(_ text: String, in app: XCUIApplication) -> XCUIElement {
        // Native selectable prose is a UITextView. Existing SwiftUI Text remains
        // a staticText where the OS already supplies its selection menu.
        app.descendants(matching: .any)
            .matching(NSPredicate(format: "value == %@ OR label == %@", text, text)).firstMatch
    }

    @MainActor private func systemAction(_ title: String, in app: XCUIApplication) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", title)).firstMatch
    }

    @MainActor private func copy(_ text: XCUIElement, in app: XCUIApplication, capture name: String) {
        XCTAssertTrue(text.isHittable)
        if text.elementType == .textView {
            // These fixture values each occupy one line. Start on the final word
            // and extend its range past the first glyph. The native menu can hide
            // Select All in overflow, so its first page does not prove a full range.
            text.coordinate(withNormalizedOffset: CGVector(dx: 0.98, dy: 0.5))
                .press(forDuration: 1.1, thenDragTo: text.coordinate(withNormalizedOffset: CGVector(dx: -0.05, dy: 0.5)))
        } else {
            // SwiftUI's static text uses the system's whole-text Copy menu.
            text.press(forDuration: 1.1)
        }
        let copy = systemAction("Copy", in: app)
        XCTAssertTrue(copy.waitForExistence(timeout: 3), "The real system Copy menu must be available")
        capture(app, name)
        copy.tap()
    }

    @MainActor private func paste(into field: XCUIElement, expected text: String, in app: XCUIApplication) {
        field.tap()
        // The keyboard lifts the docked chat over a Ticket's note, and then the page scrolls
        // the note clear. A press between the two lands on the chat's line and opens the chat.
        let line = app.buttons["conversation-line"].firstMatch
        if field.identifier == "review.revision", line.exists {
            expectation(for: NSPredicate { _, _ in
                MainActor.assumeIsolated {
                    // All three positions must come from the same frame of the keyboard animation.
                    guard let screen = try? app.snapshot() else { return false }
                    func elements(_ node: XCUIElementSnapshot) -> [XCUIElementSnapshot] {
                        [node] + node.children.flatMap(elements)
                    }
                    let views = elements(screen)
                    guard let keyboard = views.first(where: { $0.elementType == .keyboard }),
                          let chat = views.first(where: { $0.identifier == "conversation-line" }),
                          let note = views.first(where: { $0.identifier == "review.revision" }) else { return false }
                    return chat.frame.maxY < keyboard.frame.minY && note.frame.midY < chat.frame.minY
                }
            }, evaluatedWith: nil)
            waitForExpectations(timeout: 5)
        }
        field.press(forDuration: 1.1)
        let paste = systemAction("Paste", in: app)
        XCTAssertTrue(paste.waitForExistence(timeout: 3), "Paste must consume the app's own system Copy result")
        paste.tap()
        XCTAssertTrue(paste.waitForNonExistence(timeout: 3))
        XCTAssertEqual(field.value as? String, text)
    }

    @MainActor private func clear(_ field: XCUIElement, expected text: String, in app: XCUIApplication) {
        field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: text.count))
    }

    @MainActor private func dismissKeyboard(in app: XCUIApplication) {
        // The screen keyboard hides during typed deletes and then comes back, while the field
        // keeps its focus. Wait until the keyboard is up again.
        let keyboard = app.keyboards.firstMatch
        expectation(for: NSPredicate { _, _ in
            MainActor.assumeIsolated { keyboard.exists && keyboard.frame.maxY <= app.frame.maxY }
        }, evaluatedWith: nil)
        waitForExpectations(timeout: 5)
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.35))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.98)))
        XCTAssertTrue(keyboard.waitForNonExistence(timeout: 5), "A drag into the keyboard must dismiss it")
    }

    @MainActor private func capture(_ app: XCUIApplication, _ name: String) {
        let attachment = XCTAttachment(screenshot: app.screenshot())
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
    }
}
