import XCTest
@testable import Panels

/// The connect link decides which home the app talks to, and any link can reach the app.
/// The waiting step must move on by itself once the home answers.
final class FirstConnectionTests: XCTestCase {
    func testConnectLinkGivesOnlyAnHTTPSHomeOrigin() {
        let link = { (text: String) in ConnectLink.homeAddress(from: URL(string: text)!)?.absoluteString }
        XCTAssertEqual(link("https://regularstaff.com/connect#mira-server.tail3f9c2.ts.net"), "https://mira-server.tail3f9c2.ts.net")
        XCTAssertEqual(link("https://regularstaff.com/connect#mira-server.tail3f9c2.ts.net:8443"), "https://mira-server.tail3f9c2.ts.net:8443")
        XCTAssertEqual(ConnectLink.homeAddress(fromScanned: " https://regularstaff.com/connect#home.example.ts.net\n")?.absoluteString, "https://home.example.ts.net")
        for refused in [
            "https://example.com/connect#home.example.ts.net",
            "http://regularstaff.com/connect#home.example.ts.net",
            "https://regularstaff.com/connect",
            "https://regularstaff.com/connect#",
            "https://regularstaff.com/other#home.example.ts.net",
            "https://regularstaff.com/connect?x=1#home.example.ts.net",
            "https://regularstaff.com/connect#home.example.ts.net/path",
            "https://regularstaff.com/connect#me@home.example.ts.net",
        ] {
            XCTAssertNil(link(refused), refused)
        }
        XCTAssertNil(ConnectLink.homeAddress(fromScanned: "WIFI:S:home;T:WPA;P:secret;;"))
    }

    @MainActor func testWaitsForTailscaleThenConnectsByItself() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let replies = Replies([false, false, true])
        let connection = FirstConnection(answers: { _ in await replies.next() }, retryInterval: .milliseconds(10))
        connection.connect(to: home)
        XCTAssertEqual(connection.phase, .connecting(home))
        let deadline = ContinuousClock.now + .seconds(5)
        while connection.connectedHome == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(5))
        }
        // The step stays on screen until the app opens the home, so it is still the phase here.
        XCTAssertEqual(connection.phase, .waitingForTailscale(home), "A home that does not answer shows the Tailscale step")
        XCTAssertEqual(connection.connectedHome, home)
        let asked = await replies.asked
        XCTAssertEqual(asked, 3)
    }

    @MainActor func testScanAgainStopsWaiting() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let connection = FirstConnection(answers: { _ in false }, retryInterval: .milliseconds(5))
        connection.connect(to: home)
        try await Task.sleep(for: .milliseconds(50))
        connection.scanAgain()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(connection.phase, .scanning)
        XCTAssertNil(connection.connectedHome)
    }
}

private actor Replies {
    private var queue: [Bool]
    private(set) var asked = 0
    init(_ queue: [Bool]) { self.queue = queue }
    func next() -> Bool { asked += 1; return queue.isEmpty ? true : queue.removeFirst() }
}
