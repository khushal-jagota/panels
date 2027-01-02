import Foundation

/// Decode without convertFromSnakeCase so conversation ID keys such as c_... stay intact.
struct ReviewSkipWireMarks: Codable, Equatable, Sendable {
    struct Proposal: Codable, Equatable, Sendable {
        let identity: String
        let order: [Double]

        func later(than other: Proposal) -> Bool {
            guard order.count == 2, other.order.count == 2 else { return false }
            return order[0] > other.order[0] || (order[0] == other.order[0] && order[1] > other.order[1])
        }
    }

    var proposal: Proposal?
    var messages: [String: Int?]
    var asks: [String: Double]

    private enum CodingKeys: String, CodingKey { case proposal, messages, asks }

    init(proposal: Proposal? = nil, messages: [String: Int?] = [:], asks: [String: Double] = [:]) {
        self.proposal = proposal
        self.messages = messages
        self.asks = asks
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        proposal = try c.decodeIfPresent(Proposal.self, forKey: .proposal)
        messages = try c.decodeIfPresent([String: Int?].self, forKey: .messages) ?? [:]
        asks = try c.decodeIfPresent([String: Double].self, forKey: .asks) ?? [:]
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        if let proposal { try c.encode(proposal, forKey: .proposal) } else { try c.encodeNil(forKey: .proposal) }
        try c.encode(messages, forKey: .messages)
        try c.encode(asks, forKey: .asks)
    }

    private static func laterSequence(_ left: Int?, _ right: Int?) -> Bool {
        guard let left else { return false }
        return right.map { left > $0 } ?? true
    }

    func merged(_ other: ReviewSkipWireMarks) -> ReviewSkipWireMarks {
        var next = self
        for (conversation, sequence) in other.messages {
            if let held = next.messages[conversation], !Self.laterSequence(sequence, held) { continue }
            next.messages[conversation] = sequence
        }
        for (conversation, raised) in other.asks {
            next.asks[conversation] = max(raised, next.asks[conversation] ?? raised)
        }
        if let theirs = other.proposal,
           next.proposal.map({ theirs.later(than: $0) || (!$0.later(than: theirs) && theirs.identity > $0.identity) }) ?? true {
            next.proposal = theirs
        }
        return next
    }

    func covers(_ item: ReviewItem) -> Bool {
        let part = item.effectiveSkipMark
        if let now = part.proposal {
            guard let held = proposal else { return false }
            return now.identity == held.identity || !now.later(than: held)
        }
        if let (conversation, sequence) = part.messages.first {
            guard let held = messages[conversation] else { return false }
            return !Self.laterSequence(sequence, held)
        }
        if let (conversation, raised) = part.asks.first {
            guard let held = asks[conversation] else { return false }
            return raised <= held
        }
        return false
    }
}

/// Preserves arbitrary JSON so `pending_ask` can decode via `APIClient.decoder()` while the
/// enclosing `ReviewQueueResponse` decodes with plain `JSONDecoder()` to preserve dictionary keys.
private enum RawJSONValue: Codable {
    case null
    case bool(Bool)
    case int(Int64)
    case double(Double)
    case string(String)
    case array([RawJSONValue])
    case object([String: RawJSONValue])

    init(from decoder: Decoder) throws {
        let single = try decoder.singleValueContainer()
        if single.decodeNil() { self = .null }
        else if let value = try? single.decode(Bool.self) { self = .bool(value) }
        else if let value = try? single.decode(Int64.self) { self = .int(value) }
        else if let value = try? single.decode(Double.self) { self = .double(value) }
        else if let value = try? single.decode(String.self) { self = .string(value) }
        else if let value = try? single.decode([RawJSONValue].self) { self = .array(value) }
        else if let value = try? single.decode([String: RawJSONValue].self) { self = .object(value) }
        else { self = .null }
    }

    func encode(to encoder: Encoder) throws {
        var single = encoder.singleValueContainer()
        switch self {
        case .null: try single.encodeNil()
        case .bool(let value): try single.encode(value)
        case .int(let value): try single.encode(value)
        case .double(let value): try single.encode(value)
        case .string(let value): try single.encode(value)
        case .array(let value): try single.encode(value)
        case .object(let value): try single.encode(value)
        }
    }
}

// MARK: Server-owned Review queue wire contract (GET /api/review/queue)

struct ReviewQueueCounts: Codable, Equatable, Sendable {
    let newEntries: Int
    let skippedEntries: Int
    let newCards: Int
    let skippedCards: Int

