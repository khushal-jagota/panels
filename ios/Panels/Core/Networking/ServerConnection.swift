import Foundation
import Network
import Observation
import os

/// Admission rules for a complete outage. A single slow or failed read stays quiet.
enum ServerConnectionTiming {
    static let unreachableDelay: TimeInterval = 5
    /// "Tailscale is off" covers the app, so it waits longer than a banner.
    static let tailscaleDelay: TimeInterval = 8
    static let uncertainDelay: TimeInterval = 45
    /// Live updates can stop while the home still answers. A shorter stop says nothing.
    static let liveDelay: TimeInterval = 20
}

/// The one live connection to the server. "Connected" says only that its socket is open. Whether
/// a screen shows current data is that screen's own mark, for example `AppStore.followsChanges`.
enum ServerConnectionState: Equatable {
    /// The first try of this run, or a new try after the app closed a good connection itself.
    case connecting
    case connected
    /// The last try failed or the connection dropped. It stays until the server answers a try.
    case lost
}

struct ServerConnectionEvidence {
    private(set) var firstFailure: TimeInterval?
    private(set) var firstAttempt: TimeInterval?
    private(set) var failures = 0
    private(set) var unreachableFailures = 0
    private(set) var confirmed = false
    private(set) var continuedOffline = false
    /// An outage from before the app returned to the screen.
    private(set) var carried = false
    /// The server is a Tailscale address, and the phone had no Tailscale address at the last
    /// failure. Every failure looks again, and contact clears it.
    private(set) var tunnelMissing = false
    /// Only the "Tailscale is off" screen covers the app, and Continue offline puts it away.
    var isCovered: Bool { confirmed && !continuedOffline }

    private var unreachableDelay: TimeInterval {
        tunnelMissing ? ServerConnectionTiming.tailscaleDelay : ServerConnectionTiming.unreachableDelay
    }

    mutating func fail(_ kind: ServerConnectionFailure, started: TimeInterval, now: TimeInterval, tunnelMissing: Bool = false) {
        // Each reason has its own time, so another reason is confirmed again.
        if tunnelMissing != self.tunnelMissing { self.tunnelMissing = tunnelMissing; confirmed = false }
        if firstFailure == nil { firstFailure = now; firstAttempt = started }
        failures += 1
        if case .unreachable = kind { unreachableFailures += 1 }
        evaluate(now: now)
    }
    mutating func evaluate(now: TimeInterval) {
        if unreachableFailures >= 2, let firstFailure, now - firstFailure >= unreachableDelay {
            confirmed = true
        } else if failures >= 3, let firstAttempt, now - firstAttempt >= ServerConnectionTiming.uncertainDelay {
            confirmed = true
        }
    }
    var deadline: TimeInterval? {
        guard !confirmed else { return nil }
        if unreachableFailures >= 2, let firstFailure { return firstFailure + unreachableDelay }
        if failures >= 3, let firstAttempt { return firstAttempt + ServerConnectionTiming.uncertainDelay }
        return nil
    }
    mutating func answered() { self = Self() }
    mutating func continueOffline() { if confirmed { continuedOffline = true } }
    mutating func pause() { if !confirmed { self = Self() } }
    mutating func carry() { if confirmed { carried = true } }
}

/// Why the phone cannot reach its server, from what the phone itself can see.
enum ServerConnectionLoss: Equatable {
    /// iOS reports no usable network. Shown at once.
    case offline
    /// A Tailscale server, a network, and no Tailscale address on this phone.
    case tailscaleOff
    /// Everything else, after sustained failures: the home may be asleep, restarting or offline.
    case homeUnreachable
}

/// What the banner above every page says. The connection owns it, so every page and sheet
/// shows the same thing, and a home switch can clear it without a false "is back".
enum ConnectionBannerState: Equatable {
    case offline
    /// After Continue offline on the "Tailscale is off" screen.
    case tailscaleOff
    case homeUnreachable
    /// The home answers, but its live updates do not arrive.
    case liveStopped
    /// A short note after the network or Tailscale returns.
    case backOnline
    /// A short note after the home answers again, only if "Tell me when it's back" was tapped.
    case homeBack

