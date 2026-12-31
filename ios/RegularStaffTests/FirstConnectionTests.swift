import XCTest
import os
@testable import RegularStaff

/// The connect link decides which home the app talks to, and any link can reach the app, so every
/// new home asks first. The waiting step must move on by itself once the home answers, also after
/// iOS ends the app.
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

    func testATypedAddressNeedsNoSchemeAndOneServerHasOneSpelling() {
        let typed = { (text: String) in SettingsServerAddress.typed(text, in: self.defaults)?.absoluteString }
        XCTAssertEqual(typed("studio.example"), "https://studio.example")
        XCTAssertEqual(typed("studio.example:8443"), "https://studio.example:8443")
        XCTAssertEqual(typed("  studio.example \n"), "https://studio.example")
        XCTAssertEqual(typed("https://Studio.example:443/"), "https://studio.example")
        for refused in ["", "   ", "not an address", "hello, world!", "http://studio.example", "me@studio.example", "studio.example/path"] {
            XCTAssertNil(typed(refused), refused)
        }
        SettingsServerAddress.save(URL(string: "https://Studio.example/")!, in: defaults)
        XCTAssertEqual(typed("studio.example"), "https://Studio.example/", "The saved server keeps its spelling")
        XCTAssertEqual(typed("studio.example:8443"), "https://studio.example:8443")
    }

    @MainActor func testWaitsForTailscaleThenConnectsByItself() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let replies = Replies([false, false, true])
        let connection = FirstConnection(resume: false, check: { _ in await replies.next() ? .ready(newDeviceID: nil) : .failed(.tailscaleOff) }, retryInterval: .milliseconds(10), defaults: defaults)
        connection.connect(to: home)
        XCTAssertEqual(connection.phase, .connecting(home))
        let deadline = ContinuousClock.now + .seconds(5)
        while connection.connectedHome == nil, ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(5))
        }
        XCTAssertEqual(connection.phase, .waiting(home, .tailscaleOff), "The waiting step says why")
        XCTAssertEqual(connection.connectedHome, home)
        let asked = await replies.asked
        XCTAssertEqual(asked, 3)
    }

    @MainActor func testScanAgainStopsWaiting() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let connection = FirstConnection(resume: false, check: { _ in .failed(.tailscaleOff) }, retryInterval: .milliseconds(5), defaults: defaults)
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

#if canImport(UIKit)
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
#endif

    @MainActor func testAScannedCodeAsksBeforeItConnects() {
        let connection = FirstConnection(resume: false, check: { _ in .failed(.tailscaleOff) }, retryInterval: .seconds(60), defaults: defaults)
        var asked: [(home: URL, replacing: URL?, connect: () -> Void)] = []
        var saved: URL?
        var switched: URL?
        let route = ConnectRoute(saved: { saved }, firstConnection: connection,
                                 ask: { home, replacing, connect in asked.append((home, replacing, connect)); return true },
                                 switchHome: { switched = $0 })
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

        XCTAssertTrue(route.open(home))
        XCTAssertNil(switched)
        saved = URL(string: "https://old.example.ts.net")!
        asked.last?.connect()
        XCTAssertEqual(switched, home)
        XCTAssertEqual(connection.phase, .scanning)
        switched = nil
        let pairedRoute = ConnectRoute(saved: { saved }, firstConnection: connection,
                                       ask: { home, replacing, connect in asked.append((home, replacing, connect)); return true },
                                       switchHome: { switched = $0 })
        XCTAssertFalse(pairedRoute.open(saved!), "The current home does not ask")
        XCTAssertTrue(pairedRoute.open(home))
        XCTAssertEqual(asked.last?.replacing, saved)
        asked.last?.connect()
        XCTAssertEqual(switched, home)
        XCTAssertEqual(connection.phase, .scanning)
    }

    @MainActor func testRelaunchCarriesOnWithThePendingHome() async throws {
        let home = URL(string: "https://home.example.ts.net")!
        let waiting = FirstConnection(resume: false, check: { _ in .failed(.tailscaleOff) }, retryInterval: .seconds(60), defaults: defaults)
        waiting.connect(to: home)
        XCTAssertEqual(defaults.string(forKey: FirstConnection.pendingKey), home.absoluteString)

        let relaunched = FirstConnection(resume: true, check: { _ in .ready(newDeviceID: nil) }, retryInterval: .milliseconds(5), defaults: defaults)
        XCTAssertEqual(relaunched.phase, .connecting(home))
        let deadline = ContinuousClock.now + .seconds(5)
        while relaunched.connectedHome == nil, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(relaunched.connectedHome, home)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))

        let asked = OSAllocatedUnfairLock(initialState: 0)
        let outdated = FirstConnection(resume: false, check: { _ in asked.withLock { $0 += 1 }; return .failed(.updateNeeded) },
                                       retryInterval: .milliseconds(1), defaults: defaults)
        outdated.connect(to: home)
        while outdated.phase == .connecting(home), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(5)) }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertEqual(outdated.phase, .waiting(home, .updateNeeded))
        XCTAssertEqual(asked.withLock { $0 }, 1)
        XCTAssertNil(outdated.pendingHome, "A link for this home asks again")
        XCTAssertEqual(defaults.string(forKey: FirstConnection.pendingKey), home.absoluteString)

        defaults.set(home.absoluteString, forKey: FirstConnection.pendingKey)
        XCTAssertEqual(FirstConnection(resume: false, check: { _ in .ready(newDeviceID: nil) }, defaults: defaults).phase, .scanning)
        XCTAssertNil(defaults.string(forKey: FirstConnection.pendingKey))
    }
}

