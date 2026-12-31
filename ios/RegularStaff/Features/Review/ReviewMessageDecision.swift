import Foundation
import Observation

struct ReviewUnreadMessage: Decodable, Identifiable, Sendable {
    let sequence: Int
    let text: String?
    let content: [Piece]?
    /// The places of the live pages that have their answer.
    var answeredPages: [Int]? = nil
    var id: Int { sequence }
    var pieces: [Piece] { content ?? text.map { [Piece(piece: "text", text: $0)] } ?? [] }

    struct Piece: Decodable, Sendable {
        let piece: String
        var text: String? = nil
        var storedFileId: String? = nil
        var caption: String? = nil
        var mediaType: String? = nil
        var fileName: String? = nil
    }
}

fileprivate struct ReviewUnreadRun: Decodable, Sendable {
    let ownerReadThroughSequence: Int
    let messages: [ReviewUnreadMessage]
}

extension APIClient {
    private func unreadPath(_ id: String) -> String {
        "/api/conversation/conversations/\(id)/unread-messages"
    }

    fileprivate func reviewMessages(_ id: String) async throws -> ReviewUnreadRun {
        try await get(unreadPath(id))
    }

    /// What happened to a card that the queue dropped. Nil when the home did not answer.
    func howEnded(_ item: ReviewItem, reads: ReviewMessageReads) async -> String? {
        do {
            if item.isProposal { return try await ticket(item.ticketId).howEnded(item) }
            guard item.isMessage, let id = item.conversationId, let latest = item.latestOwnerMessageSequence else { return ReviewNotice.notWaiting }
            return try await reads.read(id, api: self).ownerReadThroughSequence >= latest ? "You read this on another device." : ReviewNotice.notWaiting
        } catch let error as APIError where error.meansTicketDeleted { return "This task was deleted." }
        catch { return nil }
    }

    @MainActor fileprivate func savedReviewMessages(_ id: String, after mark: Int) -> [ReviewUnreadMessage] {
        if let run: ReviewUnreadRun = cached(unreadPath(id)) {
            // The saved queue can be newer than this answer.
            return run.messages.filter { $0.sequence > mark }
        }

        // Only the local cache predates the new read. The old key included the queue mark.
        struct SavedPage: Decodable {
            struct Row: Decodable {
                struct Payload: Decodable {
                    let text: String?
                    let content: [ReviewUnreadMessage.Piece]?
                }
                let sequence: Int
                let kind: String
                let payload: Payload
            }
            let events: [Row]
        }
        let page: SavedPage? = cached("/api/conversation/conversations/\(id)/events",
                                      query: [.init(name: "after", value: String(mark))])
        return (page?.events ?? []).filter { $0.kind == "message_to_owner" && $0.sequence > mark }
            .sorted { $0.sequence < $1.sequence }
            .map { ReviewUnreadMessage(sequence: $0.sequence, text: $0.payload.text, content: $0.payload.content) }
    }
    func currentConversation(_ owner: ConversationOwner) async throws -> String? {
        switch owner {
        case .chief: return try await chiefConversation().conversationId
        case .ticket(let id): return try await ticket(id).conversationId
        case .manager(let id): return try await manager(id).manager.conversationId
        }
    }
}

/// One refresh owns this batch. Keep the result until every card has read it,
/// even when the response arrives before the next card starts.
@MainActor final class ReviewMessageReads {
    private var runs: [URL: Task<ReviewUnreadRun, Error>] = [:]

    fileprivate func read(_ id: String, api: APIClient) async throws -> ReviewUnreadRun {
        let key = try api.url("/api/conversation/conversations/\(id)/unread-messages")
        if let task = runs[key] { return try await task.value }
        let task = Task { try await api.reviewMessages(id) }
        runs[key] = task
        return try await task.value
    }
}

