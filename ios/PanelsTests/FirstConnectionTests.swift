import XCTest
@testable import Panels

/// The connect link decides which home the app talks to, and any link can reach the app.
/// Every new home asks first. The waiting step must move on by itself once the home answers,
/// also after iOS ends the app.
final class FirstConnectionTests: XCTestCase {
    private var defaults: UserDefaults!
    private let suite = "FirstConnectionTests"

    override func setUp() {
        super.setUp()
        UserDefaults().removePersistentDomain(forName: suite)
        defaults = UserDefaults(suiteName: suite)
    }

    override func tearDown() {
        UserDefaults().removePersistentDomain(forName: suite)
        super.tearDown()
    }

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
        let connection = FirstConnection(resume: false, answers: { _ in await replies.next() }, retryInterval: .milliseconds(10), defaults: defaults)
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
        let connection = FirstConnection(resume: false, answers: { _ in false }, retryInterval: .milliseconds(5), defaults: defaults)
        connection.connect(to: home)
        try await Task.sleep(for: .milliseconds(50))
        connection.scanAgain()
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(connection.phase, .scanning)
        XCTAssertNil(connection.connectedHome)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))
    }

    func testEveryNewHomeAsksAndTheSameHomeDoesNot() {
        let home = URL(string: "https://home.example.ts.net")!
        let other = URL(string: "https://other.example.ts.net")!
        XCTAssertEqual(ConnectLink.decide(home, saved: nil, pending: nil), .ask(replacing: nil), "A fresh phone asks too")
        XCTAssertEqual(ConnectLink.decide(home, saved: URL(string: "https://HOME.example.ts.net/")!, pending: nil), .alreadyThere)
        XCTAssertEqual(ConnectLink.decide(home, saved: other, pending: nil), .ask(replacing: other))
        XCTAssertEqual(ConnectLink.decide(home, saved: nil, pending: home), .alreadyThere, "The home being waited for")
        XCTAssertEqual(ConnectLink.decide(home, saved: nil, pending: other), .ask(replacing: other), "A link during the wait")
    }

    @MainActor func testTheQuestionSitsAboveTheCantReachCover() {
        XCTAssertGreaterThan(ConnectionWindowLevel.question.rawValue, ConnectionWindowLevel.cover.rawValue)
        // Risk: after Cancel, the keyboard goes to iOS's own text window and typing is lost.
        func window(_ level: UIWindow.Level) -> UIWindow {
            let window = UIWindow(); window.windowLevel = level; window.isHidden = false; return window
        }
        let app = window(.normal), systemText = window(.normal + 1), cover = window(ConnectionWindowLevel.cover)
        XCTAssertIdentical(ConnectionWindowLevel.keyboardWindow(in: [app, systemText]), app)
        XCTAssertIdentical(ConnectionWindowLevel.keyboardWindow(in: [app, systemText, cover]), cover)
    }

    @MainActor func testAScannedCodeAsksBeforeItConnects() {
        let connection = FirstConnection(resume: false, answers: { _ in false }, retryInterval: .seconds(60), defaults: defaults)
        var asked: [(home: URL, replacing: URL?, connect: () -> Void)] = []
        let route = ConnectRoute(saved: nil, firstConnection: connection,
                                 ask: { home, replacing, connect in asked.append((home, replacing, connect)); return true },
                                 switchHome: { _ in XCTFail("No saved home to switch") })
        let home = ConnectLink.homeAddress(fromScanned: "https://regularstaff.com/connect#home.example.ts.net")!
        XCTAssertTrue(route.open(home))
        XCTAssertEqual(asked.map(\.home), [home])
        XCTAssertNil(asked.first?.replacing ?? nil)
        XCTAssertEqual(connection.phase, .scanning, "Nothing connects before Connect")
        asked[0].connect()
        XCTAssertEqual(connection.phase, .connecting(home))
        XCTAssertFalse(route.open(home), "The same code during the wait does not ask again")
        XCTAssertEqual(asked.count, 1)
        connection.scanAgain()

        var switched: URL?
        let saved = URL(string: "https://old.example.ts.net")!
        let pairedRoute = ConnectRoute(saved: saved, firstConnection: connection,
                                       ask: { home, replacing, connect in asked.append((home, replacing, connect)); return true },
                                       switchHome: { switched = $0 })
        XCTAssertFalse(pairedRoute.open(saved), "The current home does not ask")
        XCTAssertTrue(pairedRoute.open(home))
        XCTAssertEqual(asked.last?.replacing, saved)
        asked.last?.connect()
        XCTAssertEqual(switched, home)
        XCTAssertEqual(connection.phase, .scanning)
    }

    @MainActor func testRelaunchCarriesOnWithThePendingHome() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let waiting = FirstConnection(resume: false, answers: { _ in false }, retryInterval: .seconds(60), defaults: defaults)
        waiting.connect(to: home)
        XCTAssertEqual(defaults.string(forKey: FirstConnection.pendingKey), home.absoluteString)

        // iOS ends the app. The next launch has no saved home and finds the pending one.
        let relaunched = FirstConnection(resume: true, answers: { _ in true }, retryInterval: .milliseconds(5), defaults: defaults)
        XCTAssertEqual(relaunched.phase, .connecting(home))
        let deadline = ContinuousClock.now + .seconds(5)
        while relaunched.connectedHome == nil, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(relaunched.connectedHome, home)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))

        // A launch with a saved home drops a left-over pending home.
        defaults.set(home.absoluteString, forKey: FirstConnection.pendingKey)
        XCTAssertEqual(FirstConnection(resume: false, answers: { _ in true }, defaults: defaults).phase, .scanning)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))
    }
}

private actor Replies {
    private var queue: [Bool]
    private(set) var asked = 0
    init(_ queue: [Bool]) { self.queue = queue }
    func next() -> Bool { asked += 1; return queue.isEmpty ? true : queue.removeFirst() }
}