/// iOS can start the app before the first unlock, when saved data looks empty. Risk: the app opens
/// as a new phone, or writes over what it could not read.
@MainActor final class StartBeforeUnlockTests: XCTestCase {
    func testTheAppWaitsWhileIOSRefusesItsSavedData() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("start-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = directory.appendingPathComponent("store"), settings = directory.appendingPathComponent("settings")
        func allow(_ file: URL, _ allowed: Bool) throws {
            try FileManager.default.setAttributes([.posixPermissions: allowed ? 0o600 : 0], ofItemAtPath: file.path)
        }
        var events: [String] = []
        func start() -> AppStart<String> {
            events = []
            return AppStart(canRead: { SavedDataAccess.canRead([store, settings]) }, restoreSettings: { events.append("settings") },
                            open: { events.append("open"); return "home" })
        }

        XCTAssertEqual(start().opened, "home", "A new installation has neither file and does not wait")
        try Data("saved".utf8).write(to: settings)
        try allow(settings, false)
        XCTAssertNil(start().opened, "After an update there can be a saved home and no store yet")
        try allow(settings, true)
        try Data("saved".utf8).write(to: store)
        XCTAssertEqual(start().opened, "home")
        XCTAssertEqual(events, ["open"], "An ordinary start leaves the settings alone")

        try allow(store, false)
        let early = start()
        early.whenOpen { _ in events.append("tap") }
        early.openIfReadable(unlocked: false)
        XCTAssertNil(early.opened)
        XCTAssertEqual(events, [], "Nothing is read or made while the app waits")

        try allow(store, true)
        early.openIfReadable(unlocked: false)
        early.openIfReadable(unlocked: true)
        XCTAssertEqual(events, ["settings", "open", "tap"], "It opens once, and the tap is kept")

        try allow(store, false)
        let refused = start()
        refused.openIfReadable(unlocked: true)
        XCTAssertEqual(refused.opened, "home", "An unlocked phone never waits")
    }

    func testSettingsThatStayEmptyComeBackFromTheirFile() throws {
        let suite = "start-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(suite + ".plist")
        defer { UserDefaults().removePersistentDomain(forName: suite); try? FileManager.default.removeItem(at: file) }
        func write(_ saved: [String: Any]) throws {
            try PropertyListSerialization.data(fromPropertyList: saved, format: .binary, options: 0).write(to: file)
        }
        let home = "https://fern-home.example.ts.net"

        try write([FirstConnection.pendingKey: home])
        SavedDataAccess.restoreSettings(from: file, to: defaults)
        XCTAssertEqual(defaults.string(forKey: FirstConnection.pendingKey), home)

        try write(["regularstaff.baseURL": home, "regularstaff.appearance": "dark", "kept": "old"])
        defaults.set("new", forKey: "kept")
        SavedDataAccess.restoreSettings(from: file, to: defaults)
        XCTAssertEqual(SettingsServerAddress.saved(in: defaults)?.absoluteString, home)
        XCTAssertEqual(defaults.string(forKey: "regularstaff.appearance"), "dark")
        XCTAssertEqual(defaults.string(forKey: "kept"), "new", "A value that is there stays")

        // An update takes over what an earlier build saved under the old product name, and only once.
        defaults.removePersistentDomain(forName: suite)
        defaults.set(home, forKey: "panels.baseURL")
        defaults.set("light", forKey: "panels.appearance")
        defaults.set("dark", forKey: "regularstaff.appearance")
        for _ in 0..<2 { EarlierNames.moveSettings(in: defaults, domain: suite) }
        XCTAssertEqual(SettingsServerAddress.saved(in: defaults)?.absoluteString, home)
        XCTAssertEqual(defaults.string(forKey: "regularstaff.appearance"), "dark", "A newer value stays")
        XCTAssertEqual(defaults.persistentDomain(forName: suite)?.keys.sorted(), ["regularstaff.appearance", "regularstaff.baseURL"])

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(suite)
        defer { try? FileManager.default.removeItem(at: folder) }
        let earlier = folder.appendingPathComponent("Earlier")
        LocalStore(url: earlier.appendingPathComponent("phone.store")).saveDraft("Unsent words", server: "a", id: "text")
        try FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: folder.path)
        XCTAssertEqual(EarlierNames.moved("Store", from: "Earlier", in: folder).path, earlier.path, "A failed rename never opens an empty store")
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: folder.path)
        for _ in 0..<2 {
            let store = EarlierNames.moved("Store", from: "Earlier", in: folder)
            XCTAssertEqual(store.lastPathComponent, "Store")
            XCTAssertEqual(LocalStore(url: store.appendingPathComponent("phone.store")).draft(server: "a", id: "text"), "Unsent words")
        }
    }
}

