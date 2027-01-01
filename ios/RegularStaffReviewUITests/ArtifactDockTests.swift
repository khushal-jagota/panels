import XCTest

final class ArtifactDockTests: XCTestCase {
    @MainActor func testDocksOnABadConnection() async throws {
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["REGULAR_STAFF_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        func proof(_ name: String) async throws {
            let (_, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + name)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, name)
        }
        try await proof("review-owner/ticket-split")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        func capture(_ name: String) {
            let attachment = XCTAttachment(screenshot: app.screenshot())
            attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
        }
        /// Reads only the lower third, because the page behind can still slide away and the name
        /// of its Ticket holds "Offline". One snapshot, so nothing leaves while it is read.
        func noCover(_ screen: String) throws {
            let root = try app.snapshot()
            func words(_ element: XCUIElementSnapshot) -> [String] {
                let own = element.frame.minY >= root.frame.height * 2 / 3 ? [element.label, element.value as? String ?? ""] : []
                return own + element.children.flatMap(words)
            }
            let dock = words(root).filter { !$0.isEmpty }
            XCTAssertFalse(dock.isEmpty, "\(screen) has a dock to read")
            for text in ["Offline", "offline", "Delivery uncertain", "Slow connection", "Reconnecting", "Not connected"] {
                XCTAssertFalse(dock.contains { $0.contains(text) }, "\(screen) shows \"\(text)\"")
            }
        }
        let viewer = app.buttons["File actions"]
        let approve = app.buttons["review.approve"]
        let skip = app.buttons["review.skip"]
        let message = app.readableText("First unread message")
        let dockLink = app.links["dock evidence"]
        let html = app.links.matching(NSPredicate(format: "label CONTAINS %@", "proof.html")).firstMatch
        let line = app.buttons["conversation-line"]
        let evidence = app.links["Conversation evidence"].firstMatch
        let markdown = app.readableText("Dock artifact proof")
        let page = app.webViews.staticTexts["Inline artifact proof"]
        let screenshot = app.webViews.staticTexts["Screenshot loaded"]
        let postLanded = app.webViews.staticTexts["Page post landed"]
        var ticketFile: XCUIElement {
            app.otherElements.matching(NSPredicate(format: "identifier == 'ticket-artifacts' AND label == 'dock-proof.md'")).firstMatch
        }
        func drawsFromCopy(_ content: XCUIElement, _ screen: String) {
            XCTAssertTrue(content.waitForExistence(timeout: 3), "\(screen) draws its saved copy")
        }
        func openTicketFiles() {
            app.buttons["review.openTicket"].tap()
            let artifactsRow = app.buttons["Files"].firstMatch
            XCTAssertTrue(artifactsRow.waitForExistence(timeout: 10)); artifactsRow.tap()
            XCTAssertTrue(ticketFile.waitForExistence(timeout: 8), "The Ticket page lists its files")
        }
        func openConversationArtifact(online: Bool) {
            app.buttons["review.openTicket"].tap()
            XCTAssertTrue(line.waitForExistence(timeout: 10)); line.tap()
            XCTAssertTrue(evidence.waitForExistence(timeout: 10)); evidence.tap()
            XCTAssertTrue(viewer.waitForExistence(timeout: 8))
            if online { XCTAssertTrue(markdown.waitForExistence(timeout: 8)) }
            else { drawsFromCopy(markdown, "The conversation's artifact") }
            XCTAssertTrue(app.textViews["conversation-input"].firstMatch.waitForExistence(timeout: 5), "The conversation's composer docks below")
        }
        func closeConversationArtifact() {
            app.backButton.tap(); XCTAssertTrue(evidence.waitForExistence(timeout: 8))
            app.backButton.tap(); app.backButton.tap()
            XCTAssertTrue(approve.waitForExistence(timeout: 10))
        }

