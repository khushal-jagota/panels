import Foundation

/// Why saved work waits. It comes from the banner on screen, so a line that names the reason
/// shows and leaves with that banner.
enum ConnectionWait: Equatable, Sendable {
    case network, tailscale, home

    init?(_ banner: ConnectionBannerState?) {
        switch banner {
        case .offline: self = .network
        case .tailscaleOff: self = .tailscale
        case .homeUnreachable: self = .home
        case .backOnline, .homeBack, nil: return nil
        }
    }
    /// The end of a sentence: "Your approval goes when you’re back."
    var ending: String {
        switch self {
        case .network: "when you’re back"
        case .tailscale: "when it’s back on"
        case .home: "when it’s back"
        }
    }
    /// The same reason on its own, below the thing that waits.
    var line: String { self == .network ? "Goes when you’re back online" : "Goes \(ending)" }
}

extension ServerConnection {
    /// The reason is gone and its banner stays for its last moment. Saved work goes out in this
    /// time, and the words on screen must not count it down.
    var bannerLingers: Bool { loss == nil && ConnectionWait(banner) != nil }
}

/// The decisions on this phone that have not gone yet, in words.
struct WaitingDecisions: Equatable, Sendable {
    var approvals = 0
    var notes = 0
    /// A message, an answer or a recording waits too. The banner then keeps its own sentence.
    var messagesWait = false

    init() {}
    init(kinds: [String]) {
        for kind in kinds {
            switch PendingWork.Kind(rawValue: kind) {
            case .approval: approvals += 1
            case .sendBack: notes += 1
            case .message, .askAnswer, .voice: messagesWait = true
            case .markRead, nil: break
            }
        }
    }
    private var count: Int { approvals + notes }
    private var subject: String? {
        switch count {
        case 0: nil
        case 1: approvals == 1 ? "Your approval" : "Your note"
        default: "\(count) decisions"
        }
    }
    /// "3 decisions go when you’re back." Nil when no decision waits.
    func goes(_ wait: ConnectionWait) -> String? {
        subject.map { "\($0) \(count == 1 ? "goes" : "go") \(wait.ending)." }
    }
    /// "Your approval is saved. It goes when it’s back on." Nil when no decision waits.
    func saved(_ wait: ConnectionWait) -> String? {
        subject.map { "\($0) \(count == 1 ? "is saved. It goes" : "are saved. They go") \(wait.ending)." }
    }
}

/// What stands in place of the note and its buttons after a decision is saved.
struct SavedDecisionStatus: Equatable, Sendable {
    let title: String
    var detail: String?
}

/// Why a decision came back, for its card and its Ticket page.
struct ReturnedDecision: Equatable, Sendable {
    let approval: Bool
    /// The proposal on screen came after the one that the decision was for.
    let newerVersion: Bool
    private let couldNotSave: Bool
    /// The reason as the outbox saved it.
    let note: String
    /// One refusal of one decision.
    let attempt: String

    init(_ saved: OutgoingStore.Summary, newerVersion: Bool) {
        approval = saved.kind == PendingWork.Kind.approval.rawValue
        self.newerVersion = newerVersion
        couldNotSave = saved.unsettledAttempts >= Outbox.unsettledAttemptBound
        note = saved.note
        attempt = saved.refusalAttempt
    }
    var title: String { approval ? "Not approved" : "Not sent back" }
    var text: String {
        if newerVersion { return "A newer version came in. This is it." }
        if couldNotSave { return "Regular Staff couldn’t save it. Try again." }
        let reason = note.hasPrefix(Self.prefix) ? String(note.dropFirst(Self.prefix.count)) : note
        return reason.prefix(1).uppercased() + reason.dropFirst()
    }
    private static let prefix = "Not sent · "
}

extension OutgoingStore.Summary {
    var isDecision: Bool { [PendingWork.Kind.approval.rawValue, PendingWork.Kind.sendBack.rawValue].contains(kind) }
    /// A receipt lookup comes before each submit and does not count: nothing has gone out yet.
    var canUndo: Bool { isDecision && state == PendingWork.State.waiting.rawValue && !attempted }

    /// Nil in the first moments, when the pressed button says enough, and after a refusal.
    func decisionStatus(banner: ConnectionBannerState?, now: Date) -> SavedDecisionStatus? {
        guard isDecision, !refused else { return nil }
        let title = kind == PendingWork.Kind.approval.rawValue ? "Approved" : "Sent back"
        let wait = ConnectionWait(banner)
        guard wait != nil || now >= created.addingTimeInterval(ServerConnectionBannerTiming.show) else { return nil }
        guard state == PendingWork.State.waiting.rawValue else { return SavedDecisionStatus(title: title) }
        return SavedDecisionStatus(title: title, detail: wait?.line ?? "Sending…")
    }
}

extension [OutgoingStore.Summary] {
    /// The last decision on this stage of the Ticket, for the proposal on screen or one before
    /// it. A later decision always answers for an earlier one.
    func lastDecision(ticketID: String, field: String, through created: Double) -> OutgoingStore.Summary? {
        filter { $0.isDecision && $0.ticketID == ticketID && $0.proposalField == field && ($0.proposalCreatedAt ?? .infinity) <= created }
            .max { $0.sequence < $1.sequence }
    }
    func returnedDecision(ticketID: String, field: String, created: Double) -> ReturnedDecision? {
        guard let last = lastDecision(ticketID: ticketID, field: field, through: created), last.refused else { return nil }
        return ReturnedDecision(last, newerVersion: (last.proposalCreatedAt ?? created) < created)
    }
}