    var isNote: Bool { self == .backOnline || self == .homeBack }
}

/// A banner changes only after its reason has held for a moment, so a flapping network
/// does not move the page or repeat "Back online.". "Can't reach" already waited for its
/// failures, so it shows at once.
enum ServerConnectionBannerTiming {
    static let show: TimeInterval = 1.5
    static let hide: TimeInterval = 3
    static let note: TimeInterval = 4
}

/// The phone cannot read Tailscale's state, but it can see its tunnel's address. Tailscale
/// gives each device an address in 100.64.0.0/10 and fd7a:115c:a1e0::/48 on a `utun`
/// interface. Mobile carriers also use 100.64.0.0/10, on cellular interfaces, so only
/// `utun` interfaces count.
enum TailscaleTunnel {
    nonisolated static func isTailscaleAddress(interface: String, address: [UInt8]) -> Bool {
        guard interface.hasPrefix("utun") else { return false }
        if address.count == 4 { return address[0] == 100 && address[1] & 0xC0 == 64 }
        return address.count == 16 && address.prefix(6).elementsEqual([0xFD, 0x7A, 0x11, 0x5C, 0xA1, 0xE0])
    }

    nonisolated static func isUp() -> Bool {
        var list: UnsafeMutablePointer<ifaddrs>?
        guard getifaddrs(&list) == 0, let first = list else { return false }
        defer { freeifaddrs(list) }
        for entry in sequence(first: first, next: { $0.pointee.ifa_next }) {
            guard let address = entry.pointee.ifa_addr else { continue }
            let bytes: [UInt8]
            switch Int32(address.pointee.sa_family) {
            case AF_INET:
                bytes = address.withMemoryRebound(to: sockaddr_in.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin_addr) { Array($0) } }
            case AF_INET6:
                bytes = address.withMemoryRebound(to: sockaddr_in6.self, capacity: 1) { withUnsafeBytes(of: $0.pointee.sin6_addr) { Array($0) } }
            default: continue
            }
            if isTailscaleAddress(interface: String(cString: entry.pointee.ifa_name), address: bytes) { return true }
        }
        return false
    }

    /// Only a Tailscale Serve address needs the tunnel. A LAN or test address does not.
    nonisolated static func serves(_ server: URL) -> Bool {
        guard var host = server.host?.lowercased() else { return false }
        while host.hasSuffix(".") { host.removeLast() }
        return host.hasSuffix(".ts.net")
    }
}

/// Screen tests only. With `--connection-test-hooks` and a loopback stub, the stub counts as
/// a Tailscale home, and the test runner turns the phone's network and Tailscale tunnel off
/// and on with Darwin notifications. `--fake-tailscale-off` starts with the tunnel down.
enum ConnectionTestHooks {
    static let networkOff = "app.panels.test.network.off"
    static let networkOn = "app.panels.test.network.on"
    static let tunnelOff = "app.panels.test.tailscale.off"
    static let tunnelOn = "app.panels.test.tailscale.on"
    private struct State { var network: Bool?; var tunnel: Bool? }
    private static let state = OSAllocatedUnfairLock(initialState: State())

    nonisolated static var active: Bool {
        let arguments = ProcessInfo.processInfo.arguments
        guard arguments.contains("--connection-test-hooks"), let at = arguments.firstIndex(of: "--conversation-stub"),
              arguments.indices.contains(at + 1), let url = URL(string: arguments[at + 1]) else { return false }
        return url.host == "127.0.0.1"
    }
    nonisolated static var tunnelUp: Bool? { state.withLock { $0.tunnel } }
    nonisolated static var networkAvailable: Bool? { state.withLock { $0.network } }

    /// Posted on the main queue when the faked network changes.
    static let changed = Notification.Name("app.panels.test.connection.changed")

