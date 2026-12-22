import XCTest

/// Throwaway walk for the setup batch. It lives only in build-cache.
@MainActor final class BatchWalkTests: XCTestCase {
    nonisolated private static var control: String { ProcessInfo.processInfo.environment["PANELS_WALK_CONTROL"]! }

    /// Does a connect link given to the app reach it at all?
    func testLinkDelivery() async throws {
        let app = XCUIApplication(); app.launch()
        XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 20))
        app.open(link("fern-mac.tail0000.ts.net"))
        let asked = app.alerts["Connect to fern-mac.tail0000.ts.net?"].waitForExistence(timeout: 10)
        shot(app, "00-link-delivery"); XCTAssertTrue(asked, app.debugDescription)
    }

    /// Only the focus check, on the address sheet: 25 seconds instead of the whole walk.
    func testFocusAfterCancel() async throws {
        let app = XCUIApplication(); app.launch()
        app.buttons["first-connection.type-address"].tap()
        let address = app.textFields["HTTPS address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5)); address.tap(); address.typeText("https://fern")
        deliver(link("fern-mac.tail0000.ts.net"))
        try await cancelQuestion(app, host: "fern-mac.tail0000.ts.net", "focus-question")
        app.typeText("-mac"); try await Task.sleep(for: .seconds(1)); shot(app, "focus-after-cancel")
        XCTAssertEqual(address.value as? String, "https://fern-mac")
    }

    func testSetupBatchWalk() async throws {
        continueAfterFailure = false
        let app = XCUIApplication()
        let fern = try await home("fern"), birch = try await home("birch")

        // 1. First launch: the scanner, no banner.
        app.launch()
        XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 20))
        try await noBanner(app, seconds: 6, "first connection"); shot(app, "01-first-launch-scanner")

        // 2. The typing fallback, then a link over it, Cancel, and typing carries on.
        app.buttons["first-connection.type-address"].tap()
        let address = app.textFields["HTTPS address"]
        XCTAssertTrue(address.waitForExistence(timeout: 5)); address.tap(); address.typeText("https://fern")
        shot(app, "02-typing-fallback")
        deliver(link("fern-mac.tail0000.ts.net"))
        try await cancelQuestion(app, host: "fern-mac.tail0000.ts.net", "03-connect-question-over-typing")
        app.typeText("-mac")
        XCTAssertEqual(address.value as? String, "https://fern-mac", "typing did not carry on after Cancel")
        shot(app, "04-typing-after-cancel"); app.buttons["Cancel"].tap()

        // 3. A link, Connect, the Tailscale step, Edit the address, and the home opens.
        deliver(link("fern-mac.tail0000.ts.net"))
        let question = app.alerts["Connect to fern-mac.tail0000.ts.net?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10)); try await Task.sleep(for: .seconds(1)); shot(app, "05-connect-question")
        question.buttons["Connect"].tap()
        let edit = app.buttons["Edit the address"]
        XCTAssertTrue(edit.waitForExistence(timeout: 20)); try await noBanner(app, seconds: 6, "Tailscale step"); shot(app, "06-tailscale-step")
        edit.tap(); XCTAssertTrue(address.waitForExistence(timeout: 5))
        XCTAssertEqual(address.value as? String, "https://fern-mac.tail0000.ts.net"); shot(app, "07-edit-the-address")
        address.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap(); address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60)); address.typeText(fern.origin)
        shot(app, "08-edited-address"); app.buttons["Save"].tap()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30)); try await Task.sleep(for: .seconds(3)); shot(app, "09-home-open")

        // 4. In the open home: a draft, a link to another home, Cancel, and typing carries on.
        app.openDestination("sidebar-chief")
        let input = app.textViews["conversation-input"].firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 12)); input.tap(); input.typeText("Half a")
        deliver(link(birch.host))
        try await cancelQuestion(app, host: birch.host, "10-replace-question-over-draft")
        app.typeText(" thought")
        XCTAssertEqual(input.value as? String, "Half a thought", "typing did not carry on after Cancel"); shot(app, "11-draft-after-cancel")

        // 5. Devices.
        app.terminate(); app.launch()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 20)); app.openDestination("sidebar-settings")
        app.buttons["Devices"].tap()
        XCTAssertTrue(app.descendants(matching: .any)["devices.home"].waitForExistence(timeout: 10)); shot(app, "12-devices")
        app.buttons["devices.row.desktop/ash-mac"].tap()
        let remove = app.buttons["devices.remove"]; XCTAssertTrue(remove.waitForExistence(timeout: 5)); shot(app, "12a-device-page"); remove.tap()
        let confirm = app.buttons.matching(NSPredicate(format: "label == 'Remove from Regular Staff' AND identifier != 'devices.remove'")).firstMatch
        XCTAssertTrue(confirm.waitForExistence(timeout: 5)); try await Task.sleep(for: .seconds(1)); shot(app, "12b-remove-confirm"); confirm.tap()
        XCTAssertTrue(app.descendants(matching: .any)["devices.removed"].waitForExistence(timeout: 10)); shot(app, "12c-device-removed")
        XCTAssertFalse(app.buttons["devices.row.desktop/ash-mac"].exists)

        // 6. The home removes this iPhone: it erases, shows no banner and takes no link.
        _ = try await home("fern", "remove")
        XCTAssertTrue(app.staticTexts["This iPhone was removed from your Regular Staff"].waitForExistence(timeout: 20))
        let again = app.buttons["Start again"]
        XCTAssertTrue(app.staticTexts["It erased what it kept. It can no longer see or send anything."].waitForExistence(timeout: 30))
        try await noBanner(app, seconds: 8, "removed screen"); shot(app, "13-removed")
        deliver(link(fern.host)); try await Task.sleep(for: .seconds(3))
        XCTAssertEqual(app.alerts.count, 0, "the removed screen took a link"); XCTAssertTrue(again.isHittable)

        // 7. Start again and rejoin the same home, in the same run. It opens and stays.
        again.tap(); XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 10)); shot(app, "14-start-again")
        deliver(link(fern.host))
        let rejoin = app.alerts["Connect to \(fern.host)?"]
        XCTAssertTrue(rejoin.waitForExistence(timeout: 10)); rejoin.buttons["Connect"].tap()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30))
        for _ in 0..<30 {
            XCTAssertFalse(app.descendants(matching: .any)["device-removed"].exists, "a second erase"); try await Task.sleep(for: .seconds(1))
        }
        app.openDestination("sidebar-chief"); XCTAssertTrue(input.waitForExistence(timeout: 12))
        XCTAssertNotEqual(input.value as? String, "Half a thought", "the erased draft came back"); shot(app, "15-rejoined")
        app.terminate(); app.launch()
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 20)); try await Task.sleep(for: .seconds(8))
        XCTAssertFalse(app.descendants(matching: .any)["device-removed"].exists, "a second erase after relaunch"); shot(app, "16-rejoined-after-relaunch")
        let after = try await home("fern"); XCTAssertEqual(after.phones, 2, "one old id and one new id"); XCTAssertEqual(after.removed, 1)

        // 8. Tell me at one home, then a switch to another: no banner and no "is back".
        _ = try await home("fern", "down")
        let unreachable = app.otherElements["connection-banner.unreachable"]
        XCTAssertTrue(unreachable.waitForExistence(timeout: 45)); app.buttons["connection-banner.tell-me"].tap(); shot(app, "17-cannot-reach")
        deliver(link(birch.host))
        let move = app.alerts["Connect to \(birch.host)?"]
        XCTAssertTrue(move.waitForExistence(timeout: 10)); try await Task.sleep(for: .seconds(1)); shot(app, "18-switch-question"); move.buttons["Connect"].tap()
        try await Task.sleep(for: .milliseconds(800))
        try await noBanner(app, seconds: 15, "switched home"); shot(app, "19-other-home")
        let moved = try await home("birch"); XCTAssertEqual(moved.phones, 1)
    }

    /// The faults of the fresh review, in the running app: every change of home, with a home that
    /// removed the phone, one that is off, and an old home that is off.
    func testChangeOfHome() async throws {
        continueAfterFailure = false
        let app = XCUIApplication(), fern = try await home("fern"), birch = try await home("birch")
        let input = app.textViews["conversation-input"].firstMatch
        app.launchArguments = ["--walk-tunnel-off"]; app.launch()
        XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 20))
        try await connect(app, "fern-mac.tail0000.ts.net")
        XCTAssertTrue(app.staticTexts["Now Tailscale on this iPhone"].waitForExistence(timeout: 20)); shot(app, "20-waiting-tailscale-off")
        app.launchArguments = ["--walk-notifications"]; app.terminate(); app.launch()
        XCTAssertTrue(app.staticTexts["Your Regular Staff does not answer"].waitForExistence(timeout: 20)); shot(app, "21-waiting-no-answer")
        app.buttons["Scan a different code"].tap()
        try await connect(app, fern.host); XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30))

        try await tokens("fern", 1)
        app.openDestination("sidebar-chief"); XCTAssertTrue(input.waitForExistence(timeout: 12)); input.tap(); input.typeText("Kept for Fern")
        try await Task.sleep(for: .seconds(2))

        // To the other home and back. The home that the phone leaves stops its notifications.
        try await move(app, birch.host); try await tokens("birch", 1); try await tokens("fern", 0)
        try await move(app, fern.host); try await tokens("fern", 1); try await tokens("birch", 0)
        try await draft(app, input, "22-draft-after-return")

        // The other home removes this phone. A new scan connects it as a new phone and erases nothing.
        _ = try await home("birch", "remove")
        try await move(app, birch.host); try await Task.sleep(for: .seconds(5))
        XCTAssertFalse(app.descendants(matching: .any)["device-removed"].exists, "the phone erased itself"); shot(app, "23-home-that-removed-this-phone")
        let again = try await home("birch"); XCTAssertEqual(again.phones, 2); XCTAssertEqual(again.removed, 1)
        try await move(app, fern.host); try await draft(app, input, "24-draft-after-removed-home")

        // A home that is off does not replace the home in use, from a link or from Settings.
        _ = try await home("birch", "down")
        try await connect(app, birch.host)
        let failed = app.alerts["Could not connect to \(birch.host)"]
        XCTAssertTrue(failed.waitForExistence(timeout: 20)); try await Task.sleep(for: .seconds(1)); shot(app, "25-new-home-off"); failed.buttons["OK"].tap()
        try await draft(app, input, nil)
        app.openDestination("sidebar-settings"); app.swipeUp(); app.swipeUp(); app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Server'")).firstMatch.tap()
        let address = app.textFields["HTTPS address"]; XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap(); address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60)); address.typeText(birch.origin)
        app.buttons["Save"].tap()
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label CONTAINS 'This iPhone still uses'")).firstMatch.waitForExistence(timeout: 20)
            || app.textViews.matching(NSPredicate(format: "value CONTAINS 'This iPhone still uses'")).firstMatch.exists, app.debugDescription)
        shot(app, "26-settings-new-home-off"); app.buttons["Cancel"].tap()

        // The old home is off during the change. The person hears it, and the next start tries again.
        _ = try await home("birch", "up"); _ = try await home("fern", "down")
        try await connect(app, birch.host)
        let still = app.alerts["Notifications from \(fern.host) can still arrive"]
        XCTAssertTrue(still.waitForExistence(timeout: 30)); try await Task.sleep(for: .seconds(1)); shot(app, "27-old-home-off"); still.buttons["OK"].tap()
        _ = try await home("fern", "up"); try await tokens("fern", 1)
        app.terminate(); app.launch(); try await tokens("fern", 0)
    }

    /// The scan, waiting and removed screens at the largest text size.
    func testLargestText() async throws {
        continueAfterFailure = false
        let app = XCUIApplication(), birch = try await home("birch")
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL", "--walk-tunnel-off"]; app.launch()
        XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 20)); shot(app, "30-large-scan"); app.swipeUp(); shot(app, "31-large-scan-end")
        XCTAssertTrue(app.buttons["first-connection.type-address"].isHittable)
        try await connect(app, "fern-mac.tail0000.ts.net")
        XCTAssertTrue(app.staticTexts["Now Tailscale on this iPhone"].waitForExistence(timeout: 20)); shot(app, "32-large-waiting")
        app.swipeUp(); app.swipeUp(); app.swipeUp(); try await Task.sleep(for: .seconds(1)); shot(app, "33-large-waiting-end")
        XCTAssertTrue(app.buttons["Edit the address"].isHittable); app.buttons["Scan a different code"].tap()
        try await connect(app, birch.host); try await Task.sleep(for: .seconds(6)); _ = try await home("birch", "remove")
        XCTAssertTrue(app.staticTexts["It erased what it kept. It can no longer see or send anything."].waitForExistence(timeout: 30)); shot(app, "34-large-removed")
        app.swipeUp(); try await Task.sleep(for: .seconds(1)); shot(app, "35-large-removed-end")
        XCTAssertTrue(app.buttons["Start again"].isHittable); app.buttons["Start again"].tap()
        XCTAssertTrue(app.staticTexts["Scan the code on your Mac"].waitForExistence(timeout: 10))
    }

    /// The typed doors: Settings, Server and "Change server address", with a home that does not
    /// answer and a home that removed this phone.
    func testTypedDoors() async throws {
        continueAfterFailure = false
        let app = XCUIApplication(), fern = try await home("fern"), birch = try await home("birch")
        let input = app.textViews["conversation-input"].firstMatch
        try await firstHome(app, fern)
        app.openDestination("sidebar-chief"); XCTAssertTrue(input.waitForExistence(timeout: 12)); input.tap(); input.typeText("Kept for Fern"); try await Task.sleep(for: .seconds(2))
        try await settingsHome(app, birch.origin); try await phones("birch", 1); try await settingsHome(app, fern.origin)
        _ = try await home("birch", "remove")
        try await settingsHome(app, birch.origin); try await phones("birch", 2); try await Task.sleep(for: .seconds(4))
        XCTAssertFalse(app.descendants(matching: .any)["device-removed"].exists, "the phone erased itself"); shot(app, "40-settings-home-that-removed")
        try await settingsHome(app, fern.origin); try await draft(app, input, "41-draft-after-settings")

        // The home is too old for the app, so the update screen covers it.
        _ = try await home("fern", "old"); app.terminate(); app.launchArguments = ["--walk-needs-newer-home"]; app.launch()
        let change = app.buttons["Change server address"]; XCTAssertTrue(change.waitForExistence(timeout: 20)); shot(app, "42-update-screen")
        _ = try await home("birch", "down"); change.tap(); try await typeHome(app, birch.origin)
        let kept = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'This iPhone still uses' OR value CONTAINS 'This iPhone still uses'")).firstMatch
        XCTAssertTrue(kept.waitForExistence(timeout: 20)); shot(app, "43-update-screen-home-off")
        _ = try await home("birch", "up"); _ = try await home("birch", "remove"); app.buttons["Save"].tap()
        XCTAssertTrue(change.waitForNonExistence(timeout: 20)); try await phones("birch", 3); try await Task.sleep(for: .seconds(4))
        XCTAssertFalse(app.descendants(matching: .any)["device-removed"].exists, "the phone erased itself"); shot(app, "44-update-screen-home-that-removed")
        _ = try await home("fern", "up2"); app.terminate(); app.launchArguments = []; app.launch()
        try await settingsHome(app, fern.origin); try await draft(app, input, "45-draft-at-the-end")
    }

    /// A reply from Notification Center: at the current home, and to an old notification after a change of home.
    func testReplies() async throws {
        continueAfterFailure = false
        let app = XCUIApplication(), fern = try await home("fern"), birch = try await home("birch")
        let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        try await firstHome(app, fern)
        app.openDestination("sidebar-settings"); app.buttons["Notifications"].tap(); app.swipeUp()
        let allow = app.buttons["allow-notifications"]
        // The walk copy asks for quiet permission. iOS shows no question and puts each notification in Notification Center.
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        XCTAssertTrue(allow.waitForNonExistence(timeout: 10), "iOS gave no permission"); shot(app, "49-allowed")
        XCUIDevice.shared.press(.home); try await Task.sleep(for: .seconds(2))
        _ = try await home("fern", "push-first"); try await Task.sleep(for: .seconds(2))
        try await reply(springboard, "push-first", "Reply at home", "50-reply")
        try await sends("fern", [["/api/chief/conversation/send", "c_original", "Reply at home"]])

        _ = try await home("fern", "push-old"); try await Task.sleep(for: .seconds(2))
        app.activate(); try await settingsHome(app, birch.origin); try await Task.sleep(for: .seconds(2))
        XCUIDevice.shared.press(.home); try await Task.sleep(for: .seconds(2))
        try await reply(springboard, "push-old", "Reply to the old home", "51-old-reply"); try await Task.sleep(for: .seconds(4))
        openCenter(springboard); try await Task.sleep(for: .seconds(1))
        let notice = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Reply not sent'")).firstMatch
        XCTAssertTrue(notice.waitForExistence(timeout: 10), "no notice"); shot(springboard, "52-old-reply-notice")
        try await sends("fern", [["/api/chief/conversation/send", "c_original", "Reply at home"]]); try await sends("birch", [])
        app.activate(); try await Task.sleep(for: .seconds(3)); shot(app, "53-app-after-old-reply")
        try await sends("birch", [])
    }
    private func openCenter(_ springboard: XCUIApplication) {
        springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.005)).press(forDuration: 0.1, thenDragTo: springboard.coordinate(withNormalizedOffset: CGVector(dx: 0.3, dy: 0.8)))
    }
    private func reply(_ springboard: XCUIApplication, _ body: String, _ text: String, _ name: String) async throws {
        openCenter(springboard); try await Task.sleep(for: .seconds(1)); shot(springboard, name + "-center")
        let tree = XCTAttachment(string: springboard.debugDescription); tree.name = name + "-tree"; tree.lifetime = .keepAlways; add(tree)
        let row = springboard.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'NotificationShortLook' AND label CONTAINS %@", body)).firstMatch
        let any = springboard.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", body)).firstMatch
        let found = row.waitForExistence(timeout: 5) ? row : any
        XCTAssertTrue(found.waitForExistence(timeout: 5), "no notification in Notification Center"); found.press(forDuration: 1.2)
        if springboard.buttons["Continue"].waitForExistence(timeout: 1) { springboard.buttons["Continue"].tap() }
        let input = springboard.textViews.firstMatch, action = springboard.buttons["Reply"]
        if !input.waitForExistence(timeout: 3) { XCTAssertTrue(action.waitForExistence(timeout: 5), "no Reply"); action.tap() }
        XCTAssertTrue(input.waitForExistence(timeout: 5), "no reply field"); input.tap(); input.typeText(text); shot(springboard, name + "-typed"); springboard.buttons["Send"].tap()
        try await Task.sleep(for: .seconds(2)); XCUIDevice.shared.press(.home); try await Task.sleep(for: .seconds(1))
    }
    private func firstHome(_ app: XCUIApplication, _ home: Home) async throws {
        app.launch(); app.buttons["first-connection.type-address"].tap(); try await typeHome(app, home.origin)
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30))
    }
    private func typeHome(_ app: XCUIApplication, _ origin: String) async throws {
        let address = app.textFields["HTTPS address"]; XCTAssertTrue(address.waitForExistence(timeout: 5))
        address.coordinate(withNormalizedOffset: CGVector(dx: 0.97, dy: 0.5)).tap(); address.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 60)); address.typeText(origin); app.buttons["Save"].tap()
    }
    private func settingsHome(_ app: XCUIApplication, _ origin: String) async throws {
        XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30)); app.openDestination("sidebar-settings"); app.swipeUp(); app.swipeUp()
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH 'Server'")).firstMatch.tap(); try await typeHome(app, origin)
        XCTAssertTrue(app.textFields["HTTPS address"].waitForNonExistence(timeout: 20), "the address form stayed open"); try await Task.sleep(for: .seconds(1))
    }
    private func phones(_ name: String, _ count: Int) async throws {
        for _ in 0..<30 { if try await home(name).phones == count { return }; try await Task.sleep(for: .milliseconds(500)) }
        let now = try await home(name); XCTFail("\(name) saw \(now.phones) phones, not \(count)")
    }
    private func sends(_ name: String, _ expected: [[String]]) async throws {
        for _ in 0..<20 { if try await home(name).sends == expected { return }; try await Task.sleep(for: .milliseconds(500)) }
        let now = try await home(name); XCTAssertEqual(now.sends, expected)
    }

    private func connect(_ app: XCUIApplication, _ host: String) async throws {
        deliver(link(host)); let question = app.alerts["Connect to \(host)?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "no question for \(host)"); question.buttons["Connect"].tap()
    }
    private func move(_ app: XCUIApplication, _ host: String) async throws {
        try await connect(app, host); XCTAssertTrue(app.sidebarButton.waitForExistence(timeout: 30)); try await Task.sleep(for: .seconds(2))
    }
    private func draft(_ app: XCUIApplication, _ input: XCUIElement, _ name: String?) async throws {
        app.openDestination("sidebar-chief"); XCTAssertTrue(input.waitForExistence(timeout: 12)); try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(input.value as? String, "Kept for Fern"); if let name { shot(app, name) }
    }
    /// Waits until the home holds this many tokens for the phone.
    private func tokens(_ name: String, _ count: Int) async throws {
        for _ in 0..<30 { if try await home(name).tokens == count { return }; try await Task.sleep(for: .milliseconds(500)) }
        let now = try await home(name); XCTFail("\(name) holds \(now.tokens) tokens, not \(count)")
    }

    private struct Home: Sendable { let origin: String; let phones: Int; let removed: Int; let tokens: Int; let sends: [[String]]; var host: String { String(origin.dropFirst(8)) } }
    nonisolated private static func fetch(_ name: String, _ action: String = "state") async throws -> Home {
        let (data, _) = try await URLSession.shared.data(from: URL(string: "\(Self.control)/\(name)/\(action)")!)
        let value = try JSONSerialization.jsonObject(with: data) as! [String: Any]
        return Home(origin: value["origin"] as! String, phones: (value["phones"] as! [String: Any]).count, removed: (value["removed"] as! [Any]).count, tokens: value["tokens"] as! Int, sends: (value["sends"] as! [[Any]]).map { $0.map { "\($0)" } })
    }
    private func home(_ name: String, _ action: String = "state") async throws -> Home { try await Self.fetch(name, action) }
    /// iOS opens the link in the running app, as the Camera does.
    private func deliver(_ url: URL) {
        XCUIDevice.shared.system.open(URL(string: "panels-walk" + url.absoluteString.dropFirst(5))!)
        let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["Open"]
        if ask.waitForExistence(timeout: 2) { ask.tap() }
    }
    private func link(_ host: String) -> URL { URL(string: "https://regularstaff.com/connect#" + host)! }
    private func cancelQuestion(_ app: XCUIApplication, host: String, _ name: String) async throws {
        let question = app.alerts["Connect to \(host)?"]
        XCTAssertTrue(question.waitForExistence(timeout: 10), "no question for the link")
        try await Task.sleep(for: .seconds(1)); shot(app, name)
        question.buttons["Cancel"].tap(); XCTAssertTrue(question.waitForNonExistence(timeout: 5)); try await Task.sleep(for: .seconds(1))
    }
    private func noBanner(_ app: XCUIApplication, seconds: Int, _ place: String) async throws {
        let banner = app.descendants(matching: .any).matching(NSPredicate(format: "identifier BEGINSWITH 'connection-banner' OR label ENDSWITH 'is back.' OR label == 'Back online.'"))
        for _ in 0..<seconds { XCTAssertEqual(banner.count, 0, "a banner on the \(place)"); try await Task.sleep(for: .seconds(1)) }
    }
    private func shot(_ app: XCUIApplication, _ name: String) {
        let a = XCTAttachment(screenshot: app.screenshot()); a.name = name; a.lifetime = .keepAlways; add(a)
    }
}
