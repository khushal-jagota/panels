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
    var holdsDraft: Bool { pages.reviewWork(item?.messageSequence).waitsAfter([]) }
    var replyAnswers: ReplyAnswers {
        guard let api, let item, let owner = item.owner, !historical else { return .init() }
        let scope = AnswersScope(server: LocalStore.server(api.baseURL), owner: owner, reviewMessageID: item.id)
        return pages.reply(in: scope, conversationID: item.conversationId, only: item.messageSequence)
    }
    @ObservationIgnored private let savedWork: ((String) -> [PendingWork])?
    @ObservationIgnored private let refreshSavedWork: (String) -> Void
    init(composer: ComposerDraft = ComposerDraft(), savedWork: ((String) -> [PendingWork])? = nil,
         refreshSavedWork: @escaping (String) -> Void = { _ in }) {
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
        guard let exact = item?.messageSequence else { return sequence != nil }
        return sequence == exact
    }
    private var draftID: String {
        let base = "review-message:\(item?.conversationId ?? "")"
        return item?.messageSequence.map { "\(base):\($0)" } ?? base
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
    func isCurrent(for item: ReviewItem) -> Bool { loaded && (item.messageSequence == through || loadedMark == item.ownerReadThroughSequence) }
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
        let latest = max(through, item?.latestOwnerMessageSequence ?? 0)
        return latest > 0 && bound >= latest ? bound : nil
    }
    var accepted: Bool { acceptedReplyThrough != nil }

    /// A run read before the card came on screen reads again, because messages can join it after
    /// a read-ahead. Mark read waits for the new read, and a reply uses the presentation that was
    /// on screen at the tap.
    func load(item: ReviewItem, api: APIClient, shownAt: ContinuousClock.Instant? = nil,
              reads: ReviewMessageReads = ReviewMessageReads()) async {
        if shownAt != nil, openedThrough == nil { openedThrough = max(through, item.latestOwnerMessageSequence ?? 0) }
        await settled()
        guard !Task.isCancelled else { return }
        if isCurrent(for: item), let readStarted, shownAt.map({ readStarted >= $0 }) ?? true { return }
        guard let id = item.conversationId, let owner = item.owner else { return }
        let first = !loaded
        loading = true
        defer { loading = false }
        self.api = api; self.item = item
        let started = ContinuousClock.now
        refreshSavedWork(LocalStore.server(api.baseURL))
        if !loaded {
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
                    if windowBound == nil, let bound = item.latestOwnerMessageSequence,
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
            let last = through
            let newer = incoming.drop { $0.sequence <= last }
            if let late = newer.first(where: { $0.sequence > openedThrough ?? .max }) { lateStarts.append(late.sequence) }
            messages.append(contentsOf: newer)
        } else {
            messages = incoming
            if let openedThrough { self.openedThrough = max(openedThrough, through) }
        }
        if first {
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
        let refused = returnedWords == nil ? nil : attempt
        let through = item.messageSequence ?? refused?.message?.ownerReadThroughSequence ?? presentedThrough ?? 0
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
            let partial = pages.reviewWork(item.messageSequence).waitsAfter(Set(answers.pages.map(\.place)), typedReply: !content.isEmpty)
            if partial {
                message.ownerReadThroughSequence = 0
                message.ownerFinishedSequences = []
            }
            let work = PendingWork(id: messageID, created: .now, kind: .message, owner: owner, message: message,
                                   finishedSequence: partial ? nil : item.messageSequence)
            do {
                try Outbox.shared.enqueue(work, api: api)
                if partial {
                    pages.readSent(server: server, conversationID: id, store: .shared)
                    pages.revealRemainingAnswer(item.messageSequence)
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
    func finishMessage(_ item: ReviewItem, sequence: Int, api: APIClient) throws {
        try Outbox.shared.enqueue(PendingWork(id: UUID().uuidString, created: .now, kind: .markRead, owner: item.owner,
            readConversationID: item.conversationId, readThroughSequence: 0, finishedSequence: sequence), api: api)
        if let owner = item.owner { composer.moveToMessageBox(of: owner) }
    }

    func markRead(through: Int) async -> Bool {
        await settled()
        guard let api, let id = item?.conversationId, through > 0, !busy, !accepted else { return false }
        do {
            if let item, let sequence = item.messageSequence {
                try finishMessage(item, sequence: sequence, api: api)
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
