import Foundation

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
    var ending: String {
        switch self {
        case .network: "when you’re back"
        case .tailscale: "when it’s back on"
        case .home: "when it’s back"
        }
    }
    var line: String { self == .network ? "Goes when you’re back online" : "Goes \(ending)" }
}

extension ServerConnection {
    /// The reason is gone and its banner stays for its last moment. Saved work goes out in this
    /// time, and the words on screen must not count it down.
    var bannerLingers: Bool { loss == nil && ConnectionWait(banner) != nil }
}

struct WaitingDecisions: Equatable, Sendable {
    var approvals = 0
    var notes = 0
    var messagesWait = false
    var replies = 0
    /// Messages to The Boss from the bottom of Review.
    var messages = 0
    var answers = 0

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
    func goes(_ wait: ConnectionWait) -> String? {
        let sent = replies + messages + answers
        if sent + count == 1 {
            let one = replies == 1 ? "Your reply" : messages == 1 ? "Your message" : answers == 1 ? "Your answer" : subject ?? ""
            return "\(one) goes \(wait.ending)."
        }
        let parts = [sent == 0 ? nil : "\(sent) message\(sent == 1 ? "" : "s")", count == 0 ? nil : "\(count) decision\(count == 1 ? "" : "s")"].compactMap { $0 }
        return parts.isEmpty ? nil : "\(parts.joined(separator: " and ")) go \(wait.ending)."
    }
    func saved(_ wait: ConnectionWait) -> String? {
        subject.map { "\($0) \(count == 1 ? "is saved. It goes" : "are saved. They go") \(wait.ending)." }
    }
}

/// The approval that ends the Ticket says Finish, as on the web.
/// `ReviewWorkerManifest.isFinalApproval(at:)` holds the rule.
struct ApprovalWords {
    let ends: Bool
    var action: String { ends ? "Finish" : "Approve" }
    var saving: String { ends ? "Finishing" : "Saving approval" }
    var done: String { ends ? "Finished" : "Approved" }
    var returned: String { ends ? "Not finished" : "Not approved" }
}

struct SavedDecisionStatus: Equatable, Sendable {
    let title: String
    var detail: String?
}

struct ReturnedDecision: Equatable, Sendable {
    static let newerVersion = "A newer version came in. This is it."
    static let newerVersionElsewhere = "A newer version came in."
    static let decided = "The proposal was already decided."
    static let deleted = "The task was deleted."
    private static let legacyDeleted = ["The Ticket was deleted.", "The Worker was deleted."]
    static let notSaved = "Regular Staff couldn’t save it."

    let id: String
    let draftID: String?
    let approval: Bool
    let note: String
    private(set) var text: String
    /// The words of a home too old for the decision leave with that home. A home too old for a
    /// file saves the same words in the note itself, and the Ticket cannot show its update.
    var homeTooOld: Bool { text == HomeNeed.message && note != Self.prefix + HomeNeed.message }
    let attempt: String
    let gaveUp: Bool

    init(_ saved: OutgoingStore.Summary, text: String? = nil) {
        id = saved.id; draftID = saved.draftID; note = saved.note; attempt = saved.refusalAttempt; gaveUp = saved.gaveUp
        approval = saved.kind == PendingWork.Kind.approval.rawValue
        let rawReason = saved.note.hasPrefix(Self.prefix) ? String(saved.note.dropFirst(Self.prefix.count)) : saved.note
        let reason = Self.legacyDeleted.contains(rawReason) ? Self.deleted : rawReason
        self.text = text ?? (saved.gaveUp ? Self.notSaved + " Try again."
            : Self.olderHomeRefusals.contains(reason.prefix(1).lowercased() + reason.dropFirst()) ? HomeNeed.message : reason.prefix(1).uppercased() + reason.dropFirst())
    }
    /// What the homes before review plans answer to an approval without a Reviewer, and to one
    /// that carries a plan. Those releases do not change, and older builds saved these words.
    private static let olderHomeRefusals = ["approval requires next_holder", unknownFields]
    private static let unknownFields = "unknown decision command fields"
    /// A home with review plans can also refuse a field of a later app, so that line stays, with
    /// words that do not name the home's age.
    func shown(on ticket: TicketDetail?) -> ReturnedDecision? {
        guard homeTooOld, let ticket, ticket.reviewerOff == nil else { return self }
        guard note.lowercased().hasSuffix(Self.unknownFields) else { return nil }
        var line = self
        line.text = Self.notSaved
        return line
    }
    /// The saved reason stays when the Ticket was deleted or home failed, because then the
    /// decision was not too late. This card has no proposal to decide again, so it does not say
    /// "Try again."
    func reason(_ settled: String?) -> String {
        guard note != Self.deleted, !Self.legacyDeleted.contains(note), let settled, !(gaveUp && settled == Self.decided) else { return gaveUp ? Self.notSaved : text }
        return settled
    }
    func reason(_ settled: String?, on ticket: TicketDetail?) -> String? {
        let words = reason(settled)
        return words == HomeNeed.message && homeTooOld ? shown(on: ticket)?.text : words
    }
    func title(ends: Bool) -> String { approval ? ApprovalWords(ends: ends).returned : "Not sent back" }
    private static let prefix = "Not sent. "
}

extension APIError {
    /// Home does not have the Ticket. A missing file or upload answers 404 too, with other words.
    var meansTicketDeleted: Bool { status == 404 && message == "ticket not found" }
}

struct ProposalVersion: Hashable, Sendable {
    let ticketID: String
    let field: String
    let createdAt: Double
    let proposalID: Int
    var draftID: String { "review:\(ticketID):\(field):\(createdAt):\(proposalID):guidance" }
    func follows(_ other: ProposalVersion) -> Bool {
        ticketID == other.ticketID && field == other.field && (createdAt, proposalID) > (other.createdAt, other.proposalID)
    }
    func settledReason(gate: String?, pending: Double?) -> String? {
        guard gate == field, let pending else { return ReturnedDecision.decided }
        return pending > createdAt ? ReturnedDecision.newerVersionElsewhere : nil
    }
}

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
    /// A refused decision with a note has no end date: it ends when a version takes the note, or
    /// when the note is sent, dismissed or deleted.
    var isOpenRefusal: Bool { isDecision && refused && (draftID == nil ? note != ReturnedDecision.newerVersion : expiresAt == nil) }
    var isDecision: Bool { [PendingWork.Kind.approval.rawValue, PendingWork.Kind.sendBack.rawValue].contains(kind) }
    /// A receipt lookup comes before each submit and does not count: nothing has gone out yet.
    var canUndo: Bool { isDecision && state == PendingWork.State.waiting.rawValue && !attempted }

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
    /// A note goes only into an empty box, or into one that already holds that note.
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
