import Foundation
import Observation

struct ReviewUnreadMessage: Decodable, Identifiable, Sendable {
    let sequence: Int
    let text: String?
    let content: [Piece]?
    var id: Int { sequence }
    var pieces: [Piece] { content ?? text.map { [Piece(piece: "text", text: $0)] } ?? [] }

    struct Piece: Decodable, Sendable {
        let piece: String
        var text: String? = nil
        var storedFileId: String? = nil
        var mediaType: String? = nil
        var fileName: String? = nil
    }
}

private struct ReviewUnreadRun: Decodable, Sendable {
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

@MainActor @Observable final class ReviewMessageDecision {
    let composer: ConversationModel
    @ObservationIgnored private let savedWork: ((String) -> [PendingWork])?
    @ObservationIgnored private let refreshSavedWork: (String) -> Void
    init(composer: ConversationModel = ConversationModel(), savedWork: ((String) -> [PendingWork])? = nil,
         refreshSavedWork: @escaping (String) -> Void = { _ in }) {
        self.composer = composer
        self.savedWork = savedWork
        self.refreshSavedWork = refreshSavedWork
    }
    private func saved(_ server: String) -> [PendingWork] {
        if let savedWork { return savedWork(server) }
        guard let id = item?.conversationId else { return [] }
        let summaries = (try? LocalStore.shared.outgoing.replySummaries(server: server, conversationID: id)) ?? []
        guard let latest = summaries.last else { return [] }
        return [Outbox.shared.work(server, id: latest.id)].compactMap { $0 }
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
    private var loadedMark: Int?
    /// When the read behind the messages started.
    private var readStarted: ContinuousClock.Instant?
    func isCurrent(for item: ReviewItem) -> Bool { loaded && loadedMark == item.ownerReadThroughSequence }
    var through: Int { messages.last?.sequence ?? 0 }
    /// Only the visible card records a presentation. Read-ahead and artifacts can load
    /// messages that the owner has never seen.
    private(set) var presentedThrough: Int?
    func present(through: Int) { presentedThrough = through }
    /// Offline, before a read works, use the newest message to the owner when the
    /// saved view was built. The card shows only its title and recap, and Mark read reads
    /// through this bound, so a later message stays unread. A read run always wins.
    private(set) var windowBound: Int?
    /// What Mark read acknowledges: the displayed run, or the window's bound before any read.
    var markReadThrough: Int { presentedThrough ?? windowBound ?? 0 }
    /// What Skip covers: the run on screen, or the window's bound before any read. A message
    /// that arrives while the card is open stays new.
    var skipThrough: Int { markReadThrough }
    private(set) var attempt: PendingWork?
    @ObservationIgnored private var attemptFact: OutgoingStore.Summary?
    func refreshAttempt() {
        guard let api, let attemptID else { attempt = nil; return }
        let server = LocalStore.server(api.baseURL)
        if let savedWork {
            attempt = savedWork(server).first { $0.id == attemptID }
        } else {
            let fact = try? LocalStore.shared.outgoing.summary(server: server, id: attemptID)
            guard fact != attemptFact else { return }
            attemptFact = fact
            attempt = Outbox.shared.work(server, id: attemptID)
        }
        if let attempt, attempt.state == .failed, let message = attempt.message,
           composer.draft.isEmpty, composer.attachments.isEmpty {
            let draftID = "review-message:\(message.conversationId ?? "")"
            let draft = try? LocalStore.shared.record(server: server, kind: "draft", id: draftID)
            if let completed = attempt.completed, let draft, draft.updatedAt > completed { return }
            restoreDraft(from: message)
        }
    }

    /// This presentation can leave on its own save. A restored reply can only close
    /// a card if it covers the entire unread run, including the latest queue facts.
    var acceptedReplyThrough: Int? {
        guard let attempt, attempt.state != .failed, let bound = attempt.message?.ownerReadThroughSequence else { return nil }
        if attempt.id == locallySavedReply?.id { return bound }
        let latest = max(through, item?.latestOwnerMessageSequence ?? 0)
        return latest > 0 && bound >= latest ? bound : nil
    }
    var accepted: Bool { acceptedReplyThrough != nil }

    /// The queue supplies the address and whether it is still the
    /// owner's current conversation, so the unread run is the only read. A read
    /// already in flight is awaited rather than repeated.
    ///
    /// `shownAt` is when the card came on screen. A run read before then reads again,
    /// because messages can join it after a read-ahead. The earlier run stays on screen
    /// meanwhile. Mark read waits for the new read, and a reply uses the presentation
    /// that was on screen at the tap.
    func load(item: ReviewItem, api: APIClient, shownAt: ContinuousClock.Instant? = nil) async {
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
            composer.conversationID = id
            composer.restore(owner: owner, api: api, draftID: "review-message:\(id)", savedWork: self.saved(LocalStore.server(api.baseURL)))
            composer.deliveryMode = "steer"
        }
        let incoming: [ReviewUnreadMessage]
        var note: String?
        do {
            let run = try await api.reviewMessages(id)
            guard !Task.isCancelled else { return }
            loadedMark = run.ownerReadThroughSequence
            incoming = run.messages
        } catch {
            guard !Task.isCancelled else { return }
            loadedMark = nil
            // The connection banner covers outages. A server fault stays beside the copy.
            note = ServerReadFailure.note(error)
            self.error = note
            if !messages.isEmpty { return }
            incoming = api.savedReviewMessages(id, after: item.ownerReadThroughSequence)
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
            if let newest = incoming.last, newest.sequence > last {
                messages.append(contentsOf: incoming.drop(while: { $0.sequence <= last }))
            }
        } else {
            messages = incoming
        }
        if first {
            let server = LocalStore.server(api.baseURL)
            refreshSavedWork(server)
            attemptID = saved(server).last {
                $0.message?.conversationId == id && $0.message?.ownerReadThroughSequence != nil
            }?.id
            refreshAttempt()
            if let attempt, attempt.state != .failed, let message = attempt.message {
                if accepted { restoreDraft(from: message) }
                else if composer.draft == message.content.compactMap(\.text).joined(separator: "\n"),
                        composer.attachments == message.content.filter({ $0.piece != "text" }) {
                    clearAcceptedDraft()
                }
            }
        }
        loaded = true; readStarted = started; error = note
    }
    /// Waits for a read in flight for subsequent reads and Mark read.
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
              !composer.preparingPhoto else { return nil }
        let refused = attempt.flatMap { $0.state == .failed ? $0 : nil }
        let through = refused?.message?.ownerReadThroughSequence ?? presentedThrough ?? 0
        let server = LocalStore.server(api.baseURL)
        let retryOriginal = refused.map {
            (try? LocalStore.shared.outgoing.summary(server: server, id: $0.id))??.mayHaveReachedServer == true
        } ?? false
        let text = composer.draft.trimmingCharacters(in: .whitespacesAndNewlines)
        guard retryOriginal || !text.isEmpty || !composer.attachments.isEmpty else { return nil }
        composer.sending = true
        sendError = nil
        return Task {
            defer { composer.sending = false }
            // This reply may already be on the server, so Try Again sends it as it
            // was, under its own ID, as the conversation's Try Again does.
            var content: [ConversationSend.Piece]?
            if !retryOriginal {
                do { content = try await composer.preparedContent() }
                catch is CancellationError { return false }
                catch { sendError = error.localizedDescription; return false }
            }
            // A retry of uncertain delivery sends the original, even if the person
            // already typed a different draft. The card must leave those edits alone.
            let current = (text.isEmpty ? [] : [ConversationSend.Piece(text: text)]) + composer.attachments
            let revision = retryOriginal && refused?.message?.content != current ? nil : composer.composerRevision
            // A resend names the refused row, so the view folds it away.
            var refusedRow: Int?
            if let refused, !retryOriginal {
                refusedRow = (try? await api.conversationReceipts(id, messageIDs: [refused.id]))?
                    .first { $0.senderMessageId == refused.id && $0.fate == "prompt_refused" }?.sourceSequence
            }
            guard !Task.isCancelled, !historical, self.item?.conversationId == id, self.item?.owner == owner,
                  destinationIsCurrent() else { return false }
            if let refused {
                // Replace a refusal with the current draft under a new ID, retaining its read boundary.
                guard let replacement = await Outbox.shared.retry(refused.id, api: api, content: content, reconcilesSequence: refusedRow) else {
                    sendError = Outbox.shared.store.saveError ?? "The reply could not be saved."
                    return false
                }
                didSaveReply(replacement, revision: revision, server: server, through: through, onSave: onSave)
                return true
            }
            guard let content else { return false }
            let messageID = UUID().uuidString
            var message = ConversationSend(conversationId: id, content: content,
                senderMessageId: messageID, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), ownerReadThroughSequence: through)
            message.mode = "steer"
            let work = PendingWork(id: messageID, created: .now, kind: .message, owner: owner, message: message)
            do {
                try Outbox.shared.enqueue(work, api: api)
                didSaveReply(messageID, revision: revision, server: server, through: through, onSave: onSave)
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
        composer.draft = message.content.compactMap(\.text).joined(separator: "\n")
        composer.attachments = message.content.filter { $0.piece != "text" }
    }
    /// Saved in the outbox; the card moves on at once.
    func markRead(through: Int) async -> Bool {
        await settled()
        guard let api, let id = item?.conversationId, through > 0, !busy, !accepted else { return false }
        do { try await Outbox.shared.enqueueMarkRead(owner: item?.owner, conversationID: id, through: through, api: api); return true }
        catch { self.error = error.localizedDescription; return false }
    }
    func clearAcceptedDraft() {
        // The card can finish its exit after the same reply comes back refused.
        refreshAttempt()
        guard let attempt, attempt.state != .failed else { return }
        if let saved = locallySavedReply, saved.id == attempt.id, saved.revision != composer.composerRevision { return }
        composer.draft = ""
        composer.attachments = []
    }
}

/// One screen's reply and Mark read on a message card. The card and an artifact opened from
/// it each own one on the card's shared ReviewMessageDecision, so a covered card never
/// finishes for the screen on top.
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
            if saved { finish(onResolve: onResolve, coverage: .markRead(through: through)) }
        }
    }

    typealias Resolution = (ReviewQueue.Coverage, (() -> Void)?) -> Void
    func finish(onResolve: Resolution, coverage: ReviewQueue.Coverage = .card, afterExit: (() -> Void)? = nil) {
        guard !finished else { return }
        finished = true
        onResolve(coverage, afterExit)
    }
}
