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
        case .liveStopped, .backOnline, .homeBack, nil: return nil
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

/// The words for an approval. The one that ends the Ticket says Finish, as on the web.
/// `ReviewWorkerManifest.isFinalApproval(at:)` holds the rule.
struct ApprovalWords {
    let ends: Bool
    var action: String { ends ? "Finish" : "Approve" }
    var saving: String { ends ? "Finishing" : "Saving approval" }
    var done: String { ends ? "Finished" : "Approved" }
    var returned: String { ends ? "Not finished" : "Not approved" }
}

/// What stands in place of the note and its buttons after a decision is saved.
struct SavedDecisionStatus: Equatable, Sendable {
    let title: String
    var detail: String?
}

/// Why a decision came back, for its card and its Ticket page.
struct ReturnedDecision: Equatable, Sendable {
    static let newerVersion = "A newer version came in. This is it."
    static let newerVersionElsewhere = "A newer version came in."
    static let decided = "The proposal was already decided."
    static let deleted = "The Ticket was deleted."
    static let notSaved = "Regular Staff couldn’t save it."

    let id: String
    let draftID: String?
    let approval: Bool
    /// The reason as the outbox saved it.
    let note: String
    private(set) var text: String
    /// The home was too old for the decision. The words leave with that home. A home too old for
    /// a file saves the same words in the note itself, and the Ticket cannot show its update.
    var homeTooOld: Bool { text == HomeNeed.message && note != Self.prefix + HomeNeed.message }
    /// One refusal of one decision.
    let attempt: String
    /// The phone stopped trying. The home refused nothing.
    let gaveUp: Bool

    init(_ saved: OutgoingStore.Summary, text: String? = nil) {
        id = saved.id; draftID = saved.draftID; note = saved.note; attempt = saved.refusalAttempt; gaveUp = saved.gaveUp
        approval = saved.kind == PendingWork.Kind.approval.rawValue
        let reason = saved.note.hasPrefix(Self.prefix) ? String(saved.note.dropFirst(Self.prefix.count)) : saved.note
        self.text = text ?? (saved.gaveUp ? Self.notSaved + " Try again."
            : Self.olderHomeRefusals.contains(reason) ? HomeNeed.message : reason.prefix(1).uppercased() + reason.dropFirst())
    }
    /// What the homes before review plans answer to an approval without a Reviewer, and to one
    /// that carries a plan. Those releases do not change, and older builds saved these words.
    private static let olderHomeRefusals = ["approval requires next_holder", unknownFields]
    private static let unknownFields = "unknown decision command fields"
    /// The line on this Ticket, or nil when an updated home sent it: Approve works again there.
    /// A home with review plans can also refuse a field of a later app, so that line stays, with
    /// words that do not name the home's age.
    func shown(on ticket: TicketDetail?) -> ReturnedDecision? {
        guard homeTooOld, let ticket, ticket.reviewerOff == nil else { return self }
        guard note.hasSuffix(Self.unknownFields) else { return nil }
        var line = self
        line.text = Self.notSaved
        return line
    }
    /// The words for a card of its own. The saved reason stays when nothing better is known, when
    /// the Ticket was deleted, and when home failed: then the decision was not too late. This
    /// card has no proposal to decide again, so it does not say "Try again."
    func reason(_ settled: String?) -> String {
        guard note != Self.deleted, let settled, !(gaveUp && settled == Self.decided) else { return gaveUp ? Self.notSaved : text }
        return settled
    }
    /// The same words on a Ticket. Nil only when they are about a home that is updated since.
    func reason(_ settled: String?, on ticket: TicketDetail?) -> String? {
        let words = reason(settled)
        return words == HomeNeed.message && homeTooOld ? shown(on: ticket)?.text : words
    }
    func title(ends: Bool) -> String { approval ? ApprovalWords(ends: ends).returned : "Not sent back" }
    private static let prefix = "Not sent · "
}

extension APIError {
    /// Home does not have the Ticket. A missing file or upload answers 404 too, with other words.
    var meansTicketDeleted: Bool { status == 404 && message == "ticket not found" }
}