    private enum CodingKeys: String, CodingKey {
        case newEntries = "new_entries"
        case skippedEntries = "skipped_entries"
        case newCards = "new_cards"
        case skippedCards = "skipped_cards"
    }
}

/// The entry supplies the heading and destination once for every card on the page.
struct ReviewQueueEntry: Decodable, Equatable, Sendable {
    let cards: [ReviewItem]
    private(set) var needsHomeUpdate = false

    private enum Keys: String, CodingKey {
        case id, kind, title, recap, cards, identity, sequence, field, skipped
        case ownerKind = "owner_kind", ownerID = "owner_id", conversation = "conversation_id", address = "address_id"
        case waitingSince = "waiting_since", proposalID = "proposal_id", skipMark = "skip_mark"
        case requestID = "request_id", ask = "pending_ask", alsoWaiting = "also_waiting"
    }

    init(from decoder: Decoder) throws {
        let entry = try decoder.container(keyedBy: Keys.self)
        guard entry.contains(.cards) else {
            // A waiting entry from an older home cannot be shown as an empty page.
            needsHomeUpdate = true
            cards = []
            return
        }
        let ticket = try entry.decode(String.self, forKey: .kind) == "ticket"
        let ownerKind = ticket ? "ticket" : try entry.decode(String.self, forKey: .ownerKind)
        let ownerID = try entry.decode(String.self, forKey: ticket ? .id : .ownerID)
        let title = ownerKind == "chief" ? "The Boss" : try entry.decode(String.self, forKey: .title)
        let recap = try entry.decode(String.self, forKey: .recap)
        var list = try entry.nestedUnkeyedContainer(forKey: .cards)
        var result: [ReviewItem] = []
        while !list.isAtEnd {
            let card = try list.nestedContainer(keyedBy: Keys.self)
            let kind = try card.decode(String.self, forKey: .kind)
            guard ["message", "proposal", "ask"].contains(kind) else { continue }
            let proposal = kind == "proposal"
            var item = ReviewItem(reviewItemType: kind, ticketId: proposal ? ownerID : "",
                field: proposal ? try card.decode(String.self, forKey: .field) : "", title: title,
                waitingSince: try card.decode(Double.self, forKey: .waitingSince),
                proposalID: try card.decodeIfPresent(Int.self, forKey: .proposalID),
                conversationId: proposal ? nil : try card.decode(String.self, forKey: .conversation),
                ownerKind: ownerKind, ownerId: ownerID, serverSkipped: try card.decode(Bool.self, forKey: .skipped))
            item.cardIdentity = try card.decode(String.self, forKey: .identity)
            item.skipMark = try card.decode(ReviewSkipWireMarks.self, forKey: .skipMark)
            item.proposalIdentity = item.skipMark?.proposal?.identity
            item.recap = recap
            item.addressId = try card.decodeIfPresent(String.self, forKey: .address)
            if item.isMessage {
                item.latestOwnerMessageSequence = try card.decode(Int.self, forKey: .sequence)
            } else if item.isAsk {
                item.requestID = try card.decodeIfPresent(String.self, forKey: .requestID)
                item.alsoWaiting = try card.decodeIfPresent([String].self, forKey: .alsoWaiting) ?? []
                if let raw = try card.decodeIfPresent(RawJSONValue.self, forKey: .ask) {
                    let ask = try? APIClient.decoder().decode(ViewPendingAsk.self, from: JSONEncoder().encode(raw))
                    item.pendingAsk = ask?.state
                    item.keyRequest = ask?.keyRequest
                    item.unknownCard = ask?.unknownCard
                }
            }
            result.append(item)
        }
        var oldest: [String: Int] = [:]
        for card in result {
            guard let id = card.conversationId, let sequence = card.messageSequence else { continue }
            oldest[id] = min(oldest[id] ?? sequence, sequence)
        }
        for i in result.indices {
            guard let id = result[i].conversationId, result[i].isMessage else { continue }
            result[i].hasOlderMessage = oldest[id] != result[i].messageSequence
        }
        cards = result
    }
}

struct ReviewQueueResponse: Decodable, Equatable, Sendable {
    let available: Bool
    let installationId: String?
    /// An older home sends none.
    let scope: String?
    let counts: ReviewQueueCounts?
    let entries: [ReviewQueueEntry]
    /// Claims of self-improving staff. Only the web can answer them.
    struct Claims: Decodable, Equatable, Sendable { let claims: Int }
    var claims: Claims? = nil

