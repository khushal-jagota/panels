import Foundation
import SwiftData

@Model final class OutgoingMetadata {
    #Index<OutgoingMetadata>([\.server, \.expiresAt], [\.audioFile], [\.server, \.state], [\.server, \.kind], [\.server, \.conversationID], [\.server, \.lane, \.sequence], [\.server, \.ownerKey], [\.server, \.draftID])
    @Attribute(.unique) var key: String
    var server: String
    var identity: String
    var ownerKey: String?
    var conversationID: String?
    var ownerReadThroughSequence: Int?
    var finishedSequence: Int?
    var ticketID: String?
    var draftID: String?
    var audioFile: String?
    var expiresAt: Date?
    var lane: String
    var kind: String
    var state: String
    var note: String = ""
    /// Set on a never-sent message that inherits a conversation its lane just created.
    var omitCreationSettings: Bool = false
    var omitModel: Bool = false
    var omitEffort: Bool = false
    var created: Date
    var completed: Date?
    var sequence: Int64
    var attempted: Bool = false
    /// A passing transport failure does not count. The count is kept on disk, so a phone opened
    /// briefly still reaches the bound.
    var unsettledAttempts: Int = 0
    var proposalField: String?
    /// Stores written before the rename hold the same number as `proposalRevision`.
    @Attribute(originalName: "proposalRevision") var proposalID: Int?
    var proposalCreatedAt: Double?
    var videoDelivery: Data? = nil
    var askID: String?
    var notificationReply: Bool = false
    var replyOutcomeKnown: Bool = false
    /// Home tells of this refusal with a push, so the phone posts no alert of its own.
    var refusalHasPush: Bool = false
    var refusedSequence: Int? = nil
    var refusalQuestionTimeouts: Int = 0
    var savedSessionMissing: Bool = false
    /// The home took a message and could not say that it arrived. It stays until the person acts
    /// or a later receipt settles it.
    var deliveryUncertain: Bool = false
    /// The refusal put the words back in the box that they came from.
    var wordsInBox: Bool = false
    /// The live page that the message answers, as `AnsweredPage.key`.
    var answersPage: String? = nil

    init(key: String, server: String, work: PendingWork, sequence: Int64) {
        let owner = work.owner.map(Self.ownerKey)
        let destination: String?, through: Int?
        switch work.kind {
        case .markRead: destination = work.readConversationID; through = work.readThroughSequence
        case .askAnswer: destination = work.askAnswer?.conversationID; through = nil
        default: destination = work.message?.conversationId; through = work.message?.ownerReadThroughSequence
        }
        let command = work.decisionIntent ?? work.protectedDecisionBody.flatMap { try? APIClient.decoder().decode(DecisionCommand.self, from: $0) }
        self.key = key; self.server = server
        identity = work.id
        notificationReply = work.notificationName != nil
        ownerKey = owner
        conversationID = destination
        askID = work.askAnswer?.request.id
        answersPage = work.message?.answeredPages.first?.key
        finishedSequence = work.finishedSequence
        ownerReadThroughSequence = through
        kind = work.kind.rawValue
        state = work.state.rawValue
        note = work.note
        created = work.created; completed = work.completed
        self.sequence = sequence
        ticketID = work.ticketID; draftID = work.draftID; audioFile = work.audioFile
        lane = Self.lane(kind: work.kind, conversationID: destination, ownerKey: owner, ticketID: work.ticketID, draftID: work.draftID, identity: work.id)
        proposalField = command?.field ?? work.proposal?.field
        proposalID = command?.proposalID ?? work.proposal?.proposalID
        proposalCreatedAt = work.protectedProposalCreatedAt ?? work.proposal?.createdAt
    }

    /// All of one owner's messages and answers share one lane, so they send in saved order;
    /// splitting lanes reorders them.
    static func lane(kind: PendingWork.Kind, conversationID: String?, ownerKey: String?, ticketID: String?, draftID: String?, identity: String) -> String {
        switch kind {
        case .markRead: return "read:\(conversationID ?? identity)"
        case .approval, .sendBack: return "ticket:\(ticketID ?? identity)"
        case .voice: return "draft:\(draftID ?? identity)"
        case .message, .askAnswer:
            if let ownerKey { return "owner:\(ownerKey)" }
            return "conversation:\(conversationID ?? identity)"
        }
    }

    static func ownerKey(_ owner: ConversationOwner) -> String {
        switch owner {
        case .chief: "chief"
        case .manager(let id): "manager:\(id)"
        case .ticket(let id): "ticket:\(id)"
        }
    }
}

/// A context stays on the caller's executor. The phone store's write lock orders
/// all outgoing transactions, including sequence assignment and draft cleanup.
final class OutgoingStore {
    struct DraftCapture: Equatable, Sendable {
        struct Value: Equatable, Sendable {
            let payload: Data
            let updated: Date
        }
        let id: String
        let text: Value?
        let attachments: Value?
    }
    enum StoreError: Error { case missingWork, duplicateIdentity, invalidTransition }
    struct Summary: Identifiable, Sendable, Equatable {
        let id: String
        let ownerKey: String?
        let conversationID: String?
        let askID: String?
        let ownerReadThroughSequence: Int?
        let finishedSequence: Int?
        let ticketID: String?
        let draftID: String?
        let lane: String
        let state: String
        let kind: String
        let note: String
        let sequence: Int64
        let attempted: Bool
        let unsettledAttempts: Int
        let proposalField: String?
        let proposalID: Int?
        let proposalCreatedAt: Double?
        let created: Date
        let completed: Date?
        let expiresAt: Date?
        let savedSessionMissing: Bool
        let refusalHasPush: Bool
        let deliveryUncertain: Bool
        let wordsInBox: Bool
        let notificationReply: Bool
        let resultKnown: Bool
        let answersPage: String?
        init(_ value: OutgoingMetadata) {
            id = value.identity; ownerKey = value.ownerKey; conversationID = value.conversationID; ownerReadThroughSequence = value.ownerReadThroughSequence
            finishedSequence = value.finishedSequence
            askID = value.askID
            ticketID = value.ticketID; draftID = value.draftID; lane = value.lane
            state = value.state; kind = value.kind; note = Undelivered.rereadNote(value.note); sequence = value.sequence
            attempted = value.attempted; unsettledAttempts = value.unsettledAttempts
            proposalField = value.proposalField; proposalID = value.proposalID
            proposalCreatedAt = value.proposalCreatedAt
            created = value.created; completed = value.completed; expiresAt = value.expiresAt
            savedSessionMissing = value.savedSessionMissing
            refusalHasPush = value.refusalHasPush
            deliveryUncertain = value.deliveryUncertain; wordsInBox = value.wordsInBox
            notificationReply = value.notificationReply; resultKnown = value.replyOutcomeKnown
            answersPage = value.answersPage
        }
        var refused: Bool { state == PendingWork.State.failed.rawValue }
        var gaveUp: Bool { refused && unsettledAttempts > 0 }
        /// It gave up after a send began, so the server may already hold it. An upload runs
        /// before the send: when that fails for good, nothing reached the server.
        var mayHaveReachedServer: Bool { gaveUp && attempted }
        /// Unfinished work still needs its draft. A finished row stays for a day and holds nothing.
        var holdsDraft: Bool { state != PendingWork.State.sent.rawValue }
        /// Try Again can keep the item's identity, so a later refusal of the same item is told
        /// apart by when it failed.
        var refusalAttempt: String { "\(id)@\(completed?.timeIntervalSince1970 ?? 0)" }
        /// A reply on a Review card, or a message to The Boss under Review. Only these carry a
        /// read boundary. A notification reply carries one too.
        var sentFromReview: Bool { kind == PendingWork.Kind.message.rawValue && ownerReadThroughSequence != nil && !notificationReply }
    }
    nonisolated static let finishedLifetime: TimeInterval = 24 * 60 * 60
    private let container: ModelContainer
    private let writes: NSLock
    private var transactionContext: ModelContext?
    private var context: ModelContext { transactionContext ?? Self.makeContext(container) }
    private let beforeSave: (() throws -> Void)?
    private let onPayloadDecode: (() -> Void)?
    private let changed: (String, [String]) -> Void
    private var takenDrafts: [String] = []
    private let failed: (Error) -> Void
    init(container: ModelContainer, writes: NSLock, beforeSave: (() throws -> Void)? = nil,
         onPayloadDecode: (() -> Void)? = nil, changed: @escaping (String, [String]) -> Void = { _, _ in },
         failed: @escaping (Error) -> Void = { _ in }) {
        self.container = container; self.writes = writes; self.beforeSave = beforeSave
        self.onPayloadDecode = onPayloadDecode; self.changed = changed; self.failed = failed
    }

