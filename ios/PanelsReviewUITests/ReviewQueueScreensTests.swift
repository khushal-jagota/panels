import XCTest
import UIKit

final class ReviewQueueScreensTests: XCTestCase {
    @MainActor func testCardsNeverReadActOffline() async throws {
        guard ProcessInfo.processInfo.environment["REGULAR_STAFF_REVIEW_QUEUE"] == "1" else {
            throw XCTSkip("Run with the Review queue fixture")
        }
        continueAfterFailure = false
        let base = try XCTUnwrap(ProcessInfo.processInfo.environment["REGULAR_STAFF_OFFLINE_STUB_URL"])
        XCTAssertEqual(URL(string: base)?.host, "127.0.0.1")
        func proof(_ name: String) async throws -> Data {
            let (data, response) = try await URLSession.shared.data(from: URL(string: base + "/proof/" + name)!)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, name)
            return data
        }
        _ = try await proof("card-reads-offline")
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-stub", base]
        app.launch()
        defer { app.terminate() }
        func capture(_ name: String) {
            let attachment = XCTAttachment(screenshot: app.screenshot())
            attachment.name = name; attachment.lifetime = .keepAlways; add(attachment)
        }
        func noCover(_ screen: String) {
            for text in ["Offline", "offline", "Delivery uncertain", "Slow connection", "Reconnecting", "Not connected"] {
                XCTAssertFalse(app.readableTexts.containing(NSPredicate(format: "label CONTAINS %@ OR value CONTAINS %@", text, text)).firstMatch.exists,
                               "\(screen) shows \"\(text)\"")
            }
        }
        let headline = app.readableText("review.summary.headline")
        let skip = app.buttons["review.skip"]
        let markRead = app.buttons["review.markRead"].firstMatch
        let proposal = app.readableText("Rebuild the iPhone Review queue")
        let question = app.readableText("Which build should go to TestFlight first?")
        let permission = app.readableText("Run the tests on the Mac simulator?")

        XCTAssertTrue(headline.waitForExistence(timeout: 15))
        app.openReviewCards()
        XCTAssertTrue(markRead.waitForExistence(timeout: 10))
        let enabled = NSPredicate(format: "isEnabled == true")
        await fulfillment(of: [expectation(for: enabled, evaluatedWith: markRead)], timeout: 10)
        XCTAssertFalse(app.readableText("First unread message").exists, "The run was never read")
        _ = try await proof("offline")
        _ = try await proof("new-message")
        noCover("Never-read message card"); capture("never-read-message")
        app.buttons["review.actions"].tap()
        app.buttons["Mark all read"].tap()
        XCTAssertTrue(proposal.waitForExistence(timeout: 10)); skip.tap()
        XCTAssertTrue(skip.waitForExistence(timeout: 10)); skip.tap()
        XCTAssertTrue(question.waitForExistence(timeout: 10))
        app.buttons["review.ask.option.Build 15"].tap()
        noCover("Never-read question card"); capture("never-read-question")
        app.buttons["review.ask.send"].tap()
        XCTAssertTrue(permission.waitForExistence(timeout: 10))
        noCover("Never-read permission card"); capture("never-read-permission")
        app.buttons["review.ask.approve"].tap()
        XCTAssertTrue(headline.waitForExistence(timeout: 10))
        noCover("Summary")

        _ = try await proof("online")
        var answers: [[String: Any]] = []
        var reads: [Int] = []
        for _ in 0..<60 {
            answers = try JSONSerialization.jsonObject(with: try await proof("ask-answers")) as? [[String: Any]] ?? []
            let writes = try JSONSerialization.jsonObject(with: try await proof("writes")) as? [Any] ?? []
            reads = writes.flatMap { ($0 as? [String: Any])?["finished_sequences"] as? [Int] ?? [] }.sorted()
            if answers.count >= 2 && !reads.isEmpty { break }
            try await Task.sleep(for: .milliseconds(500))
        }
        XCTAssertEqual(reads, [2, 3], "Mark read reaches the window's newest message, not the later one")
        let bodies = answers.compactMap { $0["body"] as? [String: Any] }
        XCTAssertEqual(answers.count, 2)
        XCTAssertEqual(bodies.first { $0["request_id"] != nil }?["request_id"] as? String, "request-1")
        let approval = bodies.first { $0["ask_id"] != nil }
        XCTAssertEqual(approval?["ask_id"] as? String, "ask-1")
        XCTAssertEqual(approval?["option_id"] as? String, "allow")
        // A message the review window never saw must stay unread after Mark read.
        let returned = NSPredicate(format: "label == %@", "3 to review.")
        await fulfillment(of: [expectation(for: returned, evaluatedWith: headline)], timeout: 15)
        capture("never-read-after-reconnect")
    }
}