/// Risk: a change of home erases or loses what the iPhone keeps for the old home, or leaves the
/// iPhone on a home that never answered.
@MainActor final class HomeChangeTests: XCTestCase {
    private let old = URL(string: "https://fern-home.example.ts.net")!
    private let new = URL(string: "https://oak-home.example.ts.net:8443")!
    private var session: URLSession!
    private var savedBefore: Any?

    override func setUp() async throws {
        HomesStub.reset()
        session = HomesStub.session()
        savedBefore = UserDefaults.standard.object(forKey: "regularstaff.baseURL")
        UserDefaults.standard.set(old.absoluteString, forKey: "regularstaff.baseURL")
    }

    override func tearDown() async throws {
        // The session stays open: work that a test left behind must not end the process.
        HomesStub.reset()
        DeviceRemoval.startAgain()
        UserDefaults.standard.set(savedBefore, forKey: "regularstaff.baseURL")
    }

    func testAHomeThatRemovedThisPhoneTakesItAsANewOneAndTheOldHomesUnsentWorkStays() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let kept = LocalStore(url: directory.appendingPathComponent("test.store"))
        let server = LocalStore.server(old)
        try kept.outgoing.enqueue(PendingWork(id: "unsent", created: .now, kind: .message, owner: .chief,
            message: ConversationSend(conversationId: nil, content: [.init(text: "Fictional unsent words")], senderMessageId: "unsent",
                                      sentAtUnixMilliseconds: 1)), server: server)
        kept.saveDraft("Fictional draft", server: server, id: "chief")
        try kept.outgoing.enqueue(PendingWork(id: "refused", created: .now, kind: .message, owner: .manager("m_oak"),
            message: ConversationSend(conversationId: nil, content: [.init(text: "Fictional refused words")], senderMessageId: "refused",
                                      sentAtUnixMilliseconds: 1)), server: server)
        try kept.outgoing.settle(server: server, id: "refused", state: .failed, note: "Not sent")
        XCTAssertEqual(Outbox(store: kept).waitingMessages(server), 1)
        XCTAssertEqual(Outbox(store: kept).waitingMessages(LocalStore.server(new)), 0)
        let entry = AppEntry(home: old, erasePending: false, effects: .init(
            saved: { SettingsServerAddress.saved() }, save: { SettingsServerAddress.save($0) },
            erase: { do { try kept.eraseAll(); return true } catch { return false } }, keepsWrites: { _ in },
            firstConnection: { _ in FirstConnection(resume: false) }))
        let refusals = OSAllocatedUnfairLock(initialState: [URL]())
        let real = DeviceRemoval.announce
        DeviceRemoval.announce = { home in refusals.withLock { $0.append(home) } }
        defer { DeviceRemoval.announce = real }

        let removedID = try NativeClientIdentity.deviceID()
        HomesStub.answer { request in
            HomesStub.deviceID(request) == removedID && request.url?.host == "oak-home.example.ts.net" ? .removed : .json("{}")
        }
        let store = AppStore(baseURL: old, session: session)
        let change = await store.changeHome(to: new)
        _ = try? await store.client.data(for: store.client.request(store.client.url("/api/devices")))
        for home in refusals.withLock({ $0 }) { entry.refused(by: home) }
        for _ in 0..<20 { await Task.yield() }