    static func makeContext(_ container: ModelContainer) -> ModelContext {
        let context = ModelContext(container)
        context.autosaveEnabled = false
        return context
    }

    /// Earlier stores hold the ask ID only in the answer payload, so repair those rows before the
    /// first card read.
    static func backfillAskIDs(in container: ModelContainer) throws {
        let context = makeContext(container)
        let missing = FetchDescriptor<OutgoingMetadata>(predicate: #Predicate {
            $0.kind == "askAnswer" && $0.askID == nil
        })
        for row in try context.fetch(missing) {
            let key = row.key
            let payload = FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })
            guard let record = try context.fetch(payload).first,
                  let work = try? JSONDecoder().decode(PendingWork.self, from: record.payload),
                  let answer = work.askAnswer else { continue }
            row.askID = answer.request.id
        }
        if context.hasChanges { try context.save() }
    }

    /// Earlier messages stay in history. Do not put an old instruction back in line.
    static func backfillUncertainMessages(in container: ModelContainer) throws {
        let context = makeContext(container)
        let old = "Delivery unconfirmed"
        for row in try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate {
            $0.kind == "message" && (($0.state == "sent" && ($0.note == old || $0.deliveryUncertain)) ||
                ($0.state == "failed" && $0.attempted && $0.unsettledAttempts > 0))
        })) {
            row.state = "sent"
            row.deliveryUncertain = false
            row.replyOutcomeKnown = true
            row.unsettledAttempts = 0
            row.note = ""
            row.expiresAt = expiry(row, state: .sent, completed: row.completed ?? .now)
        }
        if context.hasChanges { try context.save() }
    }
    private static func markUncertain(_ row: OutgoingMetadata) {
        row.deliveryUncertain = true; row.note = ""; row.expiresAt = nil
    }

    /// Older builds saved the bytes of a photo or file inside the record. The files are complete
    /// on disk before one save makes a record name them, so a stop at any point leaves the old
    /// save.
    static func moveInlineFiles(in container: ModelContainer, root: URL, beforeSave: (() throws -> Void)? = nil) {
        let kinds = ["attachments", "outbox"], inline = Data(#""data":""#.utf8)
        let reading = makeContext(container)
        guard let records = try? reading.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { kinds.contains($0.kind) })) else { return }
        // A record cannot be read after its context is gone.
        let keys = withExtendedLifetime(reading) { records.filter { $0.payload.range(of: inline) != nil }.map(\.key) }
        for key in keys {
            try? {
                let context = makeContext(container)
                guard let record = try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })).first,
                      let payload = try withFilesMoved(record, in: context, root: root) else { return }
                // The date stays, because it tells a send if the draft changed.
                record.payload = payload
                try beforeSave?()
                try context.save()
            }()
        }
    }
    private static func withFilesMoved(_ record: LocalRecord, in context: ModelContext, root: URL) throws -> Data? {
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        let server = record.server, key = record.key
        if record.kind == "attachments" {
            // A waiting decision clears its note only while both hold the same files.
            let decisions = ["approval", "sendBack"]
            let waiting = try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate {
                $0.server == server && $0.state == "waiting" && decisions.contains($0.kind)
            }))
            guard !waiting.contains(where: { $0.draftID.map { LocalStore.key(server, "attachments", $0) } == key }) else { return nil }
            let pieces = try JSONDecoder().decode([ConversationSend.Piece].self, from: record.payload)
            let isQuestion = key.hasPrefix(LocalStore.key(server, "attachments", LocalStore.questionDraftPrefix))
            return try encoder.encode(FileAttachments.moveInlineBytes(pieces, question: isQuestion ? key : "", in: root))
        }
        guard let row = try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.key == key })).first else { return nil }
        var work = try JSONDecoder().decode(PendingWork.self, from: record.payload)
        if let message = work.message {
            // The home can hold a message that got no clear reply, and it refuses a repeat with
            // other content. A refused message goes out with a new ID.
            let refused = row.state == PendingWork.State.failed.rawValue && row.unsettledAttempts == 0
            guard row.state != PendingWork.State.sent.rawValue, !row.attempted || refused else { return nil }
            work.message?.content = try FileAttachments.moveInlineBytes(message.content, in: root)
        } else if let answer = work.askAnswer {
            // Try Again on an answer keeps its ID.
            guard !row.attempted else { return nil }
            for index in answer.questions.indices {
                work.askAnswer?.questions[index].attachments = try answer.questions[index].attachments.map {
                    try FileAttachments.moveInlineBytes($0, question: String(index), in: root)
                }
            }
        } else { return nil }
        if let saved = row.videoDelivery {
            // The content that was ready to send still has the bytes inside.
            var delivery = try JSONDecoder().decode(VideoDeliveryState.self, from: saved)
            delivery.frozenContent = nil
            row.videoDelivery = try encoder.encode(delivery)
        }
        return try encoder.encode(work)
    }

    @discardableResult
    private func transaction<T>(_ server: String, _ body: () throws -> T) throws -> T {
        do {
            let (result, saved, taken) = try writes.withLock {
                let context = Self.makeContext(container)
                transactionContext = context
                takenDrafts = []
                defer { transactionContext = nil }
                do {
                    let result = try body()
                    let saved = context.hasChanges
                    if saved { try beforeSave?(); try context.save() }
                    return (result, saved, takenDrafts)
                } catch { context.rollback(); throw error }
            }
            if saved { changed(server, taken) }
            return result
        } catch {
            if !(error is StoreError) { failed(error) }
            throw error
        }
    }
    private func metadata(_ server: String, _ id: String, in context: ModelContext? = nil) throws -> OutgoingMetadata? {
        let key = LocalStore.key(server, "outbox", id)
        var query = FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.key == key })
        query.fetchLimit = 1
        return try (context ?? self.context).fetch(query).first
    }
    private func raw(_ server: String, _ kind: String, _ id: String, in context: ModelContext? = nil) throws -> LocalRecord? {
        let key = LocalStore.key(server, kind, id)
        var query = FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.key == key })
        query.fetchLimit = 1
        return try (context ?? self.context).fetch(query).first
    }
    private func laneRows(_ server: String, _ lane: String) throws -> [OutgoingMetadata] {
        try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.server == server && $0.lane == lane }, sortBy: [SortDescriptor(\.sequence)]))
    }
    private func nextSequence(_ server: String) throws -> Int64 {
        var query = FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.server == server }, sortBy: [SortDescriptor(\.sequence, order: .reverse)])
        query.fetchLimit = 1
        return (try context.fetch(query).first?.sequence ?? 0) + 1
    }
    private func sorted(_ predicate: Predicate<OutgoingMetadata>) throws -> [Summary] {
        try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: predicate, sortBy: [SortDescriptor(\.sequence)])).map(Summary.init)
    }

    // MARK: Reads

    func summary(server: String, id: String) throws -> Summary? { try metadata(server, id).map(Summary.init) }
    func summaries(server: String, owner: ConversationOwner) throws -> [Summary] {
        let ownerKey = OutgoingMetadata.ownerKey(owner)
        return try sorted(#Predicate { $0.server == server && $0.ownerKey == ownerKey })
    }
    func summaries(server: String, draftID: String) throws -> [Summary] {
        try sorted(#Predicate { $0.server == server && $0.draftID == draftID })
    }
    func summaries(server: String, conversationID: String) throws -> [Summary] {
        try sorted(#Predicate { $0.server == server && $0.conversationID == conversationID })
    }
    func allSummaries(server: String) throws -> [Summary] { try sorted(#Predicate { $0.server == server }) }
    func conversationSummaries(server: String, owner: ConversationOwner, conversationID: String?) throws -> [Summary] {
        let ownerKey = OutgoingMetadata.ownerKey(owner)
        let rows = try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate {
            $0.server == server && $0.ownerKey == ownerKey && $0.kind == "message"
        }, sortBy: [SortDescriptor(\.sequence)]))
        return try rows.map(Summary.init).filter {
            try $0.conversationID == nil || $0.conversationID == conversationID || ($0.refused && startedConversation(server, $0.id))
        }
    }
    /// The home removes a conversation when it refuses the first message. The message stays here.
    private func startedConversation(_ server: String, _ id: String) throws -> Bool {
        guard let message = try composedMessage(server: server, id: id) else { return false }
        return message.conversationId == nil
    }
    func replySummaries(server: String, conversationID: String) throws -> [Summary] {
        try sorted(#Predicate { $0.server == server && $0.conversationID == conversationID && $0.kind == "message" && $0.ownerReadThroughSequence != nil })
    }
    func decisionSummaries(server: String, ticketID: String) throws -> [Summary] {
        try decisionSummaries(server: server).filter { $0.ticketID == ticketID }
    }
    func decisionSummaries(server: String) throws -> [Summary] {
        let kinds = ["approval", "sendBack"]
        return try sorted(#Predicate { $0.server == server && kinds.contains($0.kind) })
    }
    func waitingKinds(server: String) throws -> [String] {
        try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.server == server && $0.state == "waiting" })).map(\.kind)
    }
    func reviewSummaries(server: String) throws -> [Summary] {
        let kinds = ["approval", "sendBack", "markRead", "askAnswer"]
        return try sorted(#Predicate { $0.server == server && (kinds.contains($0.kind) || $0.ownerReadThroughSequence != nil) })
    }
    func runnable(server: String) throws -> [Summary] {
        let open = ["waiting", "recording"]
        let rows = try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.server == server && open.contains($0.state) }, sortBy: [SortDescriptor(\.sequence)]))
        var seen: Set<String> = []
        return rows.filter { seen.insert($0.lane).inserted && $0.state == "waiting" }.map(Summary.init)
    }
    func pendingReplyResults(server: String) throws -> [Summary] {
        try sorted(#Predicate { $0.server == server && $0.notificationReply && $0.state == "sent" && !$0.replyOutcomeKnown })
    }
    /// What the home can still settle: messages from Review that it took, which can be refused
    /// later, and each message that possibly arrived.
    func openResults(server: String) throws -> [Summary] {
        try sorted(#Predicate {
            $0.server == server && $0.kind == "message" && !$0.notificationReply && ($0.state == "failed" || $0.state == "sent")
        }).filter {
            if $0.possiblyArrived { return true }
            guard !$0.refused, !$0.resultKnown else { return false }
            return try $0.sentFromReview || $0.answersPage != nil || startedConversation(server, $0.id)
        }
    }
    func failedReplies(server: String) throws -> [Summary] {
        try sorted(#Predicate {
            $0.server == server && $0.notificationReply && ($0.state == "failed" || $0.deliveryUncertain)
        })
    }
    func finishReplyResult(server: String, id: String, uncertain: Bool) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "sent" else { return }
            row.replyOutcomeKnown = true
            if uncertain { Self.markUncertain(row) }
        }
    }
    /// Someone took the message out of the queue, so its page takes an answer again.
    func reopenPage(server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.answersPage != nil else { return }
            row.answersPage = nil
        }
    }
    /// The home recorded these messages. Each one that possibly arrived is settled now.
    func confirmDelivered(server: String, ids: [String], now: Date = .now) throws {
        try transaction(server) {
            for id in ids {
                guard let row = try metadata(server, id), row.kind == PendingWork.Kind.message.rawValue else { continue }
                if !row.replyOutcomeKnown, row.state == PendingWork.State.sent.rawValue { row.replyOutcomeKnown = true }
                guard Summary(row).possiblyArrived || Summary(row).gaveUp else { continue }
                row.state = PendingWork.State.sent.rawValue; row.deliveryUncertain = false; row.note = ""; row.unsettledAttempts = 0
                row.replyOutcomeKnown = true
                row.expiresAt = Self.expiry(row, state: .sent, completed: now)
            }
        }
    }
    /// The home took it and said later that it does not know the result.
    func markDeliveryUncertain(server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == PendingWork.Kind.message.rawValue,
                  row.state == PendingWork.State.sent.rawValue, !row.deliveryUncertain else { return }
            Self.markUncertain(row)
        }
    }
    func work(server: String, id: String) throws -> PendingWork? {
        let context = self.context
        guard let row = try raw(server, "outbox", id, in: context),
              let metadata = try metadata(server, id, in: context) else { return nil }
        onPayloadDecode?()
        var work = try JSONDecoder().decode(PendingWork.self, from: row.payload)
        work.state = PendingWork.State(rawValue: metadata.state) ?? .failed
        work.note = Undelivered.rereadNote(metadata.note); work.completed = metadata.completed
        work.videoDelivery = try metadata.videoDelivery.map { try JSONDecoder().decode(VideoDeliveryState.self, from: $0) }
        if let frozen = work.videoDelivery?.frozenDecisionBody { work.protectedDecisionBody = frozen }
        // A message saved before its conversation existed takes the created conversation before
        // it is ever sent, so every send has the same body.
        if let message = work.message, metadata.conversationID != message.conversationId {
            work.message = ConversationSend(conversationId: metadata.conversationID, content: message.content,
                senderLabel: message.senderLabel, mode: message.mode,
                backendKey: metadata.omitCreationSettings ? nil : message.backendKey,
                accountId: metadata.omitCreationSettings ? nil : message.accountId,
                model: metadata.omitModel ? nil : message.model,
                reasoningEffort: metadata.omitEffort ? nil : message.reasoningEffort,
                reasoningEffortIsSet: !metadata.omitEffort && message.reasoningEffortIsSet,
                senderMessageId: message.senderMessageId, sentAtUnixMilliseconds: message.sentAtUnixMilliseconds,
                ownerReadThroughSequence: message.ownerReadThroughSequence, ownerFinishedSequences: message.ownerFinishedSequences, reconcilesSequence: message.reconcilesSequence,
                answersPage: message.answersPage, answersPages: message.answersPages)
        }
        if let refused = metadata.refusedSequence { work.message?.reconcilesSequence = refused }
        if work.kind == .voice { work.draftID = metadata.draftID }
        return work
    }
    func composedMessage(server: String, id: String) throws -> ConversationSend? {
        guard let row = try raw(server, "outbox", id) else { return nil }
        return try JSONDecoder().decode(PendingWork.self, from: row.payload).message
    }
    func audioIsUnowned(_ file: String) throws -> Bool {
        var query = FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.audioFile == file })
        query.fetchLimit = 1
        return try context.fetch(query).isEmpty
    }

    /// A background sweep owns its own context; no model rows cross actor boundaries.
    nonisolated static func videoOwnershipPayloads(in context: ModelContext, phoneIsLowOnSpace: Bool = false) throws -> [(String, Data)] {
        let kinds = ["attachments", "outbox", QueuedMessageEdit.recordKind]
        let unused = phoneIsLowOnSpace ? try sentWorkOnNoPage(in: context) : []
        return try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { kinds.contains($0.kind) }))
            .filter { !unused.contains($0.key) }.map { ($0.kind, $0.payload) }
    }
    nonisolated static let settledMessagesKind = "settled-messages"
    /// A page still shows a sent message from this phone until it is settled.
    nonisolated private static func sentWorkOnNoPage(in context: ModelContext) throws -> Set<String> {
        let kind = settledMessagesKind
        var settled: [String: Set<String>] = [:]
        for record in try context.fetch(FetchDescriptor<LocalRecord>(predicate: #Predicate { $0.kind == kind })) {
            settled[record.server] = (try? JSONDecoder().decode([String: Double].self, from: record.payload)).map { Set($0.keys) }
        }
        // A message that possibly arrived can go again, with its files.
        let sent = try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.state == "sent" && !$0.deliveryUncertain }))
        return Set(sent.filter { $0.kind != "message" || settled[$0.server]?.contains($0.identity) == true }.map(\.key))
    }
    nonisolated static func ownedVideoFiles(_ records: [(String, Data)]) -> Set<String>? {
        var files = Set<String>()
        for (kind, payload) in records {
            if kind == "attachments" {
                guard let pieces = try? JSONDecoder().decode([ConversationSend.Piece].self, from: payload) else { return nil }
                files.formUnion(pieces.compactMap { $0.savedFile?.filePath })
            } else if kind == QueuedMessageEdit.recordKind {
                guard let edit = try? JSONDecoder().decode(QueuedMessageEdit.self, from: payload) else { return nil }
                files.formUnion(edit.files.compactMap { $0.savedFile?.filePath })
            } else {
                guard let work = try? JSONDecoder().decode(PendingWork.self, from: payload) else { return nil }
                files.formUnion(Self.videoFiles(work))
            }
        }
        return files
    }
    nonisolated private static func videoFiles(_ work: PendingWork) -> Set<String> {
        let pieces = (work.message?.content ?? []) + (work.decisionIntent?.attachments ?? []) + (work.decisionAttachments ?? [])
        let answers = work.askAnswer?.questions.flatMap { $0.attachments ?? [] } ?? []
        return Set((pieces + answers).compactMap { $0.savedFile?.filePath })
    }

    // MARK: Drafts

    func captureDraft(server: String, id: String) throws -> DraftCapture {
        let context = self.context
        func value(_ kind: String) throws -> DraftCapture.Value? {
            try raw(server, kind, id, in: context).map { .init(payload: $0.payload, updated: $0.updatedAt) }
        }
        return try DraftCapture(id: id, text: value("draft"), attachments: value("attachments"))
    }
    private func clearCaptured(_ capture: DraftCapture, server: String) throws {
        func clear(_ kind: String, _ captured: DraftCapture.Value?, empty: Data) throws {
            let current = try raw(server, kind, capture.id)
            guard current?.payload == captured?.payload, current?.updatedAt == captured?.updated else { return }
            if let current { current.payload = empty; current.updatedAt = .now }
        }
        try clear("draft", capture.text, empty: Data())
        try clear("attachments", capture.attachments, empty: Data("[]".utf8))
    }
    private func captureMessageDraft(_ work: PendingWork, server: String, capturedDraft: DraftCapture?) throws -> PendingWork {
        var frozen = work
        if let capturedDraft {
            let capturedStillCurrent = try captureDraft(server: server, id: capturedDraft.id) == capturedDraft
            try clearCaptured(capturedDraft, server: server)
            takenDrafts.append(capturedDraft.id)
            // The words of a refused chat message stay in its bubble. Only Review gets them back in the box.
            if capturedStillCurrent, work.message?.ownerReadThroughSequence != nil {
                let cleared = try captureDraft(server: server, id: capturedDraft.id)
                // Only versions that were cleared by this transaction can be restored.
                if cleared.text?.payload.isEmpty ?? true,
                   cleared.attachments?.payload == nil || cleared.attachments?.payload == Data("[]".utf8) {
                    frozen.rejectedPhotoDraft = RejectedMessageDraft(id: capturedDraft.id,
                        originalText: capturedDraft.text.flatMap { String(data: $0.payload, encoding: .utf8) },
                        clearedTextUpdatedAt: cleared.text?.updated,
                        clearedAttachmentsUpdatedAt: cleared.attachments?.updated)
                }
            }
        }
        return frozen
    }
    private func restoreMessageDraft(_ work: PendingWork, server: String, restoredAt: Date) throws {
        guard let recovery = work.rejectedPhotoDraft, let message = work.message, message.ownerReadThroughSequence != nil else { return }
        let current = try captureDraft(server: server, id: recovery.id)
        func matches(_ value: DraftCapture.Value?, updated: Date?, empty: Data) -> Bool {
            if let updated { return value?.updated == updated && value?.payload == empty }
            return value == nil
        }
        guard matches(current.text, updated: recovery.clearedTextUpdatedAt, empty: Data()),
              matches(current.attachments, updated: recovery.clearedAttachmentsUpdatedAt, empty: Data("[]".utf8)) else { return }
        try writeDraft(recovery.originalText ?? message.content.compactMap(\.text).joined(separator: "\n"), server: server, id: recovery.id, updated: restoredAt)
        try writeAttachments(JSONEncoder().encode(message.content.filter { $0.piece != "text" }), server: server, id: recovery.id, updated: restoredAt)
        try metadata(server, work.id)?.wordsInBox = true
    }
    private func writeAttachments(_ payload: Data, server: String, id: String, updated: Date) throws {
        if let row = try raw(server, "attachments", id) {
            row.payload = payload; row.updatedAt = updated
        } else {
            context.insert(LocalRecord(key: LocalStore.key(server, "attachments", id), server: server,
                kind: "attachments", payload: payload, updated: updated))
        }
    }
    private func writeDraft(_ text: String, server: String, id: String, updated: Date = .now) throws {
        if let row = try raw(server, "draft", id) {
            row.payload = Data(text.utf8); row.updatedAt = updated
        } else {
            context.insert(LocalRecord(key: LocalStore.key(server, "draft", id), server: server, kind: "draft", payload: Data(text.utf8), updated: updated))
        }
    }

    // MARK: Writes

    @discardableResult
    private func insert(_ work: PendingWork, server: String, sequence: Int64? = nil) throws -> OutgoingMetadata {
        guard try metadata(server, work.id) == nil, try raw(server, "outbox", work.id) == nil else { throw StoreError.duplicateIdentity }
        let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
        let key = LocalStore.key(server, "outbox", work.id)
        let row = LocalRecord(key: key, server: server, kind: "outbox", payload: try encoder.encode(work), updated: .now)
        let metadata = OutgoingMetadata(key: key, server: server, work: work, sequence: try sequence ?? nextSequence(server))
        if [.sent, .failed].contains(work.state) { metadata.expiresAt = Self.expiry(metadata, state: work.state, completed: work.completed ?? work.created) }
        if work.state == .waiting, let version = Summary(metadata).version, let ticketID = work.ticketID {
            for saved in try decisionSummaries(server: server, ticketID: ticketID) where saved.refused && saved.version == version {
                try delete(server: server, id: saved.id)
            }
        }
        context.insert(row); context.insert(metadata)
        if work.kind != .voice {
            takenDrafts += ([work.draftID] + (work.askAnswer?.questions.map(\.draftID) ?? [])).compactMap { $0 }
        }
        return metadata
    }
    private static func expiry(_ row: OutgoingMetadata, state: PendingWork.State, completed: Date) -> Date? {
        switch state {
        case .sent where row.deliveryUncertain: return nil
        case .sent: return completed.addingTimeInterval(finishedLifetime)
        // A refused message or recording keeps its retry until the person acts on it, and a
        // refused decision keeps its note.
        case .failed where row.kind == "message" || row.kind == "voice": return nil
        case .failed where Summary(row).isDecision && row.draftID != nil: return nil
        case .failed: return completed.addingTimeInterval(finishedLifetime)
        default: return nil
        }
    }
    private func delete(server: String, id: String) throws {
        if let row = try metadata(server, id) { context.delete(row) }
        if let payload = try raw(server, "outbox", id) { context.delete(payload) }
    }
    func enqueue(_ work: PendingWork, server: String, capturedDraft: DraftCapture? = nil) throws {
        try transaction(server) {
            if let answer = work.askAnswer {
                let existing = try summaries(server: server, conversationID: answer.conversationID)
                guard !existing.contains(where: { $0.askID == answer.request.id && $0.state == "waiting" }) else {
                    throw APIError(status: 0, message: "An answer is already saved for this request.")
                }
            }
            var work = try captureMessageDraft(work, server: server, capturedDraft: capturedDraft)
            // The same words from that box are the refused message again, so they take its place.
            guard let draftID = capturedDraft?.id, let content = work.message?.content,
                  let refused = try messageInBox(server: server, draftID: draftID, content: content) else {
                try insert(work, server: server)
                return
            }
            work.priorMessageIDs = (refused.work.priorMessageIDs ?? []) + [refused.work.id]
            work.refusedConversationID = refused.row.conversationID ?? refused.work.refusedConversationID
            let sequence = refused.row.sequence
            try delete(server: server, id: refused.work.id)
            try insert(work, server: server, sequence: sequence)
        }
    }
    private func messageInBox(server: String, draftID: String, content: [ConversationSend.Piece]) throws -> (row: OutgoingMetadata, work: PendingWork)? {
        for row in try context.fetch(FetchDescriptor<OutgoingMetadata>(predicate: #Predicate {
            $0.server == server && $0.state == "failed" && $0.wordsInBox
        }, sortBy: [SortDescriptor(\.sequence, order: .reverse)])) {
            if let work = try work(server: server, id: row.identity), work.rejectedPhotoDraft?.id == draftID,
               let refused = work.message?.content, refused.hasWords(content.words), refused.files == content.files { return (row, work) }
        }
        return nil
    }
    func enqueueDecision(_ work: PendingWork, server: String, proposal: TicketProposal) throws {
        try transaction(server) {
            guard let ticketID = work.ticketID else { throw StoreError.invalidTransition }
            let saved = try decisionSummaries(server: server, ticketID: ticketID)
            guard !saved.contains(where: {
                $0.proposalField == proposal.field && $0.proposalID == proposal.proposalID
                    && $0.proposalCreatedAt == proposal.createdAt && !$0.refused
            }) else { throw APIError(status: 0, message: "This proposal already has a saved decision.") }
            try insert(work, server: server)
#if DEBUG && targetEnvironment(simulator)
            try ApprovalFixture.holdStorage("commit")
#endif
        }
    }
    /// Its bytes stay as saved.
    func save(_ work: PendingWork, server: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, work.id) else { try insert(work, server: server); return }
            if row.state != work.state.rawValue { row.state = work.state.rawValue }
            if row.note != work.note { row.note = work.note }
            if row.completed != work.completed { row.completed = work.completed }
            if row.kind == "voice", work.audioDuration != nil, let payload = try raw(server, "outbox", work.id) {
                let encoder = JSONEncoder(); encoder.outputFormatting = .sortedKeys
                payload.payload = try encoder.encode(work)
                payload.updatedAt = .now
            }
        }
    }
    /// The server only moves a read point forward, so one waiting read per conversation
    /// carries the highest point asked for.
    func enqueueMarkRead(server: String, owner: ConversationOwner?, conversationID: String, through: Int, now: Date = .now) throws {
        try transaction(server) {
            let rows = try summaries(server: server, conversationID: conversationID).filter { $0.kind == "markRead" && $0.finishedSequence == nil }
            if rows.contains(where: { !$0.refused && ($0.ownerReadThroughSequence ?? 0) >= through }) { return }
            for row in rows where row.state == "waiting" {
                if let metadata = try metadata(server, row.id) { context.delete(metadata) }
                if let payload = try raw(server, "outbox", row.id) { context.delete(payload) }
            }
            try insert(PendingWork(id: UUID().uuidString, created: now, kind: .markRead, owner: owner,
                readConversationID: conversationID, readThroughSequence: through), server: server)
        }
    }
    /// The home has this read point. It replaces the older ones of the conversation, so one stays.
    func saveSentRead(server: String, owner: ConversationOwner?, conversationID: String, through: Int, now: Date = .now) throws {
        try transaction(server) {
            let rows = try summaries(server: server, conversationID: conversationID).filter { $0.kind == "markRead" && $0.finishedSequence == nil && !$0.refused }
            if rows.contains(where: { $0.state == "sent" && ($0.ownerReadThroughSequence ?? 0) >= through }) { return }
            for row in rows where (row.ownerReadThroughSequence ?? 0) <= through { try delete(server: server, id: row.id) }
            try insert(PendingWork(id: UUID().uuidString, created: now, kind: .markRead, state: .sent, owner: owner, completed: now,
                readConversationID: conversationID, readThroughSequence: through), server: server)
        }
    }
    /// Upload checkpoints commit before a PUT or submit can use their identity.
    func saveVideoDelivery(_ delivery: VideoDeliveryState, server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "waiting" else { throw StoreError.invalidTransition }
            guard !row.attempted else { throw StoreError.invalidTransition }
            row.videoDelivery = try JSONEncoder().encode(delivery)
        }
    }

    /// Only a server status proving no upload admission permits a new wire body, or uploads
    /// duplicate.
    func restartUnadmittedVideos(_ delivery: VideoDeliveryState, server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "waiting" else { throw StoreError.invalidTransition }
            row.videoDelivery = try JSONEncoder().encode(delivery)
            row.attempted = false
        }
    }

    /// Saved before each send, so a relaunch knows the item may have reached the server.
    /// The refused row joins the message only here: the server refuses the same ID with other content.
    func beginAttempt(server: String, id: String, refusedSequence: Int? = nil) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "waiting" else { throw StoreError.invalidTransition }
            if !row.attempted { row.attempted = true; if let refusedSequence { row.refusedSequence = refusedSequence } }
        }
    }
    func countRefusalQuestionTimeout(server: String, id: String) throws -> Int {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "waiting" else { throw StoreError.invalidTransition }
            row.refusalQuestionTimeouts += 1
            return row.refusalQuestionTimeouts
        }
    }
    func settle(server: String, id: String, state: PendingWork.State, note: String = "", conversationID: String? = nil, now: Date = .now,
                decisionDraft: (id: String, text: String, updated: Date)? = nil,
                decisionAttachments: (id: String, pieces: [ConversationSend.Piece])? = nil,
                attachmentVersion: PendingWork.DecisionAttachmentVersion? = nil, restoreRejectedMessageDraft: Bool = false,
                savedSessionMissing: Bool = false, deliveryUncertain: Bool = false) throws {
        try transaction(server) {
            guard let row = try metadata(server, id) else { throw StoreError.missingWork }
            if restoreRejectedMessageDraft, let work = try work(server: server, id: id) {
                try restoreMessageDraft(work, server: server, restoredAt: row.completed ?? now)
            }
            if state == .sent, row.kind == "markRead", row.finishedSequence == nil, let readID = row.conversationID {
                let through = row.ownerReadThroughSequence ?? 0
                for old in try summaries(server: server, conversationID: readID)
                where old.kind == "markRead" && old.finishedSequence == nil && old.state == "sent" && old.id != id && (old.ownerReadThroughSequence ?? 0) <= through {
                    try delete(server: server, id: old.id)
                }
            }
            if state == .sent, row.kind == "askAnswer" { try clearAcceptedAnswerDraft(server: server, id: id) }
            if state == .sent, let decisionDraft,
               let draft = try raw(server, "draft", decisionDraft.id), draft.payload == Data(decisionDraft.text.utf8), draft.updatedAt == decisionDraft.updated {
                draft.payload = Data(); draft.updatedAt = .now
            }
            // An applied decision's pictures and files leave the note, unless they changed since.
            if state == .sent, let decisionAttachments, let saved = try raw(server, "attachments", decisionAttachments.id),
               (attachmentVersion.map { $0.updatedAt == saved.updatedAt } ?? true),
               (try? JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload)) == decisionAttachments.pieces {
                saved.payload = Data("[]".utf8); saved.updatedAt = .now
            }
            if row.state != state.rawValue { row.state = state.rawValue }
            if deliveryUncertain { row.deliveryUncertain = true; row.replyOutcomeKnown = true }
            if row.note != note { row.note = note }
            if row.unsettledAttempts != 0 { row.unsettledAttempts = 0 }
            if savedSessionMissing { row.savedSessionMissing = true }
            if [.sent, .failed].contains(state), row.completed == nil { row.completed = now }
            let deadline = Self.expiry(row, state: state, completed: row.completed ?? now)
            if row.expiresAt != deadline { row.expiresAt = deadline }
            if let conversationID, row.conversationID != conversationID { try adopt(conversationID, from: row, server: server) }
        }
    }
    /// At the bound the item fails but keeps its count, so Try Again keeps its identity, and its
    /// lane moves on.
    func countUnsettledAttempt(server: String, id: String, bound: Int, note: String, now: Date = .now) throws -> Bool {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "waiting" else { throw StoreError.invalidTransition }
            row.unsettledAttempts += 1
            guard row.unsettledAttempts >= bound else { return false }
            row.state = PendingWork.State.failed.rawValue; row.note = note
            if row.completed == nil { row.completed = now }
            row.expiresAt = Self.expiry(row, state: .failed, completed: row.completed ?? now)
            return true
        }
    }
    private func clearAcceptedAnswerDraft(server: String, id: String) throws {
        guard let answer = try work(server: server, id: id) else { return }
        for question in answer.askAnswer?.questions ?? [] {
            guard let key = question.draftID else { continue }
            if let text = try raw(server, "draft", key), text.updatedAt == question.textVersion {
                text.payload = Data(); text.updatedAt = .now
            }
            if let files = try raw(server, "attachments", key), files.updatedAt == question.attachmentVersion {
                files.payload = Data("[]".utf8); files.updatedAt = .now
            }
        }
        guard let draftID = answer.draftID,
              let version = answer.answerDraftUpdatedAt,
              let draft = try raw(server, "draft", draftID), draft.updatedAt == version else { return }
        draft.payload = Data(); draft.updatedAt = .now
    }

    /// Home accepted a message and refused it later: it fails with the refusal, so Try Again
    /// sends it again. Returns whether it changed.
    func reopenRefused(server: String, id: String, note: String, hasPush: Bool = false, now: Date = .now) throws -> Bool {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == PendingWork.Kind.message.rawValue,
                  row.state == PendingWork.State.sent.rawValue || Summary(row).possiblyArrived else { return false }
            if let work = try work(server: server, id: id) { try restoreMessageDraft(work, server: server, restoredAt: now) }
            row.state = PendingWork.State.failed.rawValue; row.note = note; row.completed = now
            row.refusalHasPush = hasPush
            row.deliveryUncertain = false; row.unsettledAttempts = 0
            row.expiresAt = Self.expiry(row, state: .failed, completed: now)
            return true
        }
    }
    /// The note comes too, because a receipt can fail the message first, without a reason.
    func markSavedSessionMissing(server: String, id: String, note: String) throws -> Bool {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == PendingWork.State.failed.rawValue, !row.savedSessionMissing else { return false }
            row.savedSessionMissing = true; row.note = note
            return true
        }
    }
    /// Another device sent a refused message again and its refused row folded away: the
    /// refusal is settled, so this copy leaves instead of offering a second resend.
    func dropFoldedRefusal(server: String, id: String) throws -> Bool {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == PendingWork.Kind.message.rawValue,
                  row.state == PendingWork.State.failed.rawValue else { return false }
            context.delete(row)
            if let payload = try raw(server, "outbox", id) { context.delete(payload) }
            return true
        }
    }
    func requeue(server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.state == "failed" else { throw StoreError.invalidTransition }
            row.state = PendingWork.State.waiting.rawValue; row.note = ""; row.unsettledAttempts = 0
            row.completed = nil; row.expiresAt = nil
        }
    }
    /// A first message created a conversation: later, never-sent messages behind it go there too.
    private func adopt(_ conversationID: String, from row: OutgoingMetadata, server: String) throws {
        let created = row.conversationID == nil
        var inherited = try work(server: server, id: row.identity)?.message
        row.conversationID = conversationID
        guard created, row.kind == "message" else { return }
        for successor in try laneRows(server, row.lane) where successor.sequence > row.sequence && !successor.attempted && successor.conversationID == nil && successor.kind == "message" {
            let chosen = try work(server: server, id: successor.identity)?.message
            successor.conversationID = conversationID; successor.omitCreationSettings = true
            successor.omitModel = chosen?.model == inherited?.model
            successor.omitEffort = chosen?.reasoningEffort == inherited?.reasoningEffort
            inherited = chosen
        }
    }
    /// A failed share joins its chat. The sheet and the app can both hold it, so a share that
    /// this phone already sends again stays as it is.
    func takeFailedShare(_ share: FailedShare, server: String) throws {
        let message = share.message
        let work = PendingWork(id: message.senderMessageId, created: Date(timeIntervalSince1970: Double(message.sentAtUnixMilliseconds) / 1000),
                               kind: .message, state: share.result == .retry ? .waiting : [.uncertain, .mayHaveArrived].contains(share.result) ? .sent : .failed, note: share.note, owner: share.owner, message: message)
        try transaction(server) {
            let earlier = try metadata(server, work.id)
            guard earlier == nil || earlier?.state == PendingWork.State.failed.rawValue else { return }
            let sequence = earlier?.sequence
            if earlier != nil { try delete(server: server, id: work.id) }
            let row = try insert(work, server: server, sequence: sequence)
            row.videoDelivery = try JSONEncoder().encode(VideoDeliveryState(uploads: share.uploads, frozenContent: share.sentContent))
            row.unsettledAttempts = share.result == .neverLeft ? 1 : 0
            row.attempted = share.result != .neverLeft
            if work.state == .sent { row.replyOutcomeKnown = true; row.note = "" }
        }
    }
    func replace(server: String, id: String, with replacement: PendingWork, capturedDraft: DraftCapture? = nil) throws {
        try transaction(server) {
            guard let original = try metadata(server, id), original.state == "failed" || original.deliveryUncertain, replacement.state == .waiting else { throw StoreError.invalidTransition }
            let next = try insert(try captureMessageDraft(replacement, server: server, capturedDraft: capturedDraft), server: server, sequence: original.sequence)
            next.lane = original.lane
            if replacement.message?.conversationId != nil {
                next.conversationID = original.conversationID
                next.omitCreationSettings = original.omitCreationSettings; next.omitModel = original.omitModel; next.omitEffort = original.omitEffort
            }
            if let payload = try raw(server, "outbox", id) { context.delete(payload) }
            context.delete(original)
        }
    }
    /// The ask stopped waiting before its answer landed. In one transaction the answer is
    /// settled and its words become an ordinary message in that conversation.
    func convertLateAnswer(server: String, id: String, message: PendingWork) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == "askAnswer", row.state == "waiting" else { throw StoreError.invalidTransition }
            try clearAcceptedAnswerDraft(server: server, id: id)
            row.state = PendingWork.State.sent.rawValue; row.completed = .now
            row.expiresAt = Self.expiry(row, state: .sent, completed: .now)
            if try metadata(server, message.id) == nil { try insert(message, server: server, sequence: row.sequence) }
        }
    }
    nonisolated static let expiryBatchLimit = 64
    @discardableResult
    func expire(server: String, now: Date = .now) throws -> [String] {
        try transaction(server) {
            let never = Date.distantFuture
            var query = FetchDescriptor<OutgoingMetadata>(predicate: #Predicate { $0.server == server && ($0.expiresAt ?? never) <= now }, sortBy: [SortDescriptor(\.expiresAt)])
            query.fetchLimit = Self.expiryBatchLimit
            let due = try context.fetch(query)
            for saved in try decisionSummaries(server: server) where saved.isOpenRefusal {
                try endEmptyRefusal(saved, server: server, now: now)
            }
            let files = Set(due.compactMap(\.audioFile))
            for row in due {
                if let payload = try raw(server, "outbox", row.identity) { context.delete(payload) }
                context.delete(row)
            }
            return Array(files)
        }
    }
    private func endEmptyRefusal(_ saved: Summary, server: String, now: Date) throws {
        guard let draftID = saved.draftID, try savedNote(server: server, id: draftID) == nil else { return }
        let box = try captureDraft(server: server, id: draftID)
        let emptied = [saved.completed ?? saved.created, box.text?.updated, box.attachments?.updated].compactMap { $0 }.max() ?? now
        if emptied.addingTimeInterval(Self.finishedLifetime) <= now { try delete(server: server, id: saved.id) }
    }
    nonisolated static func joinVoiceTranscript(_ transcript: String, to draft: String) -> String {
        let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !spoken.isEmpty else { return draft }
        guard !draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return spoken }
        return draft.last?.isWhitespace == true ? draft + spoken : draft + " " + spoken
    }
    @discardableResult
    func finishVoice(server: String, id: String, transcript: String, now: Date = .now) throws -> (draftID: String, text: String)? {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == "voice", let draftID = row.draftID else { throw StoreError.missingWork }
            guard row.state != "sent" else { return nil }
            let spoken = transcript.trimmingCharacters(in: .whitespacesAndNewlines)
            var updated: (draftID: String, text: String)?
            if !spoken.isEmpty {
                let draft = try raw(server, "draft", draftID).flatMap { String(data: $0.payload, encoding: .utf8) } ?? ""
                let text = Self.joinVoiceTranscript(spoken, to: draft)
                try writeDraft(text, server: server, id: draftID)
                updated = (draftID, text)
            }
            row.state = "sent"; row.note = ""; row.completed = now; row.audioFile = nil; row.expiresAt = now.addingTimeInterval(Self.finishedLifetime)
            return updated
        }
    }
    /// The words of these voice notes go to another draft, also when a recording still runs.
    func moveVoice(server: String, from old: String, to new: String) throws {
        let notes = try summaries(server: server, draftID: old).filter { $0.kind == PendingWork.Kind.voice.rawValue && $0.holdsDraft }
        guard !notes.isEmpty else { return }
        try transaction(server) {
            for note in notes {
                guard let row = try metadata(server, note.id), row.state != "sent" else { continue }
                row.draftID = new
                row.lane = OutgoingMetadata.lane(kind: .voice, conversationID: nil, ownerKey: nil, ticketID: nil, draftID: new, identity: note.id)
            }
        }
    }
    func retryVoice(server: String, id: String) throws {
        try transaction(server) {
            guard let row = try metadata(server, id), row.kind == "voice", ["waiting", "failed", "recording"].contains(row.state) else { throw StoreError.invalidTransition }
            row.state = "waiting"; row.note = ""; row.unsettledAttempts = 0; row.expiresAt = nil
        }
    }
    /// `beginAttempt` takes the same lock, so either the decision leaves the outbox or its submit
    /// begins.
    func removeUnsentDecision(server: String, id: String) throws -> Bool {
        try transaction(server) {
            guard let row = try metadata(server, id), Summary(row).canUndo else { return false }
            context.delete(row)
            if let payload = try raw(server, "outbox", id) { context.delete(payload) }
            return true
        }
    }
    func remove(server: String, ids: [String]) throws {
        guard !ids.isEmpty else { return }
        try transaction(server) {
            for id in ids { try delete(server: server, id: id) }
        }
    }
    private func savedNote(server: String, id: String) throws -> SavedNote? {
        let box = try captureDraft(server: server, id: id)
        return SavedNote(text: box.text.flatMap { String(data: $0.payload, encoding: .utf8) }, files: box.attachments?.payload)
    }
    private func emptyBox(server: String, id: String, now: Date) throws {
        if try raw(server, "draft", id) != nil { try writeDraft("", server: server, id: id, updated: now) }
        if try raw(server, "attachments", id) != nil { try writeAttachments(Data("[]".utf8), server: server, id: id, updated: now) }
    }
    func dismissDecision(server: String, id: String, now: Date = .now) throws {
        try transaction(server) {
            guard let saved = try summary(server: server, id: id), saved.isDecision, saved.refused else { return }
            if let draftID = saved.draftID { try emptyBox(server: server, id: draftID, now: now) }
            try delete(server: server, id: id)
        }
    }
    /// A version on screen takes a refused decision with its note only once: the row belongs to
    /// that version from then on, so no later one finds it.
    func returnDecision(server: String, to version: ProposalVersion, index: String, now: Date = .now) throws {
        try transaction(server) {
            func note(_ id: String) -> SavedNote? { try? savedNote(server: server, id: id) }
            guard let saved = try decisionSummaries(server: server, ticketID: version.ticketID).returned(to: version, note: note),
                  saved.version != version, let row = try metadata(server, saved.id) else { return }
            if saved.proposalCreatedAt != version.createdAt { row.note = ReturnedDecision.newerVersion; row.unsettledAttempts = 0 }
            row.proposalCreatedAt = version.createdAt; row.proposalID = version.proposalID
            row.expiresAt = now.addingTimeInterval(Self.finishedLifetime)
            guard let draftID = saved.draftID else { return }
            row.draftID = version.draftID
            if note(version.draftID) == nil, let taken = note(draftID) {
                try writeDraft(taken.text, server: server, id: version.draftID, updated: now)
                try writeAttachments(taken.files ?? Data("[]".utf8), server: server, id: version.draftID, updated: now)
            }
            try writeDraft(String(version.proposalID), server: server, id: index, updated: now)
            try emptyBox(server: server, id: draftID, now: now)
        }
    }
}
