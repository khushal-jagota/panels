import Foundation
import Observation

/// Admission rules for a complete outage. A single slow or failed read stays quiet.
enum ServerConnectionTiming {
    static let unreachableDelay: TimeInterval = 8
    static let uncertainDelay: TimeInterval = 45
}

struct ServerConnectionEvidence {
    enum Failure { case unreachable, uncertain }
    private(set) var firstFailure: TimeInterval?
    private(set) var firstAttempt: TimeInterval?
    private(set) var failures = 0
    private(set) var unreachableFailures = 0
    private(set) var confirmed = false
    private(set) var continuedOffline = false
    /// Only the "Tailscale is off" screen covers the app, and Continue offline puts it away.
    var isCovered: Bool { confirmed && !continuedOffline }

    mutating func fail(_ kind: Failure, started: TimeInterval, now: TimeInterval) {
        if firstFailure == nil { firstFailure = now; firstAttempt = started }
        failures += 1
        if case .unreachable = kind { unreachableFailures += 1 }
        evaluate(now: now)
    }
    mutating func evaluate(now: TimeInterval) {
        if unreachableFailures >= 2, let firstFailure, now - firstFailure >= ServerConnectionTiming.unreachableDelay {
            confirmed = true
        } else if failures >= 3, let firstAttempt, now - firstAttempt >= ServerConnectionTiming.uncertainDelay {
            confirmed = true
        }
    }
    var deadline: TimeInterval? {
        guard !confirmed else { return nil }
        if unreachableFailures >= 2, let firstFailure { return firstFailure + ServerConnectionTiming.unreachableDelay }
        if failures >= 3, let firstAttempt { return firstAttempt + ServerConnectionTiming.uncertainDelay }
        return nil
    }
    mutating func answered() { self = Self() }
    mutating func continueOffline() { if confirmed { continuedOffline = true } }
    mutating func pause() { if !confirmed { self = Self() } }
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
        server.host?.lowercased().hasSuffix(".ts.net") == true
    }
}

/// One connection admission owner per configured server. Contacts from unrelated,
/// superseded, or background requests cannot change the current presentation.
@MainActor @Observable final class ServerConnection {
    struct Attempt: Sendable {
        let generation: Int
        let contact: Int
        let started: TimeInterval
    }
    private var server: String
    /// Whether the server is a Tailscale address, and the phone had no Tailscale address
    /// at the last failure. Every failure looks again, and contact clears it.
    private var tunnelMissing = false
    private var tailscaleServer: Bool
    private var generation = 0
    private var contact = 0
    private var foreground = false
    private var evidence = ServerConnectionEvidence()
    @ObservationIgnored private var deadlineTask: Task<Void, Never>?
    @ObservationIgnored private let now: () -> TimeInterval
    @ObservationIgnored private let tunnelUp: () -> Bool
    /// The outbox's network path, which the shell passes in while the app is in the foreground.
    /// Failures without a network say nothing about the home, so a change starts afresh.
    var networkAvailable = true {
        didSet {
            guard networkAvailable != oldValue else { return }
            deadlineTask?.cancel(); deadlineTask = nil
            evidence = ServerConnectionEvidence(); tunnelMissing = false
        }
    }

    /// No network wins at once. The other reasons wait for the sustained-failure rule.
    var loss: ServerConnectionLoss? {
        if !networkAvailable { return .offline }
        guard evidence.confirmed else { return nil }
        return tunnelMissing ? .tailscaleOff : .homeUnreachable
    }
    var isCovered: Bool { loss == .tailscaleOff && evidence.isCovered }
    /// "Tell me when it's back", for this outage. Contact or a new server clears it.
    var tellWhenBack = false

    init(server: URL, now: @escaping () -> TimeInterval = { ProcessInfo.processInfo.systemUptime },
         tunnelUp: @escaping () -> Bool = TailscaleTunnel.isUp) {
        self.server = LocalStore.server(server)
        self.tailscaleServer = TailscaleTunnel.serves(server)
        self.now = now
        self.tunnelUp = tunnelUp
    }
    func begin() {
        // SwiftUI can start the new run before the old run reaches its defer.
        // Do not join that run's unconfirmed failures across a foreground boundary.
        deadlineTask?.cancel(); deadlineTask = nil
        evidence.pause()
        generation += 1; foreground = true
    }
    func pause() {
        generation += 1; foreground = false
        deadlineTask?.cancel(); deadlineTask = nil
        evidence.pause()
    }
    func configure(server: URL) {
        pause(); self.server = LocalStore.server(server); evidence = ServerConnectionEvidence()
        tailscaleServer = TailscaleTunnel.serves(server); tunnelMissing = false; tellWhenBack = false
    }
    func attempt(server: URL) -> Attempt? {
        guard foreground, LocalStore.server(server) == self.server else { return nil }
        return Attempt(generation: generation, contact: contact, started: now())
    }
    func answered(_ attempt: Attempt?, response: URLResponse? = nil) {
        guard let attempt, foreground, attempt.generation == generation else { return }
        if let response {
            guard response is HTTPURLResponse, let url = response.url, LocalStore.server(url) == server else { return }
        }
        contact += 1
        deadlineTask?.cancel(); deadlineTask = nil
        evidence.answered()
        tunnelMissing = false; tellWhenBack = false
    }
    func failed(_ error: any Error, attempt: Attempt?) {
        guard let attempt, foreground, attempt.generation == generation, attempt.contact == contact,
              let kind = Self.failure(error) else { return }
        tunnelMissing = tailscaleServer && !tunnelUp()
        evidence.fail(kind, started: attempt.started, now: now())
        deadlineTask?.cancel(); deadlineTask = nil
        guard let deadline = evidence.deadline, !evidence.isCovered else { return }
        let generation = generation
        let delay = max(0, deadline - now())
        deadlineTask = Task { [weak self] in
            do { try await Task.sleep(for: .seconds(delay)) } catch { return }
            guard let self, self.foreground, self.generation == generation else { return }
            self.evidence.evaluate(now: self.now())
            self.deadlineTask = nil
        }
    }
    func continueOffline() { evidence.continueOffline() }

    nonisolated static func failure(_ error: any Error) -> ServerConnectionEvidence.Failure? {
        let error = error as NSError
        guard error.domain == NSURLErrorDomain else { return nil }
        switch URLError.Code(rawValue: error.code) {
        case .cannotFindHost, .dnsLookupFailed, .cannotConnectToHost, .notConnectedToInternet,
             .dataNotAllowed, .internationalRoamingOff: return .unreachable
        case .timedOut, .networkConnectionLost: return .uncertain
        default: return nil
        }
    }
}
