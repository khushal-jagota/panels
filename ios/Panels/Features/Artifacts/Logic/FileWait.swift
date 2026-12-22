import Foundation

/// The wait for one file: nothing for a second, then the ring, and a message if the read fails.
/// After 30 seconds with no answer the message comes too, while the read goes on, so a late file
/// still appears. Once bytes arrive the ring stays: `readLimit` ends a read that stops.
/// The web states the same rule in `FileWait.svelte`.
struct FileWait: Equatable, Sendable {
    static let ringDelay: Duration = .seconds(1)
    static let answerLimit: Duration = .seconds(30)
    /// How long a file read accepts silence from the server. It outlasts the message.
    static let readLimit: TimeInterval = RequestLimits.extended

    /// What stands in the place of the file.
    enum Place: Equatable, Sendable {
        case ring, noAnswer, failed(reason: String?), notServed
        /// It did not load, and the connection banner says why. See `shown`.
        case lost
    }

    private(set) var place: Place?
    /// Counts the loads. Each one starts the wait from the beginning.
    private(set) var load = 0
    private(set) var started = ContinuousClock.now
    /// Changes when the file must be read again. A view reads the file in a task with this id.
    private(set) var read = 0
    private var answered = false
    private var connectionReturned = false

    mutating func start(at now: ContinuousClock.Instant = .now) {
        load += 1; started = now; place = nil; answered = false; connectionReturned = false
    }

    mutating func readAgain() { read += 1 }

    /// The first bytes of this load are in, so "No answer yet" is not true.
    mutating func answer(load: Int) {
        guard load == self.load else { return }
        answered = true
        if place == .noAnswer { place = .ring }
    }

    /// The connection or the app came back. A read that has no message goes on, so no download
    /// starts again from zero. If it fails later, the failure is old and the file is read once more.
    mutating func returned() {
        connectionReturned = true
        switch place {
        case nil, .ring: break
        case .noAnswer, .failed, .notServed, .lost: read += 1
        }
    }

    /// The time moved on. A failure already says more than the time can.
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

    /// What a place shows while the connection banner explains a loss. The file loads by itself
    /// when the connection returns, so it has no reason and no button. A `quiet` place, inside
    /// other text, shows nothing.
    static func shown(_ place: Place?, duringLoss: Bool, quiet: Bool) -> Place? {
        guard duringLoss else { return place }
        if quiet { return nil }
        switch place {
        case .failed, .noAnswer: return .lost
        case nil, .ring, .notServed, .lost: return place
        }
    }

    /// What VoiceOver says when the place changes.
    static func spoken(_ place: Place, name: String) -> String {
        switch place {
        case .ring: "Loading \(name)"
        case .noAnswer: "No answer yet for \(name)"
        case .failed, .lost: "\(name) did not load"
        case .notServed: "\(name) is not available"
        }
    }
}
