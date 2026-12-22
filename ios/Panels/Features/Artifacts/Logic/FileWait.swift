import Foundation

/// The wait for one file: nothing for a second, then the ring, and a message if the read fails.
/// After 30 seconds the message comes too, while the read goes on, so a late file still appears.
/// The web states the same rule in `FileWait.svelte`.
struct FileWait: Equatable, Sendable {
    static let ringDelay: Duration = .seconds(1)
    static let answerLimit: Duration = .seconds(30)
    /// How long a file read accepts silence from the server. It outlasts the message.
    static let readLimit: TimeInterval = 120

    /// What stands in the place of the file.
    enum Place: Equatable, Sendable {
        case ring, noAnswer, failed(reason: String?), notServed
    }

    private(set) var place: Place?
    /// Counts the loads. Each one starts the wait from the beginning.
    private(set) var load = 0
    private(set) var started = ContinuousClock.now

    mutating func start(at now: ContinuousClock.Instant = .now) {
        load += 1; started = now; place = nil
    }

    /// The time moved on. A failure already says more than the time can.
    mutating func update(at now: ContinuousClock.Instant = .now) {
        switch place {
        case nil, .ring, .noAnswer:
            let passed = started.duration(to: now)
            place = passed >= Self.answerLimit ? .noAnswer : passed >= Self.ringDelay ? .ring : nil
        case .failed, .notServed: break
        }
    }

    /// The server's refusal of the file is final. Any other failure can pass, and a connection
    /// failure has no reason of its own.
    mutating func fail(_ error: any Error) {
        if let status = (error as? APIError)?.status, (400..<500).contains(status), status != 426 { place = .notServed }
        else { place = .failed(reason: ServerReadFailure.note(error)) }
    }

    /// What VoiceOver says when the place changes.
    static func spoken(_ place: Place, name: String) -> String {
        switch place {
        case .ring: "Loading \(name)"
        case .noAnswer: "No answer yet for \(name)"
        case .failed: "\(name) did not load"
        case .notServed: "\(name) is not available"
        }
    }
}