    private enum CodingKeys: String, CodingKey {
        case available
        case installationId = "installation_id"
        case scope, counts, entries, claims
    }

    /// Use plain JSONDecoder so conversation ID dictionary keys inside skip_mark stay intact.
    static func decode(_ data: Data) throws -> ReviewQueueResponse {
        try JSONDecoder().decode(ReviewQueueResponse.self, from: data)
    }

    var unavailableReason: String? {
        if entries.contains(where: \.needsHomeUpdate) { return "Update the home to use Review on this iPhone." }
        return available ? nil : "Review can’t load right now."
    }

    /// Return nil for an unavailable queue so the phone does not falsely show All clear.
    func reviewResponse(current: Bool) -> ReviewResponse? {
        guard unavailableReason == nil else { return nil }
        let items = entries.flatMap(\.cards)
        let ticketsWithOtherParts = Set(items.filter { !$0.isProposal }.compactMap(\.owningTicketID))
        return ReviewResponse(items: items,
                              ticketsWithMessagesOrAsk: ticketsWithOtherParts,
                              installationId: installationId, scope: scope, current: current,
                              entryTotal: (counts?.newEntries ?? 0) + (counts?.skippedEntries ?? 0),
                              claims: claims?.claims ?? 0)
    }

}

enum ReviewResources {
    static let queue = ResourceRegistration<ReviewQueueResponse>(key: "/api/review/queue", decode: ReviewQueueResponse.decode)
}

struct ReviewResponse: Equatable, Sendable {
    let items: [ReviewItem]
    /// Ticket IDs that also hold an unread message or an ask, so deciding their proposal alone
    /// does not clear the Ticket entry from the Review badge.
    var ticketsWithMessagesOrAsk: Set<String> = []
    var installationId: String? = nil
    /// The server's lasting name. Offline skips are stored under it, or under `installationId` without it.
    var scope: String? = nil
    var current = false
    var entryTotal = 0
    var claims = 0

    func reviewBadge(count: Int, pendingDecisionTickets: Set<String>) -> Int {
        max(0, count - pendingDecisionTickets.subtracting(ticketsWithMessagesOrAsk).count)
    }
}

struct ReviewItem: Identifiable, Equatable, Sendable {
    let reviewItemType: String
    var ticketId: String = ""
    var field: String = ""
    let title: String
    let waitingSince: Double
    let proposalID: Int?
    var conversationId: String? = nil
    var addressId: String? = nil
    var ownerKind: String? = nil
    var ownerId: String? = nil
    var recap: String? = nil
    var ownerReadThroughSequence = 0
    var addressCurrent = true
    var latestOwnerMessageSequence: Int? = nil
    var hasOlderMessage = false
    var cardIdentity: String?
    var requestID: String?
    var alsoWaiting: [String] = []
    var messageSequence: Int? { isMessage && cardIdentity != nil ? latestOwnerMessageSequence : nil }
    var pendingAsk: ReviewAskState? = nil
    /// The pending key request outlives its turn, so the ask card draws it from here, not from
    /// the conversation read.
    var keyRequest: ConversationBody? = nil
    /// A connection card of a type that this app does not know.
    var unknownCard: ConversationBody? = nil
    var serverSkipped = false
    var skipMark: ReviewSkipWireMarks? = nil
    /// Must match the server's canonical identity: JSON.stringify of ticket ID, field, proposal
    /// field, creation time and proposal ID.
    var proposalIdentity: String? = nil