        app.openReviewCards()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 10)); dockLink.tap()
        XCTAssertTrue(markdown.waitForExistence(timeout: 10))
        app.backButton.tap()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 8))
        openTicketFiles()
        app.backButton.tap()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 8))
        XCTAssertTrue(message.waitForExistence(timeout: 10))
        XCTAssertTrue(html.waitForExistence(timeout: 5)); html.tap()
        XCTAssertTrue(viewer.waitForExistence(timeout: 8))
        // A busy Mac can need 10 seconds to start the first web page.
        XCTAssertTrue(page.waitForExistence(timeout: 30)); XCTAssertTrue(screenshot.waitForExistence(timeout: 10))
        XCTAssertTrue(postLanded.waitForExistence(timeout: 30), "The page's POST lands online")
        let (posts, _) = try await URLSession.shared.data(from: URL(string: base + "/proof/page-posts")!)
        let origins = try XCTUnwrap(JSONSerialization.jsonObject(with: posts) as? [Any])
        XCTAssertEqual(origins.count, 1)
        XCTAssertFalse(origins.contains { ($0 as? String)?.hasPrefix("regular-staff-artifact") == true }, "The write carries the server's origin")
        app.backButton.tap()
        XCTAssertTrue(message.waitForExistence(timeout: 8))

        try await proof("offline")
        html.tap()
        XCTAssertTrue(viewer.waitForExistence(timeout: 8), "The message's viewer opens offline")
        XCTAssertTrue(page.waitForExistence(timeout: 30), "The HTML page falls back to its saved copy")
        // The offline copy can block scripts, including the image's onload handler.
        // Only the width is set. A loaded square image supplies the matching height.
        let image = app.webViews.images["Proof image"]
        let rendered = NSPredicate { _, _ in
            MainActor.assumeIsolated {
                guard image.exists else { return false }
                let frame = image.frame
                return frame.width > 0 && abs(frame.height - frame.width) < 1
            }
        }
        let loaded = XCTNSPredicateExpectation(predicate: rendered, object: nil)
        await fulfillment(of: [loaded], timeout: 3)
        XCTAssertFalse(postLanded.exists, "The copy forwards nothing, so the page's write does not land")
        XCTAssertTrue(app.textViews["conversation-input"].firstMatch.waitForExistence(timeout: 5))
        XCTAssertTrue(app.buttons["review.markRead"].exists)
        try noCover("Message artifact"); capture("offline-message-artifact-dock")
        try await proof("online")
        XCTAssertTrue(postLanded.waitForExistence(timeout: 30), "The server's page replaces the copy after the reconnect")
        try await proof("offline")
        app.backButton.tap()
        XCTAssertTrue(message.waitForExistence(timeout: 8)); skip.tap()
        XCTAssertTrue(app.readableText("Historical message").waitForExistence(timeout: 10)); skip.tap()
        app.openReviewCards()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 10)); dockLink.tap()
        XCTAssertTrue(viewer.waitForExistence(timeout: 8), "The proposal's viewer opens offline")
        drawsFromCopy(markdown, "The proposal's artifact")
        XCTAssertTrue(approve.waitForExistence(timeout: 5)); XCTAssertTrue(skip.exists)
        try noCover("Proposal artifact"); capture("offline-proposal-artifact-dock")
        app.backButton.tap()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 8))

        try await proof("online")
        openConversationArtifact(online: true); closeConversationArtifact()
        try await proof("offline")
        openConversationArtifact(online: false)
        try noCover("Conversation artifact"); capture("offline-conversation-artifact-composer-dock")
        closeConversationArtifact()

        app.terminate(); app.launch()
        app.openReviewCards()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 10)); dockLink.tap()
        drawsFromCopy(markdown, "The proposal's artifact after a relaunch")
        try noCover("Proposal artifact after a relaunch"); capture("relaunch-offline-proposal-artifact")
        app.backButton.tap()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 8))
        openTicketFiles()
        capture("relaunch-offline-ticket-files")
        ticketFile.tap()
        drawsFromCopy(markdown, "The Ticket page's artifact after a relaunch")
        try noCover("Ticket artifact after a relaunch")
        app.backButton.tap(); XCTAssertTrue(ticketFile.waitForExistence(timeout: 8))
        app.backButton.tap(); XCTAssertTrue(dockLink.waitForExistence(timeout: 8))

        try await proof("artifact-revision")
        try await proof("online")
        dockLink.tap()
        drawsFromCopy(markdown, "The proposal's artifact back online")
        XCTAssertTrue(app.readableText("Revised dock evidence").waitForExistence(timeout: 10), "The changed file replaces the copy")
        try noCover("Revised proposal artifact"); capture("online-revised-artifact")
        app.backButton.tap()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 8))

        app.terminate(); app.launch()
        app.openReviewCards()
        XCTAssertTrue(dockLink.waitForExistence(timeout: 10))
        openTicketFiles()
        app.otherElements.matching(NSPredicate(format: "identifier == 'ticket-artifacts' AND label == 'proof.html'")).firstMatch.tap()
        XCTAssertTrue(postLanded.waitForExistence(timeout: 30), "After a cold launch online the page loads from the server")
        let broken = app.webViews.links["Broken link"]
        XCTAssertTrue(broken.waitForExistence(timeout: 5)); broken.tap()
        XCTAssertFalse(postLanded.waitForNonExistence(timeout: 5), "A failed link does not switch the page to its copy")
        capture("cold-launch-online-html")
        app.backButton.tap()
        XCTAssertTrue(ticketFile.waitForExistence(timeout: 8))
    }
}