        XCTAssertNil(entry.removal, "The iPhone does not erase itself")
        XCTAssertEqual(try kept.outgoing.work(server: server, id: "unsent")?.message?.content.first?.text, "Fictional unsent words")
        XCTAssertEqual(kept.draft(server: server, id: "chief"), "Fictional draft")
        XCTAssertEqual(change, .changed)
        XCTAssertEqual(store.baseURL, new)
        XCTAssertNotEqual(try NativeClientIdentity.deviceID(), removedID)

        let suite = "home-change-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { UserDefaults().removePersistentDomain(forName: suite) }
        let keptID = try NativeClientIdentity.deviceID()
        HomesStub.answer { HomesStub.deviceID($0) == keptID ? .removed : .json("{}") }
        let connection = FirstConnection(resume: false, check: { [session] in await HomeCheck.ask($0, session: session!) }, defaults: defaults)
        connection.connect(to: new)
        for _ in 0..<500 where connection.connectedHome == nil { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(connection.connectedHome, new)
        XCTAssertNotEqual(try NativeClientIdentity.deviceID(), keptID)
    }

    func testAHomeThatIsNotReadyLeavesTheOldHomeInPlace() async throws {
        let id = try NativeClientIdentity.deviceID()
        // Not a Tailscale address, so the answer does not depend on the machine that runs the test.
        let new = URL(string: "https://oak-home.example:8443")!
        let store = AppStore(baseURL: old, session: session)
        let live = store.client.live
        let typed = try XCTUnwrap(SettingsServerAddress.typed("Fern-Home.example.ts.net"))
        let same = await store.changeHome(to: typed)
        XCTAssertEqual(same, .changed)
        XCTAssertTrue(store.client.live === live)
        HomesStub.answer { _ in .fails(.timedOut) }
        let change = await store.changeHome(to: new)
        XCTAssertEqual(store.baseURL, old)
        XCTAssertEqual(SettingsServerAddress.saved(), old)
        XCTAssertEqual(change, .kept(.unreachable))

        HomesStub.answer { HomesStub.deviceID($0) == id ? .removed : .fails(.timedOut) }
        let half = await store.changeHome(to: new)
        XCTAssertEqual(half, .kept(.unreachable))
        XCTAssertEqual(try NativeClientIdentity.deviceID(), id)

        HomesStub.answer { _ in store.retireFromAnyThread(); return .json("{}") }
        let late = await store.changeHome(to: new)
        XCTAssertEqual(late, .dropped)
        XCTAssertEqual(SettingsServerAddress.saved(), old)
    }