@MainActor @Observable final class ReviewMessageDecision {
    let composer: ComposerDraft
    let pages = ChatPages()
    /// The box holds all waiting messages of the conversation, not one that arrived in view.
    let together: Bool
    private var members: [ReviewItem] = []
    /// No number stands for a whole unread run.
    private var sequences: [Int?] { members.isEmpty ? [item?.messageSequence] : members.map(\.messageSequence) }
    var holdsDraft: Bool { waits(after: []) }
    /// The own boxes that messages of this box had, by message, while something in them is not done.
    @ObservationIgnored private var joined: [Int: ReviewMessageDecision] = [:]
    func join(_ own: ReviewMessageDecision, of item: ReviewItem) {
        if together, !own.together, let sequence = item.messageSequence { joined[sequence] = own }
    }
    /// A reply or a file is still on its way out of one of the boxes, or into it.
    var movesDrafts: Bool {
        composer.sending || joined.values.contains { $0.composer.sending || $0.composer.importsInFlight > 0 }
    }
    /// What the own boxes of the messages still hold comes into this box.
    func gather() {
        guard together, !composer.sending, !accepted else { return }
        for sequence in sequences.compactMap({ $0 }).sorted() {
            if let own = joined[sequence] {
                // The words go with that reply. If it cannot be saved, they come here with the reason.
                if own.composer.sending || own.accepted { continue }
                if let problem = own.sendError { sendError = problem }
                if own.composer.importsInFlight == 0 { joined[sequence] = nil }
            }
            composer.take(Self.draftID(item?.conversationId, sequence))
        }
    }
    private func waits(after answers: [AnsweredPage], typedReply: Bool = false) -> Bool {
        sequences.contains { waits($0, after: answers, typedReply: typedReply) }
    }
    private func waits(_ sequence: Int?, after answers: [AnsweredPage], typedReply: Bool = false) -> Bool {
        pages.reviewWork(sequence).waitsAfter(Set(answers.filter { $0.sequence == sequence }.map(\.place)),
                                              typedReply: typedReply, answering: !answers.isEmpty)
    }
    var replyAnswers: ReplyAnswers {
        guard let api, let item, let owner = item.owner, !historical else { return .init() }
        let server = LocalStore.server(api.baseURL)
        let scopes = (members.isEmpty ? [item] : members).map { AnswersScope(server: server, owner: owner, reviewMessageID: $0.id) }
        let exact = sequences.compactMap { $0 }
        return pages.reply(in: scopes, conversationID: item.conversationId, only: exact.isEmpty ? nil : Set(exact))
    }
    @ObservationIgnored private let savedWork: ((String) -> [PendingWork])?
    @ObservationIgnored private let refreshSavedWork: (String) -> Void
    init(together: Bool = false, composer: ComposerDraft = ComposerDraft(), savedWork: ((String) -> [PendingWork])? = nil,
         refreshSavedWork: @escaping (String) -> Void = { _ in }) {
        self.together = together
        self.composer = composer
        self.savedWork = savedWork
        self.refreshSavedWork = refreshSavedWork
        pages.reviewComposer = composer
    }
    private func saved(_ server: String) -> [PendingWork] {
        if let savedWork { return savedWork(server) }
        guard let id = item?.conversationId else { return [] }
        let summaries = (try? LocalStore.shared.outgoing.replySummaries(server: server, conversationID: id)) ?? []
        guard let latest = summaries.last(where: { matches($0.finishedSequence ?? $0.ownerReadThroughSequence) }) else { return [] }
        return [Outbox.shared.work(server, id: latest.id)].compactMap { $0 }
    }
    private func matches(_ sequence: Int?) -> Bool {
        if together { return sequence != nil && sequences.contains(sequence) }
        guard let exact = item?.messageSequence else { return sequence != nil }
        return sequence == exact
    }
    private var draftID: String { together ? Self.draftID(item?.conversationId, nil) : Self.draftID(item?.conversationId, item?.messageSequence) }
    private static func draftID(_ conversation: String?, _ sequence: Int?) -> String {
        let base = "review-message:\(conversation ?? "")"
        return sequence.map { "\(base):\($0)" } ?? base
    }
    private(set) var messages: [ReviewUnreadMessage] = []
    var loaded = false
    private var addressCurrent: Bool?
    var historical: Bool { !(addressCurrent ?? item?.addressCurrent ?? true) }
    /// Address authority changes independently of the frozen displayed unread run.
    /// A message read that started earlier must not replace this current authority.
    func updateAddressCurrent(_ current: Bool) { addressCurrent = current }
    var busy: Bool { (loading && !loaded) || composer.sending }
    private var loading = false
    var error: String?
    private(set) var sendError: String?
    var attemptID: String?
    private var locallySavedReply: (id: String, revision: Int?)?
    private var api: APIClient?
    private var item: ReviewItem?
    /// A matching mark can still hide new arrivals. Refresh again on presentation.
    private(set) var loadedMark: Int?
    /// When the read behind the messages started.
    private var readStarted: ContinuousClock.Instant?
    func isCurrent(for item: ReviewItem) -> Bool {
        if together { return loaded && Set(messages.map(\.sequence)).isSuperset(of: sequences.compactMap { $0 }) }
        return loaded && (item.messageSequence == through || loadedMark == item.ownerReadThroughSequence)
    }
    var through: Int { messages.last?.sequence ?? 0 }
    /// The newest message that was there when the card opened.
    private var openedThrough: Int?
    /// The first message of each run that came in while the card was open.
    private var lateStarts: [Int] = []
    /// The messages that came in together. The first run is there when the card opens, and can be empty.
    var runs: [[ReviewUnreadMessage]] {
        let bounds = [Int.min] + lateStarts + [Int.max]
        return zip(bounds, bounds.dropFirst()).map { start, end in messages.filter { $0.sequence >= start && $0.sequence < end } }
    }
    /// Only the visible card records a presentation, because read-ahead and artifacts can load
    /// messages the owner has never seen. A late message counts once its end was on the screen.
    private(set) var presentedThrough: Int?
    func present(through: Int) { presentedThrough = max(presentedThrough ?? 0, through) }
    /// Offline, before a read works, Mark read reads only through the newest message to the owner
    /// when the saved view was built, so a later message stays unread. A read run always wins.
    private(set) var windowBound: Int?
    var markReadThrough: Int { presentedThrough ?? windowBound ?? 0 }
    /// What Skip covers: the run on screen, or the window's bound before any read. A message
    /// that arrives while the card is open stays new.
    var skipThrough: Int { markReadThrough }
    private(set) var attempt: PendingWork?
    @ObservationIgnored private var attemptFact: OutgoingStore.Summary?
    func refreshAttempt() {
        guard let api, let attemptID else { attempt = nil; attemptFact = nil; returnedWords = nil; unconfirmed = nil; return }
        let server = LocalStore.server(api.baseURL)
        let fact = try? LocalStore.shared.outgoing.summary(server: server, id: attemptID)
        if let savedWork {
            attempt = savedWork(server).first { $0.id == attemptID }
        } else if fact != attemptFact || attempt == nil {
            attempt = Outbox.shared.work(server, id: attemptID)
        } else if attemptState(fact) == (returnedWords?.undelivered ?? unconfirmed?.undelivered) { return }
        attemptFact = fact
        let state = attemptState(fact)
        unconfirmed = state.flatMap { state in
            state.unconfirmed ? UnconfirmedMessage(id: attemptID, text: attempt?.displayText ?? "", undelivered: state) : nil
        }
        returnedWords = state.flatMap { state in
            state.unconfirmed ? nil : ReturnedWords(undelivered: state, content: attempt?.message?.content ?? [])
        }
        stateChange.schedule(fact?.nextMessageState(after: .now, hasFiles: false)) { [weak self] in self?.refreshAttempt() }
        if let attempt, returnedWords != nil, let message = attempt.message,
           composer.draft.isEmpty, composer.attachments.isEmpty {
            let draft = try? LocalStore.shared.record(server: server, kind: "draft", id: draftID)
            if let completed = attempt.completed, let draft, draft.updatedAt > completed { return }
            restoreDraft(from: message)
        }
    }

