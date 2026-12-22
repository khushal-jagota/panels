import Foundation

/// Once bytes arrive the ring stays, and `readLimit` ends a read that stops. The web states the
/// same wait rule in `FileWait.svelte`.
struct FileWait: Equatable, Sendable {
    static let ringDelay: Duration = .seconds(1)
    static let answerLimit: Duration = .seconds(30)
    /// The read limit outlasts the message.
    static let readLimit: TimeInterval = RequestLimits.extended

    enum Place: Equatable, Sendable {
        case ring, noAnswer, failed(reason: String?), notServed
        case lost
    }

    private(set) var place: Place?
    private(set) var load = 0
    private(set) var started = ContinuousClock.now
    private(set) var read = 0
    private var answered = false
    private var connectionReturned = false

    mutating func start(at now: ContinuousClock.Instant = .now) {
        load += 1; started = now; place = nil; answered = false; connectionReturned = false
    }

    mutating func readAgain() { read += 1 }

    mutating func answer(load: Int) {
        guard load == self.load else { return }
        answered = true
        if place == .noAnswer { place = .ring }
    }

    /// When the connection returns, a read that has no message goes on, so no download starts
    /// again from zero. If it fails later, the failure is old and the file is read once more.
    mutating func returned() {
        connectionReturned = true
        switch place {
        case nil, .ring: break
        case .noAnswer, .failed, .notServed, .lost: read += 1
        }
    }

    mutating func update(at now: ContinuousClock.Instant = .now) {
        switch place {
        case nil, .ring, .noAnswer:
            let passed = started.duration(to: now)
            place = passed >= Self.answerLimit && !answered ? .noAnswer : passed >= Self.ringDelay ? .ring : nil
        case .failed, .notServed, .lost: break
        }
    }

    /// The server's refusal of the file is final. Any other failure can pass, and a connection
    /// failure has no reason of its own. True if the failure is older than the return of the
    /// connection: the file is then read again and no message shows.
    @discardableResult mutating func fail(_ error: any Error) -> Bool {
        if let status = (error as? APIError)?.status, (400..<500).contains(status), status != 426 { place = .notServed }
        else if connectionReturned { connectionReturned = false; read += 1; return true }
        else { place = .failed(reason: ServerReadFailure.note(error)) }
        return false
    }

    static func shown(_ place: Place?, duringLoss: Bool, quiet: Bool) -> Place? {
        guard duringLoss else { return place }
        if quiet { return nil }
        switch place {
        case .failed, .noAnswer: return .lost
        case nil, .ring, .notServed, .lost: return place
        }
    }

    static func spoken(_ place: Place, name: String) -> String {
        switch place {
        case .ring: "Loading \(name)"
        case .noAnswer: "No answer yet for \(name)"
        case .failed, .lost: "\(name) did not load"
        case .notServed: "\(name) is not available"
        }
    }
}