    nonisolated static func start() {
        guard active else { return }
        state.withLock {
            $0.network = true
            $0.tunnel = !ProcessInfo.processInfo.arguments.contains("--fake-tailscale-off")
        }
        let center = CFNotificationCenterGetDarwinNotifyCenter()
        for name in [networkOff, networkOn, tunnelOff, tunnelOn] {
            CFNotificationCenterAddObserver(center, nil, { _, _, name, _, _ in
                guard let name = name?.rawValue as String? else { return }
                ConnectionTestHooks.state.withLock {
                    switch name {
                    case ConnectionTestHooks.networkOff: $0.network = false
                    case ConnectionTestHooks.networkOn: $0.network = true
                    case ConnectionTestHooks.tunnelOff: $0.tunnel = false
                    case ConnectionTestHooks.tunnelOn: $0.tunnel = true
                    default: break
                    }
                }
                DispatchQueue.main.async { NotificationCenter.default.post(name: ConnectionTestHooks.changed, object: nil) }
            }, name as CFString, nil, .deliverImmediately)
        }
    }
}

/// The one owner of the connection to the configured server. It decides when the live socket
/// tries again, and every reader follows it. It also decides when an outage shows. Contacts from
/// unrelated, superseded, or background requests cannot change the current presentation.
@MainActor @Observable final class ServerConnection {
    struct Attempt: Sendable {
        let generation: Int
        let contact: Int
        let started: TimeInterval
        /// The live socket's try, or nil for an ordinary request.
        var number: Int?
    }
    private var server: String
    private var tailscaleServer: Bool
    private var generation = 0
    /// Changes each time the server answers anything.
    private(set) var contact = 0
    private var foreground = false
    private var evidence = ServerConnectionEvidence()
    @ObservationIgnored private var deadlineTask: Task<Void, Never>?
    @ObservationIgnored private let now: () -> TimeInterval
    @ObservationIgnored private let tunnelUp: () -> Bool

    // MARK: Tries

    private(set) var state = ServerConnectionState.connecting
    var isConnected: Bool { state == .connected }
    /// The error of the last try, while the connection is lost.
    @ObservationIgnored private(set) var lastFailure: (any Error)?
    /// The newest try. An older one can no longer change the state.
    @ObservationIgnored private var tries = 0
    @ObservationIgnored private var losses = 0
    /// Not observed: only the socket waits for it, and a screen must not redraw for each try.
    @ObservationIgnored private(set) var nextTryAt: TimeInterval?
    @ObservationIgnored private var tryWait: Task<Void, Never>?
    /// Closes the socket and opens a new one. The network returned, so the old one can be dead
    /// and still look open.
    @ObservationIgnored var replaceSocket: (() -> Void)?
    /// The server answered a try, so work that did not reach it can go. At most once or twice for
    /// each try: an answer to the saved work itself must not start more of it.
    @ObservationIgnored var serverAnswered: (() -> Void)?

    // The socket and ordinary requests can see the same announcement together.
    @ObservationIgnored var followMove: ((HomeLocation.Reply) async -> Void)?
    @ObservationIgnored private var moveCheck: Task<Void, Never>?

    func moved(from saved: SavedHome, reply: HomeLocation.Reply) async {
        guard LocalStore.origin(saved.address) == server, SettingsServerAddress.selection() == saved else { return }
        if let moveCheck { await moveCheck.value; return }
        guard let followMove else { return }
        let check = Task {
            guard !Task.isCancelled, SettingsServerAddress.selection() == saved else { return }
            await followMove(reply)
        }
        moveCheck = check
        await check.value
        if LocalStore.origin(saved.address) == server { moveCheck = nil }
    }