    @ObservationIgnored private let stateChange = MessageStateChange()
    /// The refused reply whose words are back in the box.
    private(set) var returnedWords: ReturnedWords?
    /// The reply that possibly arrived. It stands above the box, which is free.
    private(set) var unconfirmed: UnconfirmedMessage?
    private func attemptState(_ fact: OutgoingStore.Summary?) -> Undelivered? {
        guard let attempt else { return nil }
        if let fact { return fact.messageState(banner: nil, now: .now, missingFile: attempt.hasMissingFile).undelivered.map { $0.unconfirmed ? $0 : $0.at(.box) } }
        return attempt.state == .failed ? Undelivered(cause: .refused, note: attempt.note, place: .box) : nil
    }
    private var needsAction: Bool { attemptFact.map { $0.comesBack(now: .now) } ?? (attempt?.state == .failed) }

    /// The menu's Dismiss. The words in the box stay.
    func dismissAttempt() {
        guard let api, let attemptID else { return }
        do { try Outbox.shared.removeFailed(attemptID, server: LocalStore.server(api.baseURL)) }
        catch { sendError = error.localizedDescription; return }
        self.attemptID = nil
        refreshAttempt()
    }
    /// Sends the reply that possibly arrived once more, after a tap. A new draft in the box stays.
    func sendAgain(onSave: @escaping (Int) -> Void) async {
        guard let api, let unconfirmed, let through = attempt?.finishedSequence ?? attempt?.message?.ownerReadThroughSequence, !busy else { return }
        composer.sending = true; sendError = nil
        defer { composer.sending = false }
        guard let next = await Outbox.shared.retry(unconfirmed.id, api: api) else {
            sendError = Outbox.shared.store.saveError ?? "The reply could not be saved."
            return
        }
        didSaveReply(next, revision: nil, server: LocalStore.server(api.baseURL), through: through, onSave: onSave)
    }