/// One version of one proposal. A decision, a card and a note belong to exactly one.
struct ProposalVersion: Hashable, Sendable {
    let ticketID: String
    let field: String
    let createdAt: Double
    let proposalID: Int
    /// The note box of this version, the same one in Review and on the Ticket page.
    var draftID: String { "review:\(ticketID):\(field):\(createdAt):\(proposalID):guidance" }
    func follows(_ other: ProposalVersion) -> Bool {
        ticketID == other.ticketID && field == other.field && (createdAt, proposalID) > (other.createdAt, other.proposalID)
    }
    /// Why this version does not wait any more. `gate` is the field that the Ticket's Stage fills,
    /// and `pending` is when its waiting proposal was made. Nil while this proposal still waits,
    /// also on a Ticket that is blocked, in the backlog or with another Reviewer.
    func settledReason(gate: String?, pending: Double?) -> String? {
        guard gate == field, let pending else { return ReturnedDecision.decided }
        return pending > createdAt ? ReturnedDecision.newerVersionElsewhere : nil
    }
}

/// What a note box holds. Nil stands for an empty box, also one that was used and cleared.
struct SavedNote: Equatable, Sendable {
    let text: String
    let files: Data?
    init?(text: String?, files: Data?) {
        let files = files.flatMap { $0 == Data("[]".utf8) ? nil : $0 }
        guard files != nil || text?.contains(where: { !$0.isWhitespace }) == true else { return nil }
        self.text = text ?? ""; self.files = files
    }
}

extension OutgoingStore.Summary {
    var version: ProposalVersion? {
        guard let ticketID, let proposalField, let proposalID, let proposalCreatedAt else { return nil }
        return ProposalVersion(ticketID: ticketID, field: proposalField, createdAt: proposalCreatedAt, proposalID: proposalID)
    }
    /// A refused decision that no newer version took yet. One with a note has no end date: it
    /// ends when a version takes the note, or when the note is sent, dismissed or deleted.
    var isOpenRefusal: Bool { isDecision && refused && (draftID == nil ? note != ReturnedDecision.newerVersion : expiresAt == nil) }
    var isDecision: Bool { [PendingWork.Kind.approval.rawValue, PendingWork.Kind.sendBack.rawValue].contains(kind) }
    /// A receipt lookup comes before each submit and does not count: nothing has gone out yet.
    var canUndo: Bool { isDecision && state == PendingWork.State.waiting.rawValue && !attempted }

    /// Nil in the first moments, when the pressed button says enough, and after a refusal.
    func decisionStatus(banner: ConnectionBannerState?, now: Date, ends: Bool) -> SavedDecisionStatus? {
        guard isDecision, !refused else { return nil }
        let title = kind == PendingWork.Kind.approval.rawValue ? ApprovalWords(ends: ends).done : "Sent back"
        let wait = ConnectionWait(banner)
        guard wait != nil || now >= created.addingTimeInterval(ServerConnectionBannerTiming.show) else { return nil }
        guard state == PendingWork.State.waiting.rawValue else { return SavedDecisionStatus(title: title) }
        return SavedDecisionStatus(title: title, detail: wait?.line ?? "Sending…")
    }
}

extension [OutgoingStore.Summary] {
    /// The refused decision that this version shows: its own, or the last open one of an earlier
    /// version. A note goes only into an empty box, or into one that already holds that note.
    func returned(to version: ProposalVersion, note: (String) -> SavedNote?) -> OutgoingStore.Summary? {
        if let own = last(where: { $0.isDecision && $0.version == version }) { return own.refused ? own : nil }
        return last { saved in
            guard saved.isOpenRefusal, let earlier = saved.version, version.follows(earlier),
                  !contains(where: { later in
                      later.isDecision && !later.refused && later.sequence > saved.sequence
                          && later.ticketID == saved.ticketID && later.proposalField == saved.proposalField
                  }) else { return false }
            guard let draftID = saved.draftID else { return true }
            guard let returned = note(draftID) else { return false }
            return note(version.draftID).map { $0 == returned } ?? true
        }
    }
}