    /// Returns when the live socket can open: the only wait between two tries. Nil: this phone
    /// left that server, or the caller stopped.
    func nextTry(server: URL) async -> Attempt? {
        guard LocalStore.origin(server) == self.server else { return nil }
        if let nextTryAt {
            let delay = max(0, nextTryAt - now())
            let wait = Task { _ = try? await Task.sleep(for: .seconds(delay)) }
            tryWait = wait
            await withTaskCancellationHandler { await wait.value } onCancel: { wait.cancel() }
        }
        guard !Task.isCancelled, LocalStore.origin(server) == self.server else { return nil }
        nextTryAt = nil
        tries += 1
        if state == .connected { state = .connecting }
        return Attempt(generation: generation, contact: contact, started: now(), number: tries)
    }
    /// The server answered an ordinary request of this try. Something between the phone and the
    /// server can stop the socket alone, and saved work needs only the requests.
    func reached(_ attempt: Attempt?) {
        guard let number = attempt?.number, number == tries, state == .lost else { return }
        serverAnswered?()
    }
    /// The server answered this try, and the socket is ready.
    func connected(_ attempt: Attempt?) {
        guard let number = attempt?.number, number == tries else { return }
        losses = 0; lastFailure = nil
        guard state != .connected else { return }
        state = .connected
        serverAnswered?()
    }
    /// This try failed, or its connection dropped. The next one waits 1, 2, 4, then 8 s: a phone
    /// in the foreground wants to be current again soon.
    func lost(_ error: any Error, attempt: Attempt?) {
        guard let number = attempt?.number, number == tries else { return }
        failed(error, attempt: attempt)
        lastFailure = error
        nextTryAt = now() + TimeInterval(1 << min(losses, 3))
        losses += 1
        if state != .lost { state = .lost }
    }
    /// A person asked for fresh data, or saved something. One try at once, and the waits go on from there.
    func tryNow() {
        guard nextTryAt != nil else { return }
        nextTryAt = nil
        tryWait?.cancel()
    }
    private func startTriesAgain(_ state: ServerConnectionState) {
        tries += 1; losses = 0; nextTryAt = nil; lastFailure = nil
        if self.state != state { self.state = state }
    }

    /// The phone's network path. The shell runs this while the app is on the screen.
    func watchNetwork() async {
        // Screen tests fake the path.
        guard !ConnectionTestHooks.active else { return }
        let monitor = NWPathMonitor()
        let (paths, continuation) = AsyncStream<Bool>.makeStream(bufferingPolicy: .bufferingNewest(1))
        monitor.pathUpdateHandler = { continuation.yield($0.status == .satisfied) }
        monitor.start(queue: DispatchQueue(label: "app.panels.connection"))
        defer { monitor.cancel(); continuation.finish() }
        for await available in paths { networkAvailable = available }
    }
    /// Whether iOS reports a usable network. Its return starts a new try at once.
    /// A flap keeps the outage count, so a home that is really down still gets named. Failures
    /// from a real offline spell say nothing about the home, so they do not count.
    var networkAvailable = true {
        didSet {
            guard networkAvailable != oldValue else { return }
            if networkAvailable {
                restartLiveWait()
                let lostAt = offlineSince ?? now()
                if now() - lostAt >= ServerConnectionBannerTiming.show { evidence.pause() }
                offlineSince = nil
                armDeadline()
                // The app left the screen offline, and a socket from after its return is good already.
                if !(isConnected && lostAt < returnedAt) {
                    startTriesAgain(.lost)
                    replaceSocket?()
                }
            } else {
                offlineSince = now()
                deadlineTask?.cancel(); deadlineTask = nil
            }
            settleBanner()
        }
    }
    @ObservationIgnored private var offlineSince: TimeInterval?
    /// When the app last came to the screen.
    @ObservationIgnored private var returnedAt: TimeInterval = 0
    /// When live updates stopped, or when the home came back while they were still stopped.
    @ObservationIgnored private var liveLostSince: TimeInterval?

    /// No network wins. The other reasons wait for the sustained-failure rule.
    var loss: ServerConnectionLoss? {
        if !networkAvailable { return .offline }
        guard evidence.confirmed else { return nil }
        return evidence.tunnelMissing ? .tailscaleOff : .homeUnreachable
    }
    var isCovered: Bool { loss == .tailscaleOff && evidence.isCovered }
    /// "Tell me when it's back", for this outage. The back note or a new server clears it.
    var tellWhenBack = false
    /// The banner on screen, debounced. Notes clear themselves.
    private(set) var banner: ConnectionBannerState?
    @ObservationIgnored private var pending: (goal: ConnectionBannerState?, since: TimeInterval)?
    @ObservationIgnored private var noteUntil: TimeInterval?
    /// The home answered after a return to the app took the outage's banner away. "Is back" still
    /// waits as long as a banner that leaves, so it comes when the app is on the screen.
    @ObservationIgnored private var answeredAt: TimeInterval?
    @ObservationIgnored private var bannerTask: Task<Void, Never>?

