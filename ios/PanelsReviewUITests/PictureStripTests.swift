import XCTest

/// Run each test with `ios/scripts/test-conversation-simulator.py --review`.
final class PictureStripTests: XCTestCase {
    private var base = ""

    /// Risk: a chat loads each picture that it holds, a press opens another picture, or the large view loads them all.
    @MainActor func testAStripLoadsWhatShowsAndOpensLarge() async throws {
        let app = try await open("pictures")
        let strip = app.scrollViews["8 pictures"].firstMatch
        XCTAssertTrue(strip.waitForExistence(timeout: 10))
        let first = strip.descendants(matching: .any)["Open Shot 200.png"].firstMatch
        await fulfillment(of: [expectation(for: NSPredicate(format: "value == 'Loaded'"), evaluatedWith: first)], timeout: 10)
        try await Task.sleep(for: .seconds(1))
        let newest = Set(try await reads("small").filter { $0 >= 200 })
        XCTAssertTrue(newest.isSuperset(of: [200, 201]) && newest.count <= 4, "\(newest.sorted())")
        let originals = try await reads("original")
        XCTAssertEqual(originals, [])
        capture("chat-strip")

        strip.descendants(matching: .any)["Open Shot 201.png"].firstMatch.tap()
        let place = app.staticTexts["picture-viewer-place"]
        XCTAssertTrue(place.waitForExistence(timeout: 8))
        XCTAssertEqual(place.label, "2 of 8")
        XCTAssertTrue(app.descendants(matching: .any)["picture-large"].firstMatch.waitForExistence(timeout: 8))
        try await Task.sleep(for: .seconds(1))
        let opened = Set(try await reads("original"))
        XCTAssertEqual(opened, [201, 202])
        capture("large-view")
        app.swipeLeft()
        await fulfillment(of: [expectation(for: NSPredicate(format: "label == '3 of 8'"), evaluatedWith: place)], timeout: 5)
        try await Task.sleep(for: .seconds(1))
        let moved = Set(try await reads("original"))
        XCTAssertEqual(moved, [201, 202, 203])
        app.buttons["conversation-media-close"].tap()
        XCTAssertTrue(place.waitForNonExistence(timeout: 5))
    }

    /// Risk: a picture without a recorded size gets its height above the reader and pushes the words away.
    @MainActor func testAPictureThatGetsItsSizeMovesNoWords() async throws {
        let app = try await open("unsized-pictures")
        let thread = app.collectionViews["conversation-thread"]
        let strip = app.scrollViews["2 pictures"].firstMatch
        for _ in 0..<12 where !(strip.exists && strip.frame.maxY > thread.frame.minY + 40) { thread.swipeDown(velocity: .slow) }
        XCTAssertTrue(strip.exists)
        let words = app.readableTexts.matching(NSPredicate(format: "label CONTAINS 'Line 0 after' OR value CONTAINS 'Line 0 after'")).firstMatch
        XCTAssertTrue(words.waitForExistence(timeout: 5))
        // The strip leaves the screen in part, so the reader looks at the words below it.
        let start = thread.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        let up = strip.frame.maxY - app.frame.minY - 200
        start.press(forDuration: 0.1, thenDragTo: start.withOffset(CGVector(dx: 0, dy: -up)), withVelocity: .slow, thenHoldForDuration: 0.4)
        try await Task.sleep(for: .seconds(1))
        let place = words.frame.minY, height = strip.frame.height
        capture("unsized-before")
        try await proof("release-pictures")
        let picture = strip.descendants(matching: .any)["Open Shot 300.png"].firstMatch
        await fulfillment(of: [expectation(for: NSPredicate(format: "value == 'Loaded'"), evaluatedWith: picture)], timeout: 10)
        try await Task.sleep(for: .seconds(1))
        capture("unsized-after")
        XCTAssertGreaterThan(strip.frame.height, height + 40, "The strip must grow, or this proves nothing")
        XCTAssertEqual(words.frame.minY, place, accuracy: 2)
    }

    @MainActor private func open(_ scene: String) async throws -> XCUIApplication {
        continueAfterFailure = false
        base = try XCTUnwrap(ProcessInfo.processInfo.environment["PANELS_CONVERSATION_STUB_URL"])
        try await proof(scene)
        let app = XCUIApplication()
        app.launchArguments = ["--conversation-smoke", "--conversation-stub", base]
        app.launch()
        let line = app.buttons["conversation-line"]
        XCTAssertTrue(line.waitForExistence(timeout: 10))
        line.tap()
        XCTAssertTrue(app.collectionViews["conversation-thread"].waitForExistence(timeout: 10))
        return app
    }
    @MainActor private func capture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name; shot.lifetime = .keepAlways; add(shot)
    }
    @discardableResult @MainActor private func proof(_ name: String) async throws -> Data {
        try await URLSession.shared.data(from: URL(string: "\(base)/proof/\(name)")!).0
    }
    @MainActor private func reads(_ kind: String) async throws -> [Int] {
        try JSONDecoder().decode([String].self, from: await proof("picture-reads")).filter { $0.hasPrefix(kind + " ") }.compactMap { Int($0.split(separator: " ")[1]) }
    }
}
