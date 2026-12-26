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

struct ReviewQueueProposal: Decodable, Equatable, Sendable {
    let ticketId: String
    let field: String
    let title: String
    let waitingSince: Double
    let proposalField: String
    let proposalID: Int
    let identity: String
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case ticketId = "ticket_id"
        case field, title
        case waitingSince = "waiting_since"
        case proposalField = "proposal_field"
        case proposalID = "proposal_id"
        case proposalRevision = "proposal_revision"
        case identity, skipped
        case skipMark = "skip_mark"
    }

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        ticketId = try values.decode(String.self, forKey: .ticketId)
        field = try values.decode(String.self, forKey: .field)
        title = try values.decode(String.self, forKey: .title)
        waitingSince = try values.decode(Double.self, forKey: .waitingSince)
        proposalField = try values.decode(String.self, forKey: .proposalField)
        proposalID = try values.decodeIfPresent(Int.self, forKey: .proposalID)
            ?? values.decode(Int.self, forKey: .proposalRevision)
        identity = try values.decode(String.self, forKey: .identity)
        skipped = try values.decode(Bool.self, forKey: .skipped)
        skipMark = try values.decode(ReviewSkipWireMarks.self, forKey: .skipMark)
    }
}

struct ReviewQueueMessage: Codable, Equatable, Sendable {
    let conversationId: String
    let addressId: String
    let addressCurrent: Bool
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let latestSequence: Int?
    let ownerReadThroughSequence: Int
    let recap: String
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case conversationId = "conversation_id"
        case addressId = "address_id"
        case addressCurrent = "address_current"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case latestSequence = "latest_sequence"
        case ownerReadThroughSequence = "owner_read_through_sequence"
        case recap, skipped
        case skipMark = "skip_mark"
    }
}

struct ReviewQueueAsk: Decodable, Equatable, Sendable {
    let conversationId: String
    let addressId: String?
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let recap: String
    let pendingAsk: ViewPendingAsk?
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks

    private enum CodingKeys: String, CodingKey {
        case conversationId = "conversation_id"
        case addressId = "address_id"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case recap
        case pendingAsk = "pending_ask"
        case skipped
        case skipMark = "skip_mark"
    }

    init(conversationId: String, addressId: String?, ownerKind: String, ownerId: String, title: String,
         waitingSince: Double, recap: String, pendingAsk: ViewPendingAsk?, skipped: Bool, skipMark: ReviewSkipWireMarks) {
        self.conversationId = conversationId; self.addressId = addressId; self.ownerKind = ownerKind
        self.ownerId = ownerId; self.title = title; self.waitingSince = waitingSince; self.recap = recap
        self.pendingAsk = pendingAsk; self.skipped = skipped; self.skipMark = skipMark
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        conversationId = try c.decode(String.self, forKey: .conversationId)
        addressId = try c.decodeIfPresent(String.self, forKey: .addressId)
        ownerKind = try c.decode(String.self, forKey: .ownerKind)
        ownerId = try c.decode(String.self, forKey: .ownerId)
        title = try c.decode(String.self, forKey: .title)
        waitingSince = try c.decode(Double.self, forKey: .waitingSince)
        recap = try c.decode(String.self, forKey: .recap)
        skipped = try c.decode(Bool.self, forKey: .skipped)
        skipMark = try c.decode(ReviewSkipWireMarks.self, forKey: .skipMark)
        if let raw = try c.decodeIfPresent(RawJSONValue.self, forKey: .pendingAsk),
           case .object = raw,
           let data = try? JSONEncoder().encode(raw) {
            pendingAsk = try? APIClient.decoder().decode(ViewPendingAsk.self, from: data)
        } else {
            pendingAsk = nil
        }
    }
}

struct ReviewQueueTicketEntry: Decodable, Equatable, Sendable {
    let id: String
    let title: String
    let stage: String
    let waitingSince: Double
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks
    let proposal: ReviewQueueProposal?
    let messages: [ReviewQueueMessage]
    let ask: ReviewQueueAsk?