    init(server: URL, now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         tunnelUp: @escaping () -> Bool = { ConnectionTestHooks.tunnelUp ?? TailscaleTunnel.isUp() }) {
        self.server = LocalStore.origin(server)
        self.tailscaleServer = TailscaleTunnel.serves(server) || ConnectionTestHooks.active
        self.now = now
        self.tunnelUp = tunnelUp
        // Screen tests: the faked network reaches the connection in any shell, the smoke views included.
        if ConnectionTestHooks.active {
            hookObserver = NotificationCenter.default.addObserver(forName: ConnectionTestHooks.changed, object: nil, queue: .main) { [weak self] _ in
                MainActor.assumeIsolated {
                    if let available = ConnectionTestHooks.networkAvailable { self?.networkAvailable = available }
                }
            }
        }
    }
    @ObservationIgnored private var hookObserver: (any NSObjectProtocol)?
    func begin() {
        // SwiftUI can start the new run before the old run reaches its defer.
        // Do not join that run's unconfirmed failures across a foreground boundary.
        deadlineTask?.cancel(); deadlineTask = nil
        evidence.pause(); liveLostSince = nil
        generation += 1; foreground = true
        returnedAt = now(); answeredAt = nil
        startTriesAgain(.connecting)
        // A new try starts now, so an old outage says nothing about this moment. The "Tailscale
        // is off" screen waits for that try's answer.
        if evidence.confirmed, !evidence.tunnelMissing { forgetOutage() } else { evidence.carry() }
        settleBanner()
    }
    /// Ends an outage that nothing answered yet, so its banner leaves with no "is back".
    private func forgetOutage() {
        evidence = ServerConnectionEvidence()
        if banner == .homeUnreachable || banner == .tailscaleOff { banner = nil; pending = nil }
    }
    func pause() {
        generation += 1; foreground = false
        deadlineTask?.cancel(); deadlineTask = nil
        evidence.pause(); liveLostSince = nil
        settleBanner()
    }
    /// A new home starts with no outage and no banner, so it never reads as "back".
    func configure(server: URL) {
        moveCheck?.cancel(); moveCheck = nil
        pause(); self.server = LocalStore.origin(server); evidence = ServerConnectionEvidence()
        startTriesAgain(.connecting)
        tailscaleServer = TailscaleTunnel.serves(server) || ConnectionTestHooks.active; tellWhenBack = false
        bannerTask?.cancel(); bannerTask = nil; pending = nil; noteUntil = nil; answeredAt = nil; banner = nil
    }
    func attempt(server: URL) -> Attempt? {
        guard foreground, LocalStore.origin(server) == self.server else { return nil }
        return Attempt(generation: generation, contact: contact, started: now())
    }
    func answered(_ attempt: Attempt?, response: URLResponse? = nil) {
        guard let attempt, foreground, attempt.generation == generation else { return }
        if let response {
            guard let http = response as? HTTPURLResponse, !http.homeDidNotAnswer,
                  let url = response.url, LocalStore.origin(url) == server else { return }
        }
        contact += 1
        deadlineTask?.cancel(); deadlineTask = nil
        if evidence.confirmed { restartLiveWait() }
        evidence.answered()
        if tellWhenBack, loss == nil, banner == nil, answeredAt == nil { answeredAt = now() }
        settleBanner()
    }
    func failed(_ error: any Error, attempt: Attempt?) {
        guard let attempt, foreground, networkAvailable, attempt.generation == generation, attempt.contact == contact,
              let kind = ServerConnectionFailure(error) else { return }
        let missing = tailscaleServer && !tunnelUp()
        // Tailscale came back while the app was away: the home's own count starts now.
        if evidence.carried, !missing { forgetOutage() }
        evidence.fail(kind, started: attempt.started, now: now(), tunnelMissing: missing)
        armDeadline()
        settleBanner()
    }
    private func armDeadline() {
        deadlineTask?.cancel(); deadlineTask = nil
        guard foreground, networkAvailable, let deadline = evidence.deadline, !evidence.isCovered else { return }
        let generation = generation
        let delay = max(0, deadline - now())
        deadlineTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self, self.foreground, self.networkAvailable, self.generation == generation else { return }
            self.evidence.evaluate(now: self.now())
            self.deadlineTask = nil
            self.settleBanner()
        }
    }
    /// The app says whether live updates arrive. While they do not, screens keep what they have
    /// and say nothing, so a stop that lasts needs the banner.
    func liveUpdates(arriving: Bool) {
        guard foreground, arriving == (liveLostSince != nil) else { return }
        liveLostSince = arriving ? nil : now()
        settleBanner()
    }
    /// The live socket opens again a moment after the home answers, so an outage does not count.
    private func restartLiveWait() { if liveLostSince != nil { liveLostSince = now() } }

    func continueOffline() { evidence.continueOffline(); settleBanner() }

    /// The banner the current reason asks for. The Tailscale screen covers the app until
    /// Continue offline, so it has no banner before that.
    private var bannerGoal: ConnectionBannerState? {
        switch loss {
        case .offline: .offline
        case .tailscaleOff: evidence.continuedOffline ? .tailscaleOff : nil
        case .homeUnreachable: .homeUnreachable
        case nil: liveDue.map { now() >= $0 } == true ? .liveStopped : nil
        }
    }
    private var liveDue: TimeInterval? { liveLostSince.map { $0 + ServerConnectionTiming.liveDelay } }

    /// Moves the banner toward its goal once the goal has held long enough. Tests call it
    /// after moving their clock; in the app a task calls it when the wait ends.
    func settleBanner() {
        let time = now()
        if let noteUntil, time >= noteUntil, banner?.isNote == true { banner = nil; self.noteUntil = nil }
        let goal = bannerGoal
        let shown = banner?.isNote == true ? nil : banner
        var wake = noteUntil.flatMap { banner?.isNote == true ? $0 : nil }
        if goal == shown {
            pending = nil
        } else {
            if pending == nil || pending?.goal != goal { pending = (goal, time) }
            let hold = goal == nil ? ServerConnectionBannerTiming.hide
                : goal == .homeUnreachable && shown == nil ? 0 : ServerConnectionBannerTiming.show
            let due = pending!.since + hold
            if time >= due {
                pending = nil
                show(goal, after: shown, at: time)
                wake = noteUntil.flatMap { banner?.isNote == true ? $0 : nil }
            } else {
                wake = min(wake ?? due, due)
            }
        }
        if let answeredAt {
            if banner != nil || loss != nil || !tellWhenBack { self.answeredAt = nil }
            else if time >= answeredAt + ServerConnectionBannerTiming.hide {
                show(nil, after: .homeUnreachable, at: time)
                self.answeredAt = nil
                wake = noteUntil
            } else { wake = min(wake ?? .infinity, answeredAt + ServerConnectionBannerTiming.hide) }
        }
        if loss == nil, let liveDue, time < liveDue { wake = min(wake ?? liveDue, liveDue) }
        bannerTask?.cancel(); bannerTask = nil
        guard let wake else { return }
        bannerTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(max(0, wake - time))) } catch { return }
            self?.settleBanner()
        }
    }

    private func show(_ goal: ConnectionBannerState?, after shown: ConnectionBannerState?, at time: TimeInterval) {
        if let goal { banner = goal; noteUntil = nil; return }
        switch shown {
        case .offline, .tailscaleOff: banner = .backOnline
        case .homeUnreachable: banner = tellWhenBack ? .homeBack : nil
        default: banner = nil
        }
        tellWhenBack = false
        noteUntil = banner == nil ? nil : time + ServerConnectionBannerTiming.note
    }
}