    func testTheReasonSaysWhatStopsTheConnection() async {
        let answers: [(HomesStub.Answer, Bool, HomeCheck.Answer)] = [
            (.fails(.notConnectedToInternet), false, .failed(.offline)),
            (.fails(.cannotFindHost), false, .failed(.tailscaleOff)),
            (.fails(.cannotFindHost), true, .failed(.unreachable)),
            (.fails(.internationalRoamingOff), false, .failed(.offline)),
            (.status(403), true, .failed(.refused)),
            (.updateNeeded, true, .failed(.updateNeeded)),
            (.status(426), true, .failed(.unreachable)),
            (.status(502), true, .failed(.unreachable)),
            (.json("{}"), true, .ready(newDeviceID: nil)),
        ]
        for (answer, tunnel, expected) in answers {
            HomesStub.answer { _ in answer }
            let got = await HomeCheck.ask(new, session: session, tunnelUp: { tunnel })
            XCTAssertEqual(got, expected, "\(answer)")
        }
        XCTAssertFalse(NativeBuildGate.requiresUpdate(new), "A home that the app does not use never closes the app")
        XCTAssertEqual(HomeCheck.name(new), "oak-home.example.ts.net:8443", "The question names the port")
        XCTAssertEqual(HomeCheck.name(old), "fern-home.example.ts.net")
    }

#if canImport(UIKit)
    /// Risk: after a change of home, the share sheet still names the Managers of the old home.
    func testAChangeOfHomeRemovesTheOldNamesAndPicturesFromTheShareSheet() async throws {
        let names = Data(#"{"id":{"name":"Fictional Manager"}}"#.utf8)
        try SharedServerAddress.store(names, for: "Share portraits")
        try SharedServerAddress.store(names, for: "Share managers")
        let change = await AppStore(baseURL: old, session: session).changeHome(to: new)
        XCTAssertEqual(change, .changed)
        XCTAssertNil(try SharedServerAddress.read("Share portraits"))
        XCTAssertNil(try SharedServerAddress.read("Share managers"))
    }

    /// Risk: an erase step leaves a Manager name, a message or a copy behind.
    func testTheRealEraseStepsLeaveNothingOfTheHome() async throws {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("erase-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: root) }
        let suite = "erase-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        let temporary = root.appendingPathComponent("temporary")
        try FileManager.default.createDirectory(at: temporary, withIntermediateDirectories: true)
        let clip = temporary.appendingPathComponent("clip.mov")
        try Data([1]).write(to: clip)
        let storeFolder = root.appendingPathComponent("store")
        let store = LocalStore(url: storeFolder.appendingPathComponent("test.store"))
        store.saveDraft("Fictional draft", server: "a", id: "chief")
        let copies = ArtifactCopies(directory: storeFolder.appendingPathComponent("Artifacts"))
        let saved = await copies.save(server: "a", id: "page", main: "/page.html", path: "/page.html", file: clip, etag: nil)
        XCTAssertTrue(saved)
        SettingsServerAddress.save(old, in: defaults)
        defaults.set("dark", forKey: "fictional.setting")
        let portraits = Data(#"{"id":{"name":"Fictional Manager"}}"#.utf8)
        try SharedServerAddress.store(portraits, for: "Share portraits")
        try SharedServerAddress.store(portraits, for: "Share managers")
        let id = try NativeClientIdentity.deviceID()

        let shares = root.appendingPathComponent("FailedShares")
        try FailedShares.save(FailedShare(home: old, owner: .chief, message: ConversationSend(conversationId: nil, content: [.init(text: "Fictional share")],
            senderMessageId: "share", sentAtUnixMilliseconds: 1), result: .neverLeft, note: ""), files: temporary, in: shares)
        let steps = DeviceErase.steps(store: store, directory: storeFolder, copies: copies, defaults: defaults, domain: suite, temporary: temporary, shares: [shares])
        // In the Simulator the keychain items sit in the app's settings, so look after the first step.
        try await steps[0].run()
        XCTAssertNil(try SharedServerAddress.read("Share portraits"), "The share sheet's Manager names")
        XCTAssertNil(try SharedServerAddress.read("Share managers"), "The share sheet's Manager list")
        XCTAssertNil(SettingsServerAddress.saved(in: defaults))
        XCTAssertNotEqual(try NativeClientIdentity.deviceID(), id)

        let marker = root.appendingPathComponent("RegularStaffDeviceRemoved")
        let erased = await DeviceErasePlan(marker: marker, steps: steps).run()
        XCTAssertTrue(erased)
        XCTAssertNil(store.draft(server: "a", id: "chief"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: shares.path))
        let copy = await copies.open(server: "a", id: "page")
        XCTAssertNil(copy)
        XCTAssertNil(defaults.string(forKey: "fictional.setting"))
        XCTAssertFalse(FileManager.default.fileExists(atPath: clip.path))
        XCTAssertFalse(FileManager.default.fileExists(atPath: marker.path))
    }
#endif
}

private extension AppStore {
    nonisolated func retireFromAnyThread() { DispatchQueue.main.sync { MainActor.assumeIsolated { retire() } } }
}

final class HomesStub: URLProtocol, @unchecked Sendable {
    enum Answer: Sendable { case location(Int, String, String?), json(String), status(Int), removed, updateNeeded, fails(URLError.Code), held(String) }
    private struct State: Sendable {
        var answer: @Sendable (URLRequest) -> Answer = { _ in .json("{}") }
        var requests: [URLRequest] = []
        var held: [HeldAnswer] = []
    }
    private struct HeldAnswer: Sendable { let stub: HomesStub; let body: String }
    private static let state = OSAllocatedUnfairLock(initialState: State())
    static var requests: [URLRequest] { state.withLock { $0.requests } }
    static func reset() { state.withLock { $0 = State() } }
    static func answer(_ answer: @escaping @Sendable (URLRequest) -> Answer) { state.withLock { $0.answer = answer } }
    static func held(_ method: String) -> Int { state.withLock { $0.held.count { $0.stub.request.httpMethod == method } } }
    static func release(_ method: String, header: String? = nil) {
        let ready = state.withLock { state in
            let ready = state.held.filter { $0.stub.request.httpMethod == method }
            state.held.removeAll { $0.stub.request.httpMethod == method }
            return ready
        }
        for answer in ready { answer.stub.send(200, answer.body, header: header) }
    }
    static func session() -> URLSession {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [HomesStub.self]
        return URLSession(configuration: configuration)
    }
    static func deviceID(_ request: URLRequest) -> String? {
        guard let header = request.value(forHTTPHeaderField: "X-Panels-Client") else { return nil }
        return (try? JSONSerialization.jsonObject(with: Data(header.utf8)) as? [String: Any])?["device_id"] as? String
    }

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let request = self.request
        let answer = Self.state.withLock { $0.requests.append(request); return $0.answer }
        switch answer(request) {
        case .location(let status, let text, let header): send(status, text, header: header)
        case .json(let text): send(200, text)
        case .status(let code): send(code, "{}")
        case .removed: send(410, #"{"error":{"code":"device_removed","message":"Removed","detail":{}}}"#)
        case .updateNeeded: send(426, #"{"error":{"code":"ios_update_required","message":"Update","detail":{}}}"#)
        case .fails(let code): client?.urlProtocol(self, didFailWithError: URLError(code))
        case .held(let text): Self.state.withLock { $0.held.append(HeldAnswer(stub: self, body: text)) }
        }
    }
    private func send(_ status: Int, _ body: String, header: String? = nil) {
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: header.map { ["x-panels-server-location": $0] })!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: withLevel(Data(body.utf8)))
        client?.urlProtocolDidFinishLoading(self)
    }
    /// A home that a test gives no level is a current one.
    private func withLevel(_ body: Data) -> Data {
        guard request.url?.path == "/api/meta",
              var home = try? JSONSerialization.jsonObject(with: body) as? [String: Any],
              home["ios_home_compatibility_level"] == nil else { return body }
        home["ios_home_compatibility_level"] = 2
        return (try? JSONSerialization.data(withJSONObject: home)) ?? body
    }
    override func stopLoading() {}
}

private actor Replies {
    private var queue: [Bool]
    private(set) var asked = 0
    init(_ queue: [Bool]) { self.queue = queue }
    func next() -> Bool { asked += 1; return queue.isEmpty ? true : queue.removeFirst() }
}

extension HomeChangeTests {
    func testSavedHomeOpensBeforeTheCheckAndRejectsAForeignAnswer() async throws {
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 2))
        try SettingsServerAddress.select(saved)
        let foreign = #"{"server_id":"oak","move_number":3,"state":"active"}"#
        HomesStub.answer { _ in .held(foreign) }
        let app = try XCTUnwrap(AppStore.openSavedHome(session: session))
        let check = Task { await app.checkSavedHome() }
        for _ in 0..<200 where HomesStub.held("GET") == 0 { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(HomesStub.held("GET"), 1)
        XCTAssertEqual(app.baseURL, old)
        HomesStub.release("GET")
        _ = await check.value
        HomesStub.answer { _ in .json(foreign) }
        let api = app.client
        for method in ["GET", "POST"] {
            var request = try api.request(api.url("/api/devices"))
            request.httpMethod = method
            let response = try? await api.data(for: request)
            XCTAssertNil(response)
        }
        XCTAssertTrue(HomesStub.requests.allSatisfy { $0.url?.path == "/api/server-link" && HomesStub.deviceID($0) == nil })
        XCTAssertEqual(app.baseURL, old)
        XCTAssertEqual(SettingsServerAddress.selection(), saved)
    }

    func testAllSixUpgradeReadsAcceptTheFirstIdentity() async throws {
        let proof = #"{"state":"active","server_id":"fern","move_number":0}"#
        HomesStub.answer { $0.url?.path == "/api/meta" ? .json("{}") : .held("answer") }
        let api = APIClient(baseURL: old, session: session)
        let request = try api.request(api.url("/api/devices"))
        let reads = (0..<6).map { _ in Task { try await api.data(for: request).0 } }
        for _ in 0..<400 where HomesStub.held("GET") < 6 { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertEqual(HomesStub.held("GET"), 6)
        HomesStub.release("GET", header: Data(proof.utf8).base64EncodedString())
        for read in reads {
            let data = try await read.value
            XCTAssertEqual(data, Data("answer".utf8))
        }
        XCTAssertEqual(SettingsServerAddress.selection()?.location?.id, "fern")
    }

    func testReadProxyFailuresStayConnectionFailures() async throws {
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 2))
        try SettingsServerAddress.select(saved)
        let api = APIClient(baseURL: old, session: session)
        for status in [502, 503, 504] {
            HomesStub.answer { request in
                if request.url?.path == "/api/server-link" {
                    return .json(#"{"state":"active","server_id":"fern","move_number":2}"#)
                }
                return .location(status, "proxy", nil)
            }
            let (_, response) = try await api.data(for: api.request(api.url("/api/devices")), navigation: true)
            XCTAssertTrue(try XCTUnwrap(response as? HTTPURLResponse).homeDidNotAnswer)
        }
    }

    func testDebugHTTPHomeNeverAcquiresAnHTTPSMoveProof() async throws {
        let address = URL(string: "http://127.0.0.1:18228")!
        let proof = Data(#"{"state":"active","server_id":"fixture","move_number":0}"#.utf8).base64EncodedString()
        HomesStub.answer { _ in .location(200, "{}", proof) }
        let app = AppStore(baseURL: old, session: session)
        let result = await app.changeHome(to: address)
        XCTAssertEqual(result, .changed)
        XCTAssertNil(SettingsServerAddress.selection()?.location)
        var request = try app.client.request(app.client.url("/api/devices"))
        request.httpMethod = "POST"
        _ = try await app.client.data(for: request)
        XCTAssertEqual(HomesStub.requests.last?.httpMethod, "POST")
        XCTAssertNil(SettingsServerAddress.selection()?.location)
    }

    func testUpgradeWithoutIdentityAsksOnTheFirstSocketRetryAfterOfflineLaunch() async throws {
        let app = AppStore(baseURL: old, session: session)
        HomesStub.answer { _ in .fails(.notConnectedToInternet) }
        _ = await app.checkSavedHome()
        let owner = app.serverConnection
        let attempt = await owner.nextTry(server: old)
        owner.lost(URLError(.notConnectedToInternet), attempt: attempt)
        HomesStub.answer { _ in .location(503,
            #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://oak-home.example.ts.net:8443"}"#, nil) }
        do { try await app.client.verifySocketHome(); XCTFail("The old address must not open") } catch {}
        XCTAssertEqual(app.moveQuestion?.destination, new)
        XCTAssertEqual(app.baseURL, old)
        XCTAssertNil(SettingsServerAddress.selection()?.location)
        XCTAssertTrue(HomesStub.requests.allSatisfy { $0.url?.host == old.host })
    }

    /// Risk: the screen for a home that is too old keeps the app at an address that the home left.
    func testAHomeThatIsTooOldStillLeadsToItsNewAddress() async throws {
        try SettingsServerAddress.select(SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0)))
        let app = AppStore(baseURL: old, session: session)
        let active = #"{"state":"active","server_id":"fern","move_number":0}"#
        HomesStub.answer { request in
            request.url?.path == "/api/meta" ? .json(#"{"ios_home_compatibility_level":1}"#) : .location(200, active, Data(active.utf8).base64EncodedString())
        }
        _ = try? await app.client.data(for: app.client.request(app.client.url("/api/devices")))
        for _ in 0..<400 where !app.homeCompatibility.requiresUpdate { try await Task.sleep(for: .milliseconds(5)) }
        XCTAssertTrue(app.homeCompatibility.requiresUpdate)
        let moved = #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://oak-home.example.ts.net:8443"}"#
        HomesStub.answer { request in
            request.url?.host == "oak-home.example.ts.net"
                ? .json(#"{"state":"active","server_id":"fern","move_number":1}"#)
                : .location(503, moved, Data(moved.utf8).base64EncodedString())
        }
        _ = try? await app.client.data(for: app.client.request(app.client.url("/api/updates")))
        XCTAssertEqual(app.baseURL, new)
    }

    func testMovedReadDoesNotCountAsContactOrReachTheReader() async throws {
        let proof = HomeLocation(address: old, id: "fern", number: 0)
        try SettingsServerAddress.select(SavedHome(address: old, location: proof))
        let app = AppStore(baseURL: old, session: session)
        app.serverConnection.begin()
        defer { app.serverConnection.pause() }
        let moved = #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://oak-home.example.ts.net:8443"}"#
        HomesStub.answer { request in
            if request.url?.host == "oak-home.example.ts.net" {
                return .json(#"{"state":"active","server_id":"fern","move_number":1}"#)
            }
            if request.url?.path == "/api/server-link" { return .json(#"{"state":"active","server_id":"fern","move_number":0}"#) }
            return .location(503, moved, Data(moved.utf8).base64EncodedString())
        }
        let api = app.client
        let before = app.serverConnection.contact
        let answer = try? await api.data(for: api.request(api.url("/api/devices")))
        XCTAssertNil(answer)
        XCTAssertEqual(app.serverConnection.contact, before)
        XCTAssertEqual(app.baseURL, new)
    }

    func testClosedPhoneFollowsOnceAndAStaleOrForeignProofCannotSwitchIt() async throws {
        let saved = SavedHome(address: old, location: HomeLocation(address: old, id: "fern", number: 0))
        try SettingsServerAddress.select(saved)
        HomesStub.answer { request in
            if request.url?.host == "fern-home.example.ts.net" {
                return .location(503, #"{"state":"moved","server_id":"fern","move_number":0,"server_url":"https://oak-home.example.ts.net:8443"}"#, nil)
            }
            return .json(#"{"state":"active","server_id":"fern","move_number":1}"#)
        }
        let app = try XCTUnwrap(AppStore.openSavedHome(session: session))
        _ = await app.checkSavedHome()
        XCTAssertEqual(app.baseURL, new)
        let current = try XCTUnwrap(SettingsServerAddress.selection())
        XCTAssertEqual(current.location?.number, 1)
        XCTAssertThrowsError(try SettingsServerAddress.confirm(HomeLocation(address: old, id: "fern", number: 2), replacing: saved))
        HomesStub.answer { _ in .json(#"{"state":"active","server_id":"other","move_number":3}"#) }
        let foreign = try? await SettingsServerAddress.resolve(current, session: session)
        XCTAssertNil(foreign)
        XCTAssertEqual(SettingsServerAddress.selection(), current)
        XCTAssertEqual(LocalStore.server(new), LocalStore.origin(old))
    }

    func testMoveChecksEachAddressWithoutSendingTheDeviceOrWork() async throws {
        let saved = HomeLocation(address: old, id: "fern", number: 3)
        let first = #"{"state":"moved","server_id":"fern","move_number":3,"server_url":"https://middle.example"}"#
        let second = #"{"state":"moved","server_id":"fern","move_number":4,"server_url":"https://oak-home.example.ts.net:8443"}"#
        let active = #"{"state":"active","server_id":"fern","move_number":5}"#
        HomesStub.answer { request in
            switch request.url?.host {
            case "fern-home.example.ts.net": .location(503, first, nil)
            case "middle.example": .location(503, second, nil)
            default: .json(active)
            }
        }
        let found = try await saved.resolve(session: session)
        XCTAssertEqual(found, HomeLocation(address: new, id: "fern", number: 5))
        XCTAssertEqual(HomesStub.requests.count, 3)
        for request in HomesStub.requests {
            XCTAssertEqual(request.httpMethod, "GET")
            XCTAssertEqual(request.url?.path, "/api/server-link")
            XCTAssertNil(request.httpBody)
            for name in ["Cookie", "Authorization", "X-Regular-Staff-Client", "X-Panels-Client"] { XCTAssertNil(request.value(forHTTPHeaderField: name)) }
        }
        for url in ["http://oak.example", "https://user@oak.example", "https://oak.example/", "https://oak.example:443",
                    "https://oak.example/path", "https://oak.example?q", "https://oak.example#x"] {
            XCTAssertNil(HomeLocation.destination(url))
        }
    }

    func testMovedHomeRequiresNewerProofIncludingWhenAnUpdateIsRequired() async throws {
        let saved = HomeLocation(address: old, id: "fern", number: 3)
        let moved = #"{"state":"moved","server_id":"fern","move_number":3,"server_url":"https://oak-home.example.ts.net:8443"}"#
        let active = #"{"state":"active","server_id":"fern","move_number":4}"#
        let foreign = active.replacingOccurrences(of: "fern", with: "pine")
        let oldNumber = active.replacingOccurrences(of: "4", with: "3")
        let invalid: [HomesStub.Answer] = [.json(foreign), .json(oldNumber), .status(302), .fails(.cannotConnectToHost),
            .status(426), .location(426, "{}", Data(foreign.utf8).base64EncodedString()),
            .location(426, "{}", Data(oldNumber.utf8).base64EncodedString())]
        for reply in invalid {
            HomesStub.answer { $0.url?.host == "fern-home.example.ts.net" ? .location(503, moved, nil) : reply }
            let result = try? await saved.resolve(session: session)
            XCTAssertNil(result)
        }
        HomesStub.answer { $0.url?.host == "fern-home.example.ts.net" ? .location(503, moved, nil) :
            .location(426, "{}", Data(active.utf8).base64EncodedString()) }
        let result = try await saved.resolve(session: session)
        XCTAssertEqual(result.address, new)
        XCTAssertTrue(result.needsUpdate)
    }
}