    private enum CodingKeys: String, CodingKey {
        case id, title, stage
        case waitingSince = "waiting_since"
        case skipped
        case skipMark = "skip_mark"
        case proposal, messages, ask
    }
}

struct ReviewQueueConversationEntry: Decodable, Equatable, Sendable {
    let id: String
    let addressId: String
    let ownerKind: String
    let ownerId: String
    let title: String
    let waitingSince: Double
    let skipped: Bool
    let skipMark: ReviewSkipWireMarks
    let message: ReviewQueueMessage?
    let ask: ReviewQueueAsk?

    private enum CodingKeys: String, CodingKey {
        case id
        case addressId = "address_id"
        case ownerKind = "owner_kind"
        case ownerId = "owner_id"
        case title
        case waitingSince = "waiting_since"
        case skipped
        case skipMark = "skip_mark"
        case message, ask
    }
}

enum ReviewQueueEntry: Decodable, Equatable, Sendable {
    case ticket(ReviewQueueTicketEntry)
    case conversation(ReviewQueueConversationEntry)

    private enum CodingKeys: String, CodingKey { case kind }
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        switch try c.decode(String.self, forKey: .kind) {
        case "ticket": self = .ticket(try ReviewQueueTicketEntry(from: decoder))
        case "conversation": self = .conversation(try ReviewQueueConversationEntry(from: decoder))
        case let other: throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown review entry kind \(other)")
        }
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

    /// Return nil for an unavailable queue so the phone does not falsely show All clear.
    func reviewResponse(current: Bool) -> ReviewResponse? {
        guard available else { return nil }
        var items: [ReviewItem] = []
        var ticketsWithOtherParts: Set<String> = []
        for entry in entries {
            switch entry {
            case .ticket(let ticket):
                if !ticket.messages.isEmpty || ticket.ask != nil { ticketsWithOtherParts.insert(ticket.id) }
                if let proposal = ticket.proposal {
                    var item = ReviewItem(reviewItemType: "proposal", ticketId: proposal.ticketId, field: proposal.field,
                                          title: proposal.title, waitingSince: proposal.waitingSince, proposalID: proposal.proposalID)
                    item.serverSkipped = proposal.skipped
                    item.skipMark = proposal.skipMark
                    item.proposalIdentity = proposal.identity
                    items.append(item)
                }
                for message in ticket.messages { items.append(Self.messageItem(message)) }
                if let ask = ticket.ask { items.append(Self.askItem(ask)) }
            case .conversation(let conversation):
                if let message = conversation.message { items.append(Self.messageItem(message)) }
                if let ask = conversation.ask { items.append(Self.askItem(ask)) }
            }
        }
        return ReviewResponse(items: items,
                              ticketsWithMessagesOrAsk: ticketsWithOtherParts,
                              installationId: installationId, scope: scope, current: current,
                              entryTotal: (counts?.newEntries ?? 0) + (counts?.skippedEntries ?? 0),
                              claims: claims?.claims ?? 0)
    }

    private static func messageItem(_ message: ReviewQueueMessage) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "message", title: message.title, waitingSince: message.waitingSince,
                              conversationId: message.conversationId, ownerKind: message.ownerKind, ownerId: message.ownerId,
                              ownerReadThroughSequence: message.ownerReadThroughSequence, addressCurrent: message.addressCurrent)
        item.addressId = message.addressId
        item.recap = message.recap
        item.latestOwnerMessageSequence = message.latestSequence
        item.serverSkipped = message.skipped
        item.skipMark = message.skipMark
        return item
    }

    private static func askItem(_ ask: ReviewQueueAsk) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "ask", title: ask.title, waitingSince: ask.waitingSince,
                              conversationId: ask.conversationId, ownerKind: ask.ownerKind, ownerId: ask.ownerId)
        item.addressId = ask.addressId
        item.recap = ask.recap
        item.pendingAsk = ask.pendingAsk?.state
        item.keyRequest = ask.pendingAsk?.keyRequest
        item.unknownCard = ask.pendingAsk?.unknownCard
        item.serverSkipped = ask.skipped
        item.skipMark = ask.skipMark
        return item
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
        switch reviewItemType {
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