    /// This presentation can leave on its own save. A restored reply can only close
    /// a card if it covers the entire unread run, including the latest queue facts.
    var acceptedReplyThrough: Int? {
        guard let attempt, !needsAction, let bound = attempt.finishedSequence ?? attempt.message?.ownerReadThroughSequence else { return nil }
        if attempt.id == locallySavedReply?.id { return bound }
        if together { return finishesAll(attempt) ? bound : nil }
        let latest = max(through, item?.latestOwnerMessageSequence ?? 0)
        return latest > 0 && bound >= latest ? bound : nil
    }
    var accepted: Bool { acceptedReplyThrough != nil }
    private func finished(by reply: PendingWork) -> Set<Int> {
        if let one = reply.finishedSequence { return [one] }
        if let several = reply.message?.ownerFinishedSequences, !several.isEmpty { return Set(several) }
        let bound = reply.message?.ownerReadThroughSequence ?? 0
        return Set(sequences.compactMap { $0 }.filter { $0 <= bound })
    }
    private func finishesAll(_ reply: PendingWork) -> Bool { finished(by: reply).isSuperset(of: sequences.compactMap { $0 }) }
    private var markedRead: Set<Int>?
    /// This box has its own reply or read mark.
    var hasFinished: Bool { markedRead != nil || accepted }
    /// Whether the read mark or the saved reply of this box finishes the message.
    func finishes(_ item: ReviewItem) -> Bool {
        guard let sequence = item.messageSequence else { return true }
        return (markedRead ?? attempt.map { finished(by: $0) } ?? []).contains(sequence)
    }