    var isProposal: Bool { reviewItemType == "proposal" }
    var isMessage: Bool { reviewItemType == "message" }
    static let returnedType = "returned"
    /// The answer to a connection request that closed before. `field` is the ID of the saved answer.
    static let lateAnswerType = "late_answer"
    var isReturned: Bool { [Self.returnedType, Self.lateAnswerType].contains(reviewItemType) }
    func unreadRunIsCovered(through: Int) -> Bool {
        guard let latestOwnerMessageSequence else { return false }
        return through > ownerReadThroughSequence && through >= latestOwnerMessageSequence
    }
    var isAsk: Bool { reviewItemType == "ask" }
    /// An ask with no recorded time sorts last under this time.
    static let unknownAskTime: Double = 9_007_199_254_740_991
    var id: String {
        if let cardIdentity { return cardIdentity }
        return switch reviewItemType {
        // The time is the first unread message's, so it changes when that message is read elsewhere.
        case "message": "message:\(conversationId ?? "")"
        // Two asks of one conversation can share their second. The skip mark names the request, as on the web.
        case "ask": "ask:\(conversationId ?? ""):\(waitingSince):\(skipMark?.asks.keys.first ?? "")"
        case Self.lateAnswerType: "late_answer:\(field)"
        case Self.returnedType: "returned:\(ticketId):\(field):\(waitingSince):\(proposalID ?? 0)"
        default: "\(ticketId):\(field):\(waitingSince)" + (proposalID.map { ":proposal:\($0)" } ?? "")
        }
    }
    var effectiveSkipMark: ReviewSkipWireMarks {
        if let skipMark { return skipMark }
        switch reviewItemType {
        case "message":
            return ReviewSkipWireMarks(messages: [conversationId ?? "": latestOwnerMessageSequence])
        case "ask":
            return ReviewSkipWireMarks(asks: [conversationId ?? "": waitingSince])
        default:
            return ReviewSkipWireMarks(proposal: .init(identity: proposalIdentity ?? id,
                                                       order: [waitingSince, Double(proposalID ?? 0)]))
        }
    }
    var owningTicketID: String? {
        if isProposal || reviewItemType == Self.returnedType { return ticketId }
        return ownerKind == "ticket" ? ownerId : nil
    }
    var recapTarget: Principal? {
        if let owningTicketID { return Principal(kind: "ticket", id: owningTicketID) }
        if ownerKind == "chief" { return Principal(kind: "chief", id: "chief") }
        guard ownerKind == "manager", let ownerId else { return nil }
        return Principal(kind: "manager", id: ownerId)
    }
    var owner: ConversationOwner? {
        switch ownerKind {
        case "chief": return .chief
        case "manager": return ownerId.map(ConversationOwner.manager)
        case "ticket": return ownerId.map(ConversationOwner.ticket)
        default: return nil
        }
    }
    init(reviewItemType: String, ticketId: String = "", field: String = "", title: String, waitingSince: Double, proposalID: Int? = nil, conversationId: String? = nil, ownerKind: String? = nil, ownerId: String? = nil, ownerReadThroughSequence: Int = 0, addressCurrent: Bool = true, serverSkipped: Bool = false) {
        self.reviewItemType = reviewItemType; self.ticketId = ticketId; self.field = field; self.title = title; self.waitingSince = waitingSince
        self.proposalID = proposalID.flatMap { $0 > 0 ? $0 : nil }
        self.conversationId = conversationId; self.ownerKind = ownerKind; self.ownerId = ownerId
        self.ownerReadThroughSequence = ownerReadThroughSequence; self.addressCurrent = addressCurrent
        self.serverSkipped = serverSkipped
    }
}

struct ReviewAskState: Decodable, Equatable, Sendable {
    struct PermissionOption: Codable, Equatable, Sendable { let optionId: String; let label: String; let optionKind: String }
    struct Permission: Codable, Equatable, Sendable {
        let askId: String
        let title: String
        let detail: String?
        let options: [PermissionOption]
        /// The card of a connection. Its answer has its own address.
        var connection: ConversationBody? = nil
        var reason: String? = nil
        var orderedOptions: [PermissionOption] {
            let once = options.filter { $0.optionKind == "allow_once" }
            let other = options.filter { $0.optionKind != "allow_once" && !$0.optionKind.hasPrefix("reject") }
            return once + other + options.filter { $0.optionKind.hasPrefix("reject") }
        }
    }
    struct Option: Codable, Equatable, Sendable { let label: String; let description: String? }
    struct Question: Codable, Equatable, Sendable {
        let questionId: String
        let header: String?
        let question: String
        let options: [Option]
        let multiSelect: Bool
        let allowOther: Bool
        var textOnly: Bool? = nil
        var takesWords: Bool { allowOther }
    }
    struct UserInput: Codable, Equatable, Sendable {
        let requestId: String
        let questions: [Question]
        var canDecline: Bool? = nil
    }
    var isRunning: Bool
    let pendingPermissionAsk: Permission?
    let pendingUserInput: UserInput?
    var waiting: Bool { pendingPermissionAsk != nil || pendingUserInput != nil }
    var askIdentity: String? { pendingPermissionAsk?.askId ?? pendingUserInput?.requestId }
}