    /// A run read before the card came on screen reads again, because messages can join it after
    /// a read-ahead. Mark read waits for the new read, and a reply uses the presentation that was
    /// on screen at the tap.
    func load(item: ReviewItem, members: [ReviewItem] = [], api: APIClient, shownAt: ContinuousClock.Instant? = nil,
              reads: ReviewMessageReads = ReviewMessageReads()) async {
        if shownAt != nil, openedThrough == nil { openedThrough = max(through, item.latestOwnerMessageSequence ?? 0) }
        await settled()
        guard !Task.isCancelled else { return }
        let joined = Set(members.map(\.id)).subtracting(self.members.map(\.id))
        if together, let owner = item.owner { hold(members, first: item, owner: owner, api: api) }
        if isCurrent(for: item), let readStarted, shownAt.map({ readStarted >= $0 }) ?? true { return }
        guard let id = item.conversationId, let owner = item.owner else { return }
        let first = !loaded
        loading = true
        defer { loading = false }
        self.api = api; self.item = item
        let started = ContinuousClock.now
        refreshSavedWork(LocalStore.server(api.baseURL))
        if !loaded, !together {
            composer.restore(owner: owner, api: api, draftID: draftID)
        }
        let incoming: [ReviewUnreadMessage]
        var note: String?
        do {
            let run = try await reads.read(id, api: api)
            guard !Task.isCancelled else { return }
            // The phone's own reply or read mark can still be on its way to the server.
            loadedMark = max(run.ownerReadThroughSequence, item.ownerReadThroughSequence)
            incoming = run.messages.filter { $0.sequence > item.ownerReadThroughSequence && matches($0.sequence) }
        } catch {
            guard !Task.isCancelled else { return }
            loadedMark = nil
            note = ServerReadFailure.note(error)
            self.error = note
            if !messages.isEmpty { return }
            incoming = api.savedReviewMessages(id, after: item.ownerReadThroughSequence).filter { matches($0.sequence) }
            guard !incoming.isEmpty else {
                // A failed refresh cannot confirm an empty read-ahead.
                loaded = false
                if note == nil || error is URLError {
                    // Mark read never finishes several messages that the box cannot show.
                    if windowBound == nil, members.count < 2, let bound = item.latestOwnerMessageSequence,
                       bound > item.ownerReadThroughSequence { windowBound = bound }
                } else {
                    windowBound = nil
                }
                return
            }
        }
        windowBound = nil
        if let shown = presentedThrough, shown > 0 {
            // A second device can advance the server mark while this card stays open.
            let last = together ? 0 : through, held = Set(messages.map(\.sequence))
            let newer = incoming.filter { $0.sequence > last && !held.contains($0.sequence) }
            if let late = newer.first(where: { $0.sequence > openedThrough ?? .max }) { lateStarts.append(late.sequence) }
            messages = (messages + newer).sorted { $0.sequence < $1.sequence }
        } else {
            messages = incoming
            if let openedThrough { self.openedThrough = max(openedThrough, through) }
        }
        // The refused reply of a message can come back with it.
        if first || (together && !joined.isEmpty && attemptID == nil) {
            let server = LocalStore.server(api.baseURL)
            refreshSavedWork(server)
            attemptID = saved(server).last {
                $0.message?.conversationId == id && matches($0.finishedSequence ?? $0.message?.ownerReadThroughSequence)
            }?.id
            refreshAttempt()
            if let attempt, !needsAction, let message = attempt.message {
                if accepted { restoreDraft(from: message) }
                else if composer.draft == message.content.compactMap(\.text).joined(separator: "\n"),
                        composer.attachments == message.content.filter({ $0.piece != "text" }) {
                    clearAcceptedDraft()
                }
            }
        }
        loaded = true; readStarted = started; error = note
    }
    /// The messages that stand in the box now. The words and files of their own boxes come with them.
    private func hold(_ members: [ReviewItem], first: ReviewItem, owner: ConversationOwner, api: APIClient) {
        self.api = api; item = first
        if self.members != members { self.members = members }
        let sequences = Set(members.compactMap(\.messageSequence))
        if messages.contains(where: { !sequences.contains($0.sequence) }) { messages.removeAll { !sequences.contains($0.sequence) } }
        composer.restore(owner: owner, api: api, draftID: draftID)
        joined = joined.filter { sequences.contains($0.key) }
        gather()
    }
    private func settled() async {
        while loading {
            do { try await Task.sleep(for: .milliseconds(40)) } catch { return }
        }
    }
    /// Reserve the shared action and capture its destination and boundary in the tap.
    @discardableResult
    func send(destinationIsCurrent: @escaping () -> Bool = { true },
              onSave: @escaping (Int) -> Void = { _ in }) -> Task<Bool, Never>? {
        guard let api, let item, let owner = item.owner, let id = item.conversationId,
              loaded, !messages.isEmpty, !historical, destinationIsCurrent(), !busy, !accepted,
              !composer.preparingPhoto, !composer.hasPendingVoice else { return nil }
        let returned = returnedWords == nil ? nil : attempt
        // The refused reply finishes only the messages of its time.
        let refused = together && returned.map({ finishesAll($0) }) == false ? nil : returned
        let finishes = messages.map(\.sequence)
        let through = together ? self.through : item.messageSequence ?? refused?.message?.ownerReadThroughSequence ?? presentedThrough ?? 0
        let server = LocalStore.server(api.baseURL)
        let text = composer.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        let answers = replyAnswers
        guard !text.isEmpty || !composer.attachments.isEmpty || !answers.tiles.isEmpty else { return nil }
        composer.sending = true
        sendError = nil
        return Task {
            defer { composer.sending = false }
            let content: [ConversationSend.Piece]
            do { content = try await composer.preparedContent() }
            catch is CancellationError { return false }
            catch { sendError = error.localizedDescription; return false }
            let revision = composer.editCount
            guard !Task.isCancelled, !historical, self.item?.conversationId == id, self.item?.owner == owner,
                  destinationIsCurrent(), answers == replyAnswers else { return false }
            if let refused {
                // Replace a refusal with the current draft under a new ID, retaining its read boundary.
                guard let replacement = await Outbox.shared.retry(refused.id, api: api, content: answers.including(content), pages: answers.pages) else {
                    sendError = Outbox.shared.store.saveError ?? "The reply could not be saved."
                    return false
                }
                didSaveReply(replacement, revision: revision, server: server, through: through, onSave: onSave)
                return true
            }
            let messageID = UUID().uuidString
            var message = ConversationSend(conversationId: id, content: content,
                senderMessageId: messageID, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), ownerReadThroughSequence: item.hasOlderMessage ? 0 : through)
            message.mode = "steer"
            answers.attach(to: &message)
            let partial = waits(after: answers.pages, typedReply: !content.isEmpty)
            if partial {
                message.ownerReadThroughSequence = 0
                // Answers alone finish only their own messages while another form in the box waits.
                message.ownerFinishedSequences = finishes.filter { sequence in
                    answers.pages.contains { $0.sequence == sequence } && !waits(sequence, after: answers.pages)
                }
            } else if together, members.count > 1 {
                message.ownerReadThroughSequence = through
                message.ownerFinishedSequences = finishes
            }
            let one = together ? (finishes.count == 1 ? finishes[0] : nil) : item.messageSequence
            let work = PendingWork(id: messageID, created: .now, kind: .message, owner: owner, message: message,
                                   finishedSequence: partial ? nil : one)
            do {
                try Outbox.shared.enqueue(work, api: api)
                if let returned { try? Outbox.shared.removeFailed(returned.id, server: server) }
                if partial {
                    pages.readSent(server: server, conversationID: id, store: .shared)
                    let next = sequences.first { !pages.reviewWork($0).forms.isEmpty }
                    pages.revealRemainingAnswer(next ?? item.messageSequence)
                    if revision == composer.editCount { composer.draft = ""; composer.attachments = [] }
                } else {
                    didSaveReply(messageID, revision: revision, server: server, through: through, onSave: onSave)
                }
                return true
            } catch { sendError = error.localizedDescription; return false }
        }
    }
    private func didSaveReply(_ id: String, revision: Int?, server: String, through: Int, onSave: (Int) -> Void) {
        attemptID = id
        locallySavedReply = (id, revision)
        refreshSavedWork(server)
        refreshAttempt()
        onSave(through)
    }
    private func restoreDraft(from message: ConversationSend) {
        let words = message.content.compactMap(\.text).joined(separator: "\n")
        composer.draft = message.answeredPages.isEmpty && replyAnswers.tiles.isEmpty ? words : ReplyAnswers.split(words).words
        composer.attachments = message.content.filter { $0.piece != "text" }
    }
    /// Finishes the messages that the box shows, and no other.
    func finishShown(_ items: [ReviewItem], api: APIClient) throws {
        let shown = Set(messages.map(\.sequence))
        for item in items {
            guard let sequence = item.messageSequence, !together || shown.contains(sequence) else { continue }
            try finishMessage(item, sequence: sequence, api: api)
            markedRead = (markedRead ?? []).union([sequence])
        }
    }
    private func finishMessage(_ item: ReviewItem, sequence: Int, api: APIClient) throws {
        try Outbox.shared.enqueue(PendingWork(id: UUID().uuidString, created: .now, kind: .markRead, owner: item.owner,
            readConversationID: item.conversationId, readThroughSequence: 0, finishedSequence: sequence), api: api)
        if let owner = item.owner { composer.moveToMessageBox(of: owner) }
    }

    func markRead(through: Int) async -> Bool {
        await settled()
        guard let api, let id = item?.conversationId, through > 0, !busy, !accepted else { return false }
        do {
            if let item, item.messageSequence != nil {
                try finishShown(members.isEmpty ? [item] : members, api: api)
            } else {
                try await Outbox.shared.enqueueMarkRead(owner: item?.owner, conversationID: id, through: through, api: api)
            }
            return true
        }
        catch { self.error = error.localizedDescription; return false }
    }
    func clearAcceptedDraft() {
        // The card can finish its exit after the same reply comes back refused.
        refreshAttempt()
        guard let attempt, !needsAction else { return }
        if let saved = locallySavedReply, saved.id == attempt.id, saved.revision != composer.editCount { return }
        composer.draft = ""
        composer.attachments = []
    }
}

/// The card and an artifact opened from it each own one on the card's shared
/// ReviewMessageDecision, so a covered card never finishes for the screen on top.
@MainActor @Observable final class ReviewMessageActions {
    var capturing = false
    private(set) var finished = false
    func locks(_ decision: ReviewMessageDecision) -> Bool { decision.busy || capturing || finished }

    func markRead(_ decision: ReviewMessageDecision, onResolve: @escaping Resolution,
                  feedback: @escaping (Bool) -> Void) {
        let through = decision.markReadThrough
        Task {
            let saved = await decision.markRead(through: through)
            feedback(saved)
            if saved { finish(onResolve: onResolve, coverage: .messages(through: through)) }
        }
    }

    typealias Resolution = (ReviewQueue.Coverage, (() -> Void)?) -> Void
    func finish(onResolve: Resolution, coverage: ReviewQueue.Coverage = .card, afterExit: (() -> Void)? = nil) {
        guard !finished else { return }
        finished = true
        onResolve(coverage, afterExit)
    }
}
