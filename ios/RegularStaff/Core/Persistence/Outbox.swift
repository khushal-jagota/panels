import CryptoKit
import Foundation
import Observation
#if DEBUG && targetEnvironment(simulator)
import os
#endif

/// Every action except the read point of an open chat is saved before it is sent; a message
/// resends with the same sender message ID, which the server drops if repeated.
@MainActor @Observable final class Outbox {
    static let shared = Outbox(store: .shared)
    let store: LocalStore
    private var draining: Set<String> = []
    @ObservationIgnored private var readingResults: Set<String> = []
    private enum DrainWake { case changed, finished(String), readFinished }
    /// A notification callback can join a drain that the foreground already started.
    private var backgroundReplies: [String: [String: AsyncStream<Void>.Continuation]] = [:]
    private var drainWakes: [String: AsyncStream<DrainWake>.Continuation] = [:]
    private var foregroundWakes: [String: (id: UUID, continuation: AsyncStream<Void>.Continuation)] = [:]
    var networkAvailable = true {
        didSet {
            guard networkAvailable != oldValue else { return }
            if networkAvailable { backoff = [:]; unreached = [:] }
            for wake in foregroundWakes.values { wake.continuation.yield(()) }
        }
    }
    /// What the home answered for a card that is closed. The chat can hold an older row of it.
    private(set) var closedCards: [String: ConversationBody] = [:]
    private(set) var transcriptionsInFlight: Set<String> = []
    static let noSpeechNote = "No speech heard"
    @ObservationIgnored private let now: () -> Date
    private struct Backoff { let deadline: Date; let delay: TimeInterval }
    nonisolated static let initialRetryDelay: TimeInterval = 5
    nonisolated static let maximumRetryDelay: TimeInterval = 30
    /// Five unsettled attempts span about a minute of backoff, short enough that the lane soon
    /// moves on. A server restart does not count.
    nonisolated static let unsettledAttemptBound = 5
    nonisolated static let refusalQuestionTimeoutBound = 2
    nonisolated static let droppedUploadNote = "Not sent. The upload kept dropping."
    nonisolated static let missingFileNote = "Not sent. The file is gone."
    /// Foreground memory only: a relaunch or a regained network path tries again at once.
    @ObservationIgnored private var backoff: [String: [String: Backoff]] = [:]
    /// While the connection is lost these items go when the server answers one of the
    /// connection's tries. A try can hang, so they also go by themselves after the longest wait.
    @ObservationIgnored private var unreached: [String: Set<String>] = [:]
    private struct OpenRead { let owner: ConversationOwner?; let conversationID: String; let through: Int; let api: APIClient; var sent = false }
    /// The newest read point of each open chat that is not saved yet. A lost one does no harm.
    @ObservationIgnored private var openReads: [String: OpenRead] = [:]
    @ObservationIgnored private var openReadTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private let openReadInterval: TimeInterval
    init(store: LocalStore, now: @escaping () -> Date = { .now }, openReadInterval: TimeInterval = 10) {
        self.store = store; self.now = now; self.openReadInterval = openReadInterval
    }

    // MARK: Reads

    func entries(_ server: String) -> [PendingWork] {
        _ = store.outgoingRevision(server)
        return works(server, (try? store.outgoing.allSummaries(server: server)) ?? [])
    }
    private func works(_ server: String, _ summaries: [OutgoingStore.Summary]) -> [PendingWork] {
        summaries.compactMap { try? store.outgoing.work(server: server, id: $0.id) }
    }
    func entries(_ server: String, conversationID: String) -> [PendingWork] {
        works(server, (try? store.outgoing.summaries(server: server, conversationID: conversationID)) ?? [])
    }
    func entries(_ server: String, draftID: String) -> [PendingWork] {
        works(server, (try? store.outgoing.summaries(server: server, draftID: draftID)) ?? [])
    }
    func work(_ server: String, id: String) -> PendingWork? { try? store.outgoing.work(server: server, id: id) }
    func waitingDecisions(_ server: String) -> WaitingDecisions {
        var waiting = WaitingDecisions(kinds: (try? store.outgoing.waitingKinds(server: server)) ?? [])
        for saved in ((try? store.outgoing.allSummaries(server: server)) ?? []) where saved.state == PendingWork.State.waiting.rawValue {
            // A message to The Boss marks nothing read.
            if saved.sentFromReview { if saved.ownerReadThroughSequence == 0 && saved.finishedSequence == nil { waiting.messages += 1 } else { waiting.replies += 1 } }
            else if saved.kind == PendingWork.Kind.askAnswer.rawValue, work(server, id: saved.id)?.reviewAskWaitingSince != nil { waiting.answers += 1 }
        }
        return waiting
    }
    func reviewSummaries(_ server: String) -> [OutgoingStore.Summary] { (try? store.outgoing.reviewSummaries(server: server)) ?? [] }

    func waitingMessages(_ server: String) -> Int {
        ((try? store.outgoing.allSummaries(server: server)) ?? []).count { $0.kind == "message" && $0.state == "waiting" }
    }

    // MARK: Saving

    func save(_ work: PendingWork, server: String) throws { try store.outgoing.save(work, server: server) }
    func enqueue(_ work: PendingWork, api: APIClient, capturedDraft: OutgoingStore.DraftCapture? = nil) throws {
        let server = LocalStore.server(api.baseURL)
        var frozen = try Self.freezeDecision(work)
        if work.kind == .sendBack, let draftID = work.draftID, let note = work.guidance,
           let captured = try store.outgoing.captureDraft(server: server, id: draftID).text,
           captured.payload == Data(note.utf8) {
            frozen.decisionDraftUpdatedAt = captured.updated
        }
        if let proposal = work.proposal, work.kind == .approval || work.kind == .sendBack {
            try store.outgoing.enqueueDecision(frozen, server: server, proposal: proposal)
        } else {
            try store.outgoing.enqueue(frozen, server: server, capturedDraft: capturedDraft)
        }
        Task { await drain(api: api) }
    }

    /// Capture only versions that already belonged to the visible note or the
    /// prepared attachments. A later edit can restore the same words or files.
    func prepareDecision(_ work: PendingWork, server: String, noteCapturedAt: Date,
                         attachmentsCapturedAt: Date) async throws -> PendingWork {
        try await store.readOutgoing { outgoing in
#if DEBUG && targetEnvironment(simulator)
            try ApprovalFixture.holdStorage("draft")
#endif
            var frozen = try Self.freezeDecision(work)
            guard let id = work.draftID else { return frozen }
            let captured = try outgoing.captureDraft(server: server, id: id)
            if let note = work.decisionNoteAlone ?? work.guidance, let text = captured.text, text.updated <= noteCapturedAt,
               text.payload == Data(note.utf8) {
                frozen.decisionDraftUpdatedAt = text.updated
            }
            let attachments = captured.attachments.flatMap { saved in
                saved.updated <= attachmentsCapturedAt &&
                    (try? JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload)) == work.decisionAttachments
                    ? saved.updated : nil
            }
            frozen.decisionAttachmentVersion = .init(updatedAt: attachments)
            return frozen
        }
    }

    func saveDecision(_ work: PendingWork, proposal: TicketProposal, api: APIClient,
                      didSave: () -> Void) async throws {
        let server = LocalStore.server(api.baseURL)
        try await store.writeOutgoing(server: server, beforePublish: didSave) {
            try $0.enqueueDecision(work, server: server, proposal: proposal)
        }
        Task { await drain(api: api) }
    }

    @discardableResult
    func undoDecision(_ id: String, server: String) async throws -> Bool {
        try await store.writeOutgoing(server: server) { try $0.removeUnsentDecision(server: server, id: id) }
    }

    private nonisolated static func freezeDecision(_ work: PendingWork) throws -> PendingWork {
        guard work.kind == .approval || work.kind == .sendBack else { return work }
        guard work.protectedDecisionBody == nil, let proposal = work.proposal, work.ticketID != nil else {
            throw OutgoingStore.StoreError.invalidTransition
        }
        let command: DecisionCommand
        if work.kind == .approval, let approval = work.approval {
            guard approval.proposalID == proposal.proposalID else { throw OutgoingStore.StoreError.invalidTransition }
            command = DecisionCommand(decision: "approve", field: proposal.field, proposalID: proposal.proposalID,
                usesProposalRevision: proposal.usesProposalRevision, nextCeiling: approval.nextCeiling,
                nextHolder: approval.nextHolder.map { DecisionHolder(kind: $0.kind, id: $0.id) },
                expectedStageReviewers: approval.expectedStageReviewers, message: work.guidance,
                attachments: work.decisionAttachments)
        } else if work.kind == .sendBack {
            command = DecisionCommand(decision: "send_back", field: proposal.field, proposalID: proposal.proposalID,
                usesProposalRevision: proposal.usesProposalRevision, message: work.guidance, attachments: work.decisionAttachments)
        } else { throw OutgoingStore.StoreError.invalidTransition }
        var frozen = work
        if command.attachments?.contains(where: { $0.savedFile != nil }) == true {
            frozen.decisionIntent = command
        } else {
            frozen.protectedDecisionBody = try APIClient.encodeReviewDecision(command)
        }
        frozen.protectedProposalCreatedAt = proposal.createdAt
        frozen.usesProposalRevision = proposal.usesProposalRevision ? true : nil
        frozen.proposal = nil; frozen.approval = nil; frozen.guidance = nil; frozen.decisionAttachments = nil
        return frozen
    }
    /// Save through the ordinary outgoing transaction, let the notification response own its
    /// bounded delivery window, and never modify an open composer.
    @discardableResult
    func enqueueNotificationReply(_ reply: NotificationReply, text: String, notificationID: String, api: APIClient) throws -> String {
        let work = try NotificationReplies.work(reply: reply, text: text, notificationID: notificationID, selectedServer: api.baseURL)
        do { try store.outgoing.enqueue(work, server: LocalStore.server(api.baseURL)) }
        catch OutgoingStore.StoreError.duplicateIdentity { }
        return work.id
    }
    func enqueueMarkRead(owner: ConversationOwner?, conversationID: String, through: Int, api: APIClient) async throws {
        let server = LocalStore.server(api.baseURL)
        try await store.writeOutgoing(server: server) {
            try $0.enqueueMarkRead(server: server, owner: owner, conversationID: conversationID, through: through)
        }
        Task { await drain(api: api) }
    }
    /// Each new row moves the read point of an open chat, so it goes to the home at most once in
    /// each interval. It is saved in one write when the person leaves.
    func readOpenChat(owner: ConversationOwner?, conversationID: String, through: Int, api: APIClient) {
        let key = LocalStore.key(LocalStore.server(api.baseURL), "open-read", conversationID)
        guard through > openReads[key]?.through ?? 0 else { return }
        openReads[key] = OpenRead(owner: owner, conversationID: conversationID, through: through, api: api)
        guard openReadTasks[key] == nil else { return }
        openReadTasks[key] = Task {
            while let read = openReads[key], !read.sent {
                let sent = await sendOpenRead(read)
                guard !Task.isCancelled else { return }
                if openReads[key]?.through == read.through {
                    if sent { openReads[key]?.sent = true } else { openReads[key] = nil }
                }
                do { try await Task.sleep(for: .seconds(openReadInterval)) } catch { return }
            }
            openReadTasks[key] = nil
        }
    }
    /// The outbox takes a read point that the home did not get.
    private func sendOpenRead(_ read: OpenRead) async -> Bool {
        let api = read.api
        do {
            guard networkAvailable, SettingsServerAddress.latest(api.baseURL) == api.baseURL,
                  !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate else { throw URLError(.notConnectedToInternet) }
            _ = try await api.markConversationRead(read.conversationID, through: read.through)
            return true
        } catch {
            guard !Task.isCancelled else { return false }
            try? await enqueueMarkRead(owner: read.owner, conversationID: read.conversationID, through: read.through, api: api)
            return false
        }
    }
    /// The person left the chat or the app. Review must know at once what they read.
    func saveOpenReads() async {
        for task in openReadTasks.values { task.cancel() }
        let reads = openReads.values
        openReadTasks = [:]; openReads = [:]
        for read in reads {
            if read.sent {
                try? await store.writeOutgoing(server: LocalStore.server(read.api.baseURL)) {
                    try $0.saveSentRead(server: LocalStore.server(read.api.baseURL), owner: read.owner, conversationID: read.conversationID, through: read.through)
                }
            } else {
                try? await enqueueMarkRead(owner: read.owner, conversationID: read.conversationID, through: read.through, api: read.api)
            }
        }
    }
    @discardableResult
    func enqueueAskAnswer(_ answer: AskAnswer, owner: ConversationOwner, api: APIClient, draftID: String? = nil,
                          reviewAskWaitingSince: Double? = nil) throws -> String {
        let complete = answer.isDecline
            ? answer.questions.allSatisfy { $0.answers.isEmpty && $0.labels.isEmpty && $0.attachments == nil }
            : !answer.questions.isEmpty && answer.questions.allSatisfy { !$0.labels.isEmpty || $0.attachments?.isEmpty == false }
        guard complete else { throw OutgoingStore.StoreError.invalidTransition }
        let server = LocalStore.server(api.baseURL)
        var answer = answer
        for index in answer.questions.indices {
            guard let key = answer.questions[index].draftID else { continue }
            let draft = try store.outgoing.captureDraft(server: server, id: key)
            answer.questions[index].textVersion = draft.text?.updated
            answer.questions[index].attachmentVersion = draft.attachments?.updated
        }
        var work = PendingWork(id: UUID().uuidString, created: now(), kind: .askAnswer, owner: owner, draftID: draftID, askAnswer: answer)
        work.reviewAskWaitingSince = reviewAskWaitingSince
        if let draftID { work.answerDraftUpdatedAt = try store.outgoing.captureDraft(server: server, id: draftID).text?.updated }
        try store.outgoing.enqueue(work, server: server)
        Task { await drain(api: api) }
        return work.id
    }
    /// The same answer always becomes the same late message ID, so a crash cannot send it twice.
    nonisolated static func lateAnswerMessageID(operationID: String) -> String {
        let hex = SHA256.hash(data: Data("late-ask-answer:\(operationID)".utf8)).prefix(16).map { String(format: "%02x", $0) }.joined()
        let offsets = [0, 8, 12, 16, 20, 32]
        return zip(offsets, offsets.dropFirst()).map { lower, upper in
            String(hex[hex.index(hex.startIndex, offsetBy: lower)..<hex.index(hex.startIndex, offsetBy: upper)])
        }.joined(separator: "-")
    }

    // MARK: Foreground loop

    func run(api: APIClient) async {
        let runID = UUID()
        let server = LocalStore.server(api.baseURL)
        let (wakes, continuation) = AsyncStream<Void>.makeStream(bufferingPolicy: .bufferingNewest(1))
        foregroundWakes[server] = (runID, continuation)
        for row in (try? store.outgoing.pendingReplyResults(server: server)) ?? [] {
            backoff[server]?[row.id] = nil
        }
        var wake = wakes.makeAsyncIterator()
        defer {
            continuation.finish()
            if foregroundWakes[server]?.id == runID { foregroundWakes[server] = nil }
        }
        while !Task.isCancelled {
            await drain(api: api, wakeForeground: false)
            let timer: Task<Void, Never>?
            if networkAvailable && !NativeBuildGate.requiresUpdate(api.baseURL) && !api.homeCompatibility.requiresUpdate,
               let delay = retryDelay(server: server, connectionLost: connectionLost(api)) {
                timer = Task {
                    do { try await Task.sleep(for: .seconds(delay)); continuation.yield(()) } catch { }
                }
            } else { timer = nil }
            let event: Void? = await wake.next()
            timer?.cancel()
            if event == nil { return }
        }
    }
    func retryDelay(server: String, connectionLost: Bool = false) -> TimeInterval? {
        let rows = drainRows(server)
        return rows.map { max(1, due($0.id, server: server, connectionLost: connectionLost).timeIntervalSince(now())) }.min()
    }
    private func due(_ id: String, server: String, connectionLost: Bool) -> Date {
        guard let wait = backoff[server]?[id] else { return .distantPast }
        guard connectionLost, unreached[server]?.contains(id) == true else { return wait.deadline }
        return wait.deadline.addingTimeInterval(Self.maximumRetryDelay - wait.delay)
    }
    /// A wait that ends here is no attempt, and an item that the server answered without settling
    /// keeps its own wait.
    func serverAnswered(_ server: String) {
        guard let released = unreached.removeValue(forKey: server), !released.isEmpty else { return }
        for id in released { backoff[server]?[id] = nil }
        foregroundWakes[server]?.continuation.yield(())
    }
    /// Outside the foreground loop nothing watches the connection, so a notification reply just tries.
    private func connectionLost(_ api: APIClient) -> Bool {
        foregroundWakes[LocalStore.server(api.baseURL)] != nil && api.serverConnection?.state == .lost
    }
    // A read follows acceptance, even in the same drain. It never submits the message again.
    private func drainRows(_ server: String) -> [OutgoingStore.Summary] {
        let writes = (try? store.outgoing.runnable(server: server)) ?? []
        let reads = (try? store.outgoing.pendingReplyResults(server: server)) ?? []
        return writes + reads.filter { ($0.expiresAt ?? .distantPast) > now() }
    }

    /// The notification delegate cancels this task at the end of its 15 seconds.
    func deliverNotificationReply(_ id: String, api: APIClient) async {
        let (finished, signal) = AsyncStream<Void>.makeStream()
        let server = LocalStore.server(api.baseURL)
        backgroundReplies[server, default: [:]][id] = signal
        defer { backgroundReplies[server]?[id] = nil; signal.finish() }
        if let active = drainWakes[server] {
            active.yield(.changed)
            for await _ in finished { break }
            guard !Task.isCancelled else { return }
        }
        // A drain of the home's old address ends without this reply.
        await drain(api: api)
    }

    private func checkReply(_ row: OutgoingStore.Summary, api: APIClient, server: String) async {
        // Only this reply gets another read. Never spend another send attempt here.
        repeat {
            let delay = backoff[server]?[row.id]?.deadline.timeIntervalSince(now()) ?? 0
            if delay > 0 {
                do { try await Task.sleep(for: .seconds(delay)) } catch { return }
                guard backgroundReplies[server]?[row.id] != nil else { return }
            }
            guard !Task.isCancelled, SettingsServerAddress.latest(api.baseURL) == api.baseURL,
                  !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate,
                  let pending = try? store.outgoing.pendingReplyResults(server: server).first(where: { $0.id == row.id }),
                  (pending.expiresAt ?? .distantPast) > now() else { return }
            await readReplyResult(pending, api: api, server: server)
        } while backgroundReplies[server]?[row.id] != nil && backoff[server]?[row.id] != nil
    }

    private func readReplyResult(_ row: OutgoingStore.Summary, api: APIClient, server: String) async {
        guard let owner = work(server, id: row.id)?.owner else { deferAttempt(server: server, id: row.id); return }
        do {
            let result: ReplyOutcome?
            do { result = try await api.replyOutcome(owner: owner, messageID: row.id) }
            catch let error as APIError where error.status == 404 {
                try await store.writeOutgoing(server: server) {
                    try $0.finishReplyResult(server: server, id: row.id, uncertain: false)
                }
                backoff[server]?[row.id] = nil
                return
            }
            guard let result, try await settle(result, id: row.id, server: server) else { deferAttempt(server: server, id: row.id); return }
            backoff[server]?[row.id] = nil
        } catch { deferAttempt(server: server, id: row.id) }
    }
    /// Returns false while the home does not know the result yet.
    private func settle(_ result: ReplyOutcome, id: String, server: String) async throws -> Bool {
        switch (result.outcome, result.reason) {
        case ("refused", _), ("discarded", .some):
            let note = result.outcome == "discarded" ? ConversationDelivery.suppressedNote(result.reason)
                : ConversationDelivery.refusalNote(result.refusalReason, detail: result.reason)
            try await store.writeOutgoing(server: server) {
                _ = try $0.reopenRefused(server: server, id: id, note: note, hasPush: result.refusalHasPush == true)
                if result.savedSessionMissing == true { _ = try $0.markSavedSessionMissing(server: server, id: id, note: note) }
            }
        case ("discarded", nil) where try store.outgoing.summary(server: server, id: id)?.possiblyArrived == true:
            // Someone took it out of the queue. The home keeps its row.
            try await store.writeOutgoing(server: server) { try $0.remove(server: server, ids: [id]) }
        case ("uncertain", _), ("discarded", nil):
            try await store.writeOutgoing(server: server) {
                try $0.finishReplyResult(server: server, id: id, uncertain: false)
                if result.outcome == "discarded" { try $0.reopenPage(server: server, id: id) }
            }
        case ("delivered", _):
            try await store.writeOutgoing(server: server) { try $0.confirmDelivered(server: server, ids: [id]) }
        default: return false
        }
        return true
    }
    /// Asks the home once what happened to each message that it can still settle: when the app
    /// opens, when the connection is back and when the home reports a change. It never sends.
    func readOpenResults(api: APIClient) async {
        let server = LocalStore.server(api.baseURL)
        guard readingResults.insert(server).inserted else { return }
        defer { readingResults.remove(server) }
        for row in (try? store.outgoing.openResults(server: server)) ?? [] {
            guard let owner = work(server, id: row.id)?.owner else { continue }
            do {
                guard let result = try await api.replyOutcome(owner: owner, messageID: row.id) else {
                    // The home never took it. A request that is still on its way has a minute.
                    if row.mayHaveReachedServer, now() >= (row.completed ?? row.created).addingTimeInterval(MessageState.unconfirmedNotice) {
                        try await store.writeOutgoing(server: server) {
                            _ = try $0.reopenRefused(server: server, id: row.id, note: "Not delivered. Your home could not be reached")
                        }
                    }
                    continue
                }
                _ = try await settle(result, id: row.id, server: server)
            } catch let error as APIError where error.status == 404 { continue }
            catch { return }
        }
    }

    private func deferAttempt(server: String, id: String) {
        let delay = backoff[server]?[id].map { min(Self.maximumRetryDelay, $0.delay * 2) } ?? Self.initialRetryDelay
        backoff[server, default: [:]][id] = Backoff(deadline: now().addingTimeInterval(delay), delay: delay)
    }
    private func expire(_ server: String, now: Date = .now) throws {
        // Videos are reclaimed only by the launch sweep, because a live note model may still hold
        // a file.
        try removeExpiredAudio(store.outgoing.expire(server: server, now: now))
    }

    private func removeExpiredAudio(_ files: [String]) throws {
        for file in files {
            if try store.outgoing.audioIsUnowned(file) {
                try? FileManager.default.removeItem(at: LocalStore.directory.appendingPathComponent(file))
            }
        }
    }
    @discardableResult
    func clearFinished(_ server: String, now: Date = .now) -> [PendingWork] {
        do { try expire(server, now: now) }
        catch { store.saveError = error.localizedDescription }
        return entries(server)
    }

    // MARK: Retry by tap

    @discardableResult
    func retry(_ id: String, api: APIClient, content: [ConversationSend.Piece]? = nil, pages: [AnsweredPage]? = nil,
               switchTo: String? = nil, imageWorkStarted: @escaping @Sendable () -> Void = {}) async -> String? {
        let server = LocalStore.server(api.baseURL)
        guard let work = work(server, id: id) else { return nil }
        do {
            if work.kind == .voice {
                try store.outgoing.retryVoice(server: server, id: id)
                Task { await drain(api: api) }
                return id
            }
            let original = try store.outgoing.summary(server: server, id: id)
            // An answer and a message the server never settled keep their identity, because the
            // server may already hold them and drops a repeat.
            if work.state == .failed, work.kind == .askAnswer || (work.kind == .message && content == nil && original?.gaveUp == true) {
                try store.outgoing.requeue(server: server, id: id)
                Task { await drain(api: api) }
                return id
            }
            guard work.state == .failed || original?.deliveryUncertain == true, var message = work.message else { return nil }
            // A message saved without a conversation only borrowed the one its first message
            // created, which a later refusal of that start can retire. It goes out without one.
            if let composed = try store.outgoing.composedMessage(server: server, id: id), composed.conversationId == nil { message = composed }
            if original?.refused == true, let switchTo, message.conversationId != nil {
                message.accountId = switchTo
                message.mode = "queue"
            }
            let replacementContent: [ConversationSend.Piece]
            if let content { replacementContent = content }
            else {
                await store.waitForVideoStartupSweep()
                replacementContent = try await ConversationImagePreparation.prepare(message.content, in: LocalStore.directory, imageWorkStarted: imageWorkStarted)
                guard try store.outgoing.summary(server: server, id: id) == original else { return nil }
            }
            let nextID = UUID().uuidString
            if let pages { message.answeredPages = pages }
            let next = ConversationSend(conversationId: message.conversationId, content: replacementContent, mode: message.mode,
                backendKey: message.backendKey, accountId: message.accountId, model: message.model, reasoningEffort: message.reasoningEffort, reasoningEffortIsSet: message.reasoningEffortIsSet,
                senderMessageId: nextID, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000), ownerReadThroughSequence: message.ownerReadThroughSequence,
                ownerFinishedSequences: message.ownerFinishedSequences, answersPage: message.answersPage, answersPages: message.answersPages)
            let replacement = PendingWork(id: nextID, created: .now, kind: .message, owner: work.owner, message: next, draftID: work.draftID,
                priorMessageIDs: (work.priorMessageIDs ?? []) + [id],
                refusedConversationID: original?.conversationID ?? work.refusedConversationID,
                finishedSequence: work.finishedSequence, notificationName: work.notificationName)
            var capturedDraft: OutgoingStore.DraftCapture?
            if let recovery = work.rejectedPhotoDraft {
                let capture = try store.outgoing.captureDraft(server: server, id: recovery.id)
                let expectedText = recovery.originalText ?? message.content.compactMap(\.text).joined(separator: "\n")
                let savedPieces = capture.attachments.flatMap { try? JSONDecoder().decode([ConversationSend.Piece].self, from: $0.payload) }
                if let completed = work.completed,
                   capture.text?.updated == completed, capture.attachments?.updated == completed,
                   capture.text?.payload == Data(expectedText.utf8), savedPieces == message.content.filter({ $0.piece != "text" }) {
                    capturedDraft = capture
                }
            }
            try store.outgoing.replace(server: server, id: id, with: replacement, capturedDraft: capturedDraft)
            Task { await drain(api: api) }
            return nextID
        } catch is OutgoingStore.StoreError { return nil }
        catch { if store.outgoingError == nil { store.saveError = error.localizedDescription }; return nil }
    }

    func removeFailed(_ id: String, server: String) throws {
        guard let saved = try store.outgoing.summary(server: server, id: id), saved.refused || saved.possiblyArrived else { return }
        let prior = work(server, id: id)?.priorMessageIDs ?? []
        try store.outgoing.remove(server: server, ids: [id])
        hideMessages(prior + [id], server: server)
    }
    /// Messages that the User took out of the chat. The home keeps its rows for them.
    private static let hiddenKind = "hidden-messages"
    func hiddenMessages(_ server: String) -> [String] {
        (try? store.record(server: server, kind: Self.hiddenKind, id: "conversation")?.payload)
            .flatMap { try? JSONDecoder().decode([String].self, from: $0) } ?? []
    }
    func hideMessages(_ ids: [String], server: String) {
        guard let data = try? JSONEncoder().encode(Array((hiddenMessages(server) + ids).suffix(1000))) else { return }
        try? store.put(server: server, kind: Self.hiddenKind, id: "conversation", data: data)
    }

    // MARK: Drain

    func drain(api: APIClient, wakeForeground: Bool = true) async {
        let server = LocalStore.server(api.baseURL)
        // An open sheet can still hold the old client. Wake this home's current sender first.
        if wakeForeground { foregroundWakes[server]?.continuation.yield(()) }
        guard SettingsServerAddress.latest(api.baseURL) == api.baseURL else { return }
        guard !draining.contains(server) else { drainWakes[server]?.yield(.changed); return }
        draining.insert(server)
        let (wakes, continuation) = AsyncStream<DrainWake>.makeStream()
        drainWakes[server] = continuation
        defer {
            continuation.finish(); drainWakes[server] = nil; draining.remove(server)
            backgroundReplies[server]?.values.forEach { $0.yield(()) }
            // The new foreground task can start while the old request still owns this lane.
            if SettingsServerAddress.latest(api.baseURL) != api.baseURL {
                foregroundWakes[server]?.continuation.yield(())
            }
        }
        do {
            let files = try await store.writeOutgoing(server: server) { try $0.expire(server: server) }
            try removeExpiredAudio(files)
        } catch { return }
        // Outside the foreground loop the flag can be stale, so a notification reply just tries.
        guard !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate, networkAvailable || foregroundWakes.isEmpty else { return }
        var visited: Set<String> = []
        var activeLanes: Set<String> = []
        var reading = false
        await withTaskGroup(of: Void.self) { group in
            var wake = wakes.makeAsyncIterator()
            while !Task.isCancelled, !NativeBuildGate.requiresUpdate(api.baseURL), !api.homeCompatibility.requiresUpdate {
                if SettingsServerAddress.latest(api.baseURL) != api.baseURL {
                    await group.waitForAll()
                    break
                }
                let rows = drainRows(server)
                let open = Set(rows.map(\.id))
                backoff[server] = backoff[server]?.filter { open.contains($0.key) }
                unreached[server]?.formIntersection(open)
                let lost = connectionLost(api)
                let ready = rows.filter {
                    !visited.contains($0.state + $0.id)
                        && (($0.state == "sent" && backgroundReplies[server]?[$0.id] != nil)
                            || due($0.id, server: server, connectionLost: lost) <= now())
                }
                if !reading, let row = ready.first(where: { $0.state == "sent" }) {
                    visited.insert(row.state + row.id)
                    reading = true
                    group.addTask {
                        await self.checkReply(row, api: api, server: server)
                        continuation.yield(.readFinished)
                    }
                }
                for row in ready where row.state == "waiting" && activeLanes.count < 2 && !activeLanes.contains(row.lane) {
                    visited.insert(row.state + row.id); activeLanes.insert(row.lane)
                    unreached[server]?.remove(row.id)
                    group.addTask {
                        await self.process(row, api: api, server: server)
                        continuation.yield(.finished(row.lane))
                    }
                }
                guard reading || !activeLanes.isEmpty, let event = await wake.next() else { break }
                if case .readFinished = event { reading = false }
                if case .finished(let lane) = event { activeLanes.remove(lane) }
            }
            group.cancelAll()
        }
    }

    private enum Failure {
        /// The request did not reach the server, or the network dropped it: try again
        /// later with the same identity, quietly and without limit.
        case later
        case unsettled(String)
        case unreadable
        case refused(String)
        /// The app or home needs an update. Leave the saved item queued.
        case updateRequired
    }
    private static func isRefusal(_ error: APIError) -> Bool {
        // 507 comes only from an upload: the home has no space for the file.
        !error.isUpdateRequired && ((400..<500).contains(error.status) || error.status == 507) && ![408, 429].contains(error.status)
    }
    /// An answer that Tailscale gave in place of a home that restarts did not reach the home.
    private static func didNotReachHome(_ error: Error) -> Bool {
        if let error = error as? APIError, error.beforeSend || error.homeDidNotAnswer { return true }
        return ServerReadFailure.isPassing(error)
    }
    private static func classify(_ error: Error) -> Failure {
        if let error = error as? APIError {
            if error.isUpdateRequired { return .updateRequired }
            if didNotReachHome(error) { return .later }
            if isRefusal(error) { return .refused(Undelivered.note("Not sent", error.message)) }
            return error.status == 0 ? .refused(error.message) : .unsettled(Undelivered.note("Not sent", error.message))
        }
        if error is MissingSavedFile { return .refused(missingFileNote) }
        if error is DecisionResponseError { return .refused("The server returned an invalid decision response. Refresh and review again.") }
        if error is DecodingError { return .unreadable }
        if didNotReachHome(error) { return .later }
        return .unsettled(Undelivered.note("Not sent", error.localizedDescription))
    }
    /// Dropped or timed-out file uploads count toward the bound so they leave the line; no
    /// network, unreachable server and cancel wait without limit.
    private static func classify(_ error: Error, sending pieces: [ConversationSend.Piece]) -> Failure {
        if pieces.contains(where: { $0.piece != "text" }), let code = (error as? URLError)?.code, [.networkConnectionLost, .timedOut].contains(code) {
            return .unsettled(droppedUploadNote)
        }
        return classify(error)
    }
    private func settleFailure(_ failure: Failure, id: String, server: String, restoreMessageDraft: Bool = false) async {
        switch failure {
        case .later:
            deferAttempt(server: server, id: id)
            unreached[server, default: []].insert(id)
        case .updateRequired: break
        case .unsettled(let note):
            if (try? await store.writeOutgoing(server: server) { try $0.countUnsettledAttempt(server: server, id: id, bound: Self.unsettledAttemptBound, note: note) }) == false {
                deferAttempt(server: server, id: id)
            }
        case .unreadable:
            _ = try? await store.writeOutgoing(server: server) { try $0.countUnsettledAttempt(server: server, id: id, bound: 1,
                note: "Not sent. The server's reply could not be read.") }
        case .refused(let note):
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: id, state: .failed, note: note, restoreRejectedMessageDraft: restoreMessageDraft) }
        }
    }

    private func process(_ row: OutgoingStore.Summary, api: APIClient, server: String) async {
        let work: PendingWork
        do {
            guard let saved = try store.outgoing.work(server: server, id: row.id) else {
                guard row.kind == PendingWork.Kind.message.rawValue else { return }
                throw OutgoingStore.StoreError.missingWork
            }
            work = saved
        } catch {
            await failUnreadableWork(row, server: server, note: "This saved item could not be read.")
            return
        }
        let complete: Bool
        switch work.kind {
        case .message: complete = work.message != nil && work.owner != nil
        case .voice: complete = work.audioFile != nil
        case .markRead: complete = work.readConversationID != nil && work.readThroughSequence != nil
        case .askAnswer: complete = work.askAnswer != nil
        case .approval, .sendBack: complete = true
        }
        guard complete else {
            await failUnreadableWork(row, server: server, note: "This saved item is incomplete.")
            return
        }
        switch work.kind {
        case .message: await processMessage(row, work: work, api: api, server: server)
        case .approval, .sendBack: await processDecision(row, work: work, api: api, server: server)
        case .voice: await processVoice(work, api: api, server: server)
        case .markRead: await processMarkRead(work, api: api, server: server)
        case .askAnswer: await processAskAnswer(row, work: work, api: api, server: server)
        }
    }

    private func failUnreadableWork(_ row: OutgoingStore.Summary, server: String, note: String) async {
        try? await store.writeOutgoing(server: server) { outgoing in
            if row.kind == PendingWork.Kind.message.rawValue, row.attempted {
                // The body cannot settle delivery. Keep the bytes and the original ID.
                _ = try outgoing.countUnsettledAttempt(server: server, id: row.id, bound: 1, note: note)
            } else {
                try outgoing.settle(server: server, id: row.id, state: .failed, note: note)
            }
        }
    }

    /// The newest refused message that has a row counts, because a replacement can fail before it
    /// reaches the server.
    private func refusal(replacedBy work: PendingWork, owner: ConversationOwner, api: APIClient) async throws -> (sequence: Int?, outcome: OwnerSendOutcome?)? {
        guard let ids = work.priorMessageIDs, let newest = ids.last,
              let conversationID = work.refusedConversationID ?? work.message?.conversationId else { return nil }
        func known<T: Sendable>(_ read: () async throws -> T?) async throws -> T? {
            do { return try await read() }
            catch where Self.didNotReachHome(error) || (error as? APIError)?.isUpdateRequired == true { throw error }
            catch { return nil }
        }
        var destination = work.message?.conversationId
        if destination == nil { destination = try await known { try await api.currentConversation(owner) } }
        guard destination == conversationID else { return nil }
        let receipt = try await known {
            try await api.conversationReceipts(conversationID, messageIDs: ids)
                .filter { ids.contains($0.senderMessageId) && ["prompt_refused", "prompt_uncertain"].contains($0.fate) }
                .max { ($0.sourceSequence ?? 0) < ($1.sourceSequence ?? 0) }
        }
        let outcome = try await known { try await api.ownerSendOutcome(owner, messageID: receipt?.senderMessageId ?? newest) }
        return (receipt?.sourceSequence, outcome)
    }

    private func givesUpOnRefusal(_ error: any Error, id: String, server: String) async -> Bool {
        guard (error as? URLError)?.code == .timedOut, networkAvailable else { return false }
        let timeouts = try? await store.writeOutgoing(server: server) { try $0.countRefusalQuestionTimeout(server: server, id: id) }
        return (timeouts ?? 0) >= Self.refusalQuestionTimeoutBound
    }

    private func processMessage(_ row: OutgoingStore.Summary, work: PendingWork, api: APIClient, server: String) async {
        guard var message = work.message, let owner = work.owner else { return }
        var refusedSequence: Int?
        if !row.attempted, message.reconcilesSequence == nil {
            do {
                let refusal = try await refusal(replacedBy: work, owner: owner, api: api)
                if let outcome = refusal?.outcome, outcome.savedSessionMissing == true {
                    try await store.writeOutgoing(server: server) {
                        try $0.settle(server: server, id: work.id, state: .failed,
                            note: ConversationDelivery.refusalNote(outcome.refusalReason, detail: outcome.reason), restoreRejectedMessageDraft: true, savedSessionMissing: true)
                    }
                    return
                }
                refusedSequence = refusal?.sequence
                message.reconcilesSequence = refusedSequence
            } catch {
                guard await givesUpOnRefusal(error, id: work.id, server: server) else {
                    await settleFailure(.later, id: work.id, server: server)
                    return
                }
            }
        }
        var posted = false
        do {
            if message.content.contains(where: { $0.savedFile != nil }) {
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                if delivery.frozenContent != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    delivery.frozenContent = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: work.id) }
                }
                let content: [ConversationSend.Piece]
                if let frozen = delivery.frozenContent { content = frozen }
                else {
                    content = try await uploadFiles(message.content, workID: work.id, owner: owner,
                        conversationID: message.conversationId, delivery: &delivery, api: api, server: server)
                    delivery.frozenContent = content
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: work.id) }
                }
                message = ConversationSend(conversationId: message.conversationId, content: content,
                    senderLabel: message.senderLabel, mode: message.mode, backendKey: message.backendKey, accountId: message.accountId,
                    model: message.model, reasoningEffort: message.reasoningEffort, reasoningEffortIsSet: message.reasoningEffortIsSet,
                    senderMessageId: message.senderMessageId, sentAtUnixMilliseconds: message.sentAtUnixMilliseconds,
                    ownerReadThroughSequence: message.ownerReadThroughSequence, ownerFinishedSequences: message.ownerFinishedSequences, reconcilesSequence: message.reconcilesSequence,
                    answersPage: message.answersPage, answersPages: message.answersPages)
            }
            try await store.writeOutgoing(server: server) { [refusedSequence] in try $0.beginAttempt(server: server, id: work.id, refusedSequence: refusedSequence) }
            // In storage a read boundary also identifies a Review draft. A chat answer
            // needs the zero boundary only on the wire, so it leaves unrelated cards open.
            if let finished = message.ownerFinishedSequences {
                message.ownerReadThroughSequence = 0
                if finished.isEmpty { message.ownerFinishedSequences = nil }
            }
            if let sequence = work.finishedSequence { message.ownerFinishedSequences = [sequence] }
            message.notificationName = work.notificationName
            posted = true
            let result = try await api.sendConversation(owner, message: message)
            // A refused first message leaves no conversation behind, so later messages keep
            // their own start.
            let conversationID = message.conversationId
            switch result.fate {
            case "refused":
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed,
                    note: ConversationDelivery.refusalNote(result.refusalReason), conversationID: conversationID, restoreRejectedMessageDraft: true) }
            case "suppressed":
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed,
                    note: ConversationDelivery.suppressedNote(result.reason), conversationID: conversationID, restoreRejectedMessageDraft: true) }
            case _ where result.accepted:
                backoff[server]?[work.id] = nil
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent, conversationID: result.conversationId) }
            default:
                // The home answered with a fate this version does not recognize.
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent,
                    conversationID: result.conversationId) }
            }
        } catch {
            let failure = Self.classify(error, sending: message.content)
            // An unanswered POST can repeat with the same ID and the same uploaded files.
            switch failure {
            case .unsettled where posted, .unreadable where posted:
                deferAttempt(server: server, id: work.id)
            default:
                await settleFailure(failure, id: work.id, server: server, restoreMessageDraft: true)
            }
        }
    }

    /// Admission pins all uploads atomically; expired or cancelled tokens cannot belong to
    /// accepted or uncertain sends, and admitted or linked tokens never expire.
    private func expiredUnadmittedVideos(_ delivery: VideoDeliveryState, api: APIClient) async throws -> Bool {
        // An older home answers 404 here for an upload that it holds.
        guard try await api.takesAttachmentUploads() else { return false }
        var expired = false
        for uploadID in delivery.uploads.values {
            do {
                let status = try await api.uploadStatus(uploadID)
                if ["admitted", "linked"].contains(status.state) { return false }
                if ["failed", "cancelled"].contains(status.state) || status.expiresAt <= now().timeIntervalSince1970 { expired = true }
            } catch let error as APIError where error.status == 404 { expired = true }
        }
        return expired
    }

    /// Only an unfinished transfer or proof of expired, unadmitted uploads reaches
    /// this resolver. A ready token for accepted or uncertain delivery stays unchanged.
    private func uploadFiles(_ pieces: [ConversationSend.Piece], workID: String, owner: ConversationOwner,
                             conversationID: String?, delivery: inout VideoDeliveryState,
                             api: APIClient, server: String) async throws -> [ConversationSend.Piece] {
        let kind: String, destinationID: String
        switch owner {
        case .chief: kind = "chief"; destinationID = "chief"
        case .manager(let id): kind = "manager"; destinationID = id
        case .ticket(let id): kind = "ticket"; destinationID = id
        }
        return try await api.uploadFiles(pieces, in: LocalStore.directory,
            destination: UploadDestination(kind: kind, id: destinationID, expectedConversationId: conversationID),
            uploads: &delivery.uploads, now: now()) { [store] uploads in
            try await store.writeOutgoing(server: server) {
                try $0.saveVideoDelivery(VideoDeliveryState(uploads: uploads), server: server, id: workID)
            }
        }
    }

    private func processVoice(_ work: PendingWork, api: APIClient, server: String) async {
        guard let file = work.audioFile else { return }
        let attempt = api.serverConnection?.attempt(server: api.baseURL)
        do {
            let audio = try Data(contentsOf: LocalStore.directory.appendingPathComponent(file))
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            transcriptionsInFlight.insert(work.id)
            defer { transcriptionsInFlight.remove(work.id) }
            let transcript = try await api.transcribeReviewAudio(audio)
            // The local transaction prevents a late duplicate response from appending twice.
            guard self.work(server, id: work.id) != nil else { return }
            guard !transcript.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
                await settleFailure(.refused(Self.noSpeechNote), id: work.id, server: server)
                return
            }
            // Save the draft and update every open box in one main-thread step, before the next key press.
            let updated = try store.outgoing.finishVoice(server: server, id: work.id, transcript: transcript)
            if let updated {
                store.notifyDraftChanged(server: server, id: updated.draftID, text: updated.text)
            }
            if (try? store.outgoing.audioIsUnowned(file)) == true { try? FileManager.default.removeItem(at: LocalStore.directory.appendingPathComponent(file)) }
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileReadCorruptFile {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .failed, note: "The recording could not be read.") }
        } catch {
            let failure: Failure
            if (error as? URLError)?.code == .timedOut, api.serverConnection?.answeredSince(attempt) == true {
                failure = .unsettled("The transcription took too long. Try again.")
            } else {
                failure = Self.classify(error)
            }
            await settleFailure(failure, id: work.id, server: server)
        }
    }

    private func processMarkRead(_ work: PendingWork, api: APIClient, server: String) async {
        guard let conversationID = work.readConversationID, let through = work.readThroughSequence else { return }
        do {
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            _ = try await api.markConversationRead(conversationID, through: through, finished: work.finishedSequence)
            try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
        } catch is OutgoingStore.StoreError {
        } catch { await settleFailure(Self.classify(error), id: work.id, server: server) }
    }

    /// Check the receipt before retrying a lost response. Only a plain question
    /// answer can become a late message once its request is gone.
    private func processAskAnswer(_ row: OutgoingStore.Summary, work: PendingWork, api: APIClient, server: String) async {
        guard let answer = work.askAnswer else { return }
        let pieces = answer.questions.flatMap { $0.attachments ?? [] }
        do {
            // The home settles a card once and answers a repeat with the present state.
            if case .connection(let card, let choice) = answer.request {
                try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
                let now = try await api.answerConnectionCard(card, answer: choice)
                if now.state != "pending" { closedCards[card] = now }
                if now.took(choice) { try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) } }
                else { await settleFailure(.refused("Your answer came too late, so it did not count. This request is closed: \(now.words?.settled ?? "The result is not known.")"), id: work.id, server: server) }
                return
            }
            if row.attempted, try await api.askAnswerReceipt(conversationID: answer.conversationID, operationID: work.id) != nil {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            var submission = answer
            if pieces.contains(where: { $0.savedFile != nil }) {
                guard let owner = work.owner else { throw OutgoingStore.StoreError.invalidTransition }
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                if delivery.frozenContent != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    delivery.frozenContent = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: work.id) }
                }
                if delivery.frozenContent == nil {
                    let ready = try await uploadFiles(pieces, workID: work.id, owner: owner,
                        conversationID: answer.conversationID, delivery: &delivery, api: api, server: server)
                    delivery.frozenContent = ready
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: work.id) }
                }
                guard let resolved = delivery.frozenContent, resolved.count == pieces.count else { throw OutgoingStore.StoreError.invalidTransition }
                var offset = 0
                for index in submission.questions.indices {
                    guard let count = submission.questions[index].attachments?.count else { continue }
                    submission.questions[index].attachments = Array(resolved[offset..<(offset + count)])
                    offset += count
                }
            }
            try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: work.id) }
            let fate: String
            var refusalReason = "The \(answer.isDecline ? "decline" : "answer") was not taken. The question still waits."
            do { fate = try await api.answerAsk(submission, operationID: work.id) }
            catch let error as APIError where Self.isRefusal(error) {
                fate = "refused"
                refusalReason = error.message
            }
            guard fate == "refused" else {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            if try await api.askAnswerReceipt(conversationID: answer.conversationID, operationID: work.id) != nil {
                try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: work.id, state: .sent) }
                return
            }
            // The server also refuses when its write to the agent fails for a moment, and
            // the ask then waits again. A failed read of the ask is not proof it is gone.
            let waits: Bool
            do { waits = try await Self.askStillWaits(answer, api: api) }
            catch {
                await settleFailure(Self.didNotReachHome(error) ? .later : .unsettled(Undelivered.note("Not sent", error.localizedDescription)), id: work.id, server: server)
                return
            }
            if waits {
                await settleFailure(.refused(Undelivered.note("Not sent", refusalReason)), id: work.id, server: server)
                return
            }
            // Never turn a grant, a decline or an attached file into a separate prompt.
            guard case .userInput = answer.request, !answer.hasAttachments else {
                await settleFailure(.refused("Not sent. This request is no longer open."), id: work.id, server: server)
                return
            }
            let messageID = Self.lateAnswerMessageID(operationID: work.id)
            let late = PendingWork(id: messageID, created: now(), kind: .message, owner: work.owner,
                message: ConversationSend(conversationId: answer.conversationID, content: [.init(text: answer.lateMessageText)],
                    senderMessageId: messageID, sentAtUnixMilliseconds: Int64(now().timeIntervalSince1970 * 1000)))
            try await store.writeOutgoing(server: server) { try $0.convertLateAnswer(server: server, id: work.id, message: late) }
            drainWakes[server]?.yield(.changed)
        } catch is OutgoingStore.StoreError {
        } catch { await settleFailure(Self.classify(error, sending: pieces), id: work.id, server: server) }
    }

    /// The view names only the newest waiting ask of each kind, so an older ask can hide behind
    /// it.
    private static func askStillWaits(_ answer: AskAnswer, api: APIClient) async throws -> Bool {
        let status = try await api.conversationSnapshot(answer.conversationID, lens: .focus, transcript: false).status
        guard status.authority == "current" else { return true }
        switch answer.request {
        case .permission: return status.pendingPermission != nil
        case .userInput, .decline: return status.pendingUserInput != nil
        // The home answers a card with its present state, so nobody asks this about one.
        case .connection: return true
        }
    }

    private func processDecision(_ fact: OutgoingStore.Summary, work: PendingWork, api: APIClient, server: String) async {
        guard let ticketID = fact.ticketID, let field = fact.proposalField, let proposalID = fact.proposalID,
              let captured = work.decisionIntent ?? work.protectedDecisionBody.flatMap({ try? APIClient.decoder().decode(DecisionCommand.self, from: $0) }),
              captured.usesProposalRevision == (work.usesProposalRevision == true) else {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed, note: "This saved decision could not be read. Review again.") }
            return
        }
        // The receipt comes first, every time. Only an explicit absence permits a submit.
        let identity = DecisionCommand(decision: fact.kind == "approval" ? "approve" : "send_back",
            field: field, proposalID: proposalID, usesProposalRevision: captured.usesProposalRevision)
        do {
            let receipt: DecisionReceipt
            if let existing = try await api.lookupReviewDecision(ticketID: ticketID, operationID: fact.id, command: identity) {
                receipt = existing
            } else {
                // An older app froze shortcuts without a plan, so saved commands may lack it and
                // need the nil check.
                if captured.nextCeiling != nil && captured.expectedStageReviewers == nil {
                    try await store.writeOutgoing(server: server) {
                        try $0.settle(server: server, id: fact.id, state: .failed,
                            note: "This approval lacks the original review plan. Review the proposal again.")
                    }
                    return
                }
                let body: Data
                let command: DecisionCommand
                var delivery = work.videoDelivery ?? VideoDeliveryState()
                var frozenBody = work.protectedDecisionBody
                if work.decisionIntent != nil, frozenBody != nil, try await expiredUnadmittedVideos(delivery, api: api) {
                    // The absent receipt and unadmitted expired tokens prove that the
                    // original decision did not commit. Its captured intent and ID stay.
                    delivery.frozenDecisionBody = nil
                    frozenBody = nil
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.restartUnadmittedVideos(delivery, server: server, id: fact.id) }
                }
                if let frozen = frozenBody {
                    body = frozen
                    command = try APIClient.decoder().decode(DecisionCommand.self, from: frozen)
                } else {
                    let attachments = try await uploadFiles(captured.attachments ?? [], workID: fact.id,
                        owner: .ticket(ticketID), conversationID: work.decisionConversationID, delivery: &delivery, api: api, server: server)
                    command = DecisionCommand(decision: captured.decision, field: captured.field,
                        proposalID: captured.proposalID, usesProposalRevision: captured.usesProposalRevision,
                        nextCeiling: captured.nextCeiling, nextHolder: captured.nextHolder,
                        expectedStageReviewers: captured.expectedStageReviewers, message: captured.message, attachments: attachments)
                    body = try APIClient.encodeReviewDecision(command)
                    delivery.frozenDecisionBody = body
                    try await store.writeOutgoing(server: server) { [delivery] in try $0.saveVideoDelivery(delivery, server: server, id: fact.id) }
                }
                try await store.writeOutgoing(server: server) { try $0.beginAttempt(server: server, id: fact.id) }
                receipt = try await api.submitReviewDecision(ticketID: ticketID, operationID: fact.id, command: command, frozenBody: body)
            }
            try await settleDecision(receipt, id: fact.id, work: work, server: server)
        } catch is OutgoingStore.StoreError {
        } catch let error as DecisionResponseError where error == .unsupported {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed,
                note: "Not sent. Update the server before you approve or send back.") }
        } catch let error as APIError where [401, 403].contains(error.status) {
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed,
                note: "Not sent. Sign in or check your access to this task, then review again.") }
        } catch let error as APIError where Self.isRefusal(error) {
            let note = error.meansTicketDeleted ? ReturnedDecision.deleted : Undelivered.note("Not sent", error.message)
            try? await store.writeOutgoing(server: server) { try $0.settle(server: server, id: fact.id, state: .failed, note: note) }
        } catch { await settleFailure(Self.classify(error), id: fact.id, server: server) }
    }
    private func settleDecision(_ receipt: DecisionReceipt, id: String, work: PendingWork, server: String) async throws {
        if receipt.outcome == "applied" {
            var draft: (id: String, text: String, updated: Date)?
            let command = try work.decisionIntent ?? work.protectedDecisionBody.map { try APIClient.decoder().decode(DecisionCommand.self, from: $0) }
            if let draftID = work.draftID, let updated = work.decisionDraftUpdatedAt, let text = work.decisionNoteAlone ?? command?.message {
                draft = (id: draftID, text: text, updated: updated)
            }
            let attachments = work.draftID.flatMap { id in command?.attachments.map { (id: id, pieces: $0) } }
            try await store.writeOutgoing(server: server) { [draft] in try $0.settle(server: server, id: id, state: .sent, decisionDraft: draft, decisionAttachments: attachments,
                attachmentVersion: work.decisionAttachmentVersion) }
        } else {
            try await store.writeOutgoing(server: server) { try $0.settle(server: server, id: id, state: .failed,
                note: Undelivered.note("Not sent", receipt.error?.message ?? "This decision was refused. Review again.")) }
        }
    }
}

#if DEBUG && targetEnvironment(simulator)
enum ApprovalFixture {
    static var enabled: Bool { ProcessInfo.processInfo.arguments.contains("--approval-fixture") }

    private static func checkpoint(_ name: String) -> URL? {
        let arguments = ProcessInfo.processInfo.arguments
        guard enabled, let index = arguments.firstIndex(of: "--conversation-stub"),
              arguments.indices.contains(index + 1),
              let server = SettingsServerAddress.fixtureOrigin(arguments[index + 1]) else { return nil }
        return server.appendingPathComponent("proof/approval/checkpoint/" + name)
    }

    static func holdStorage(_ name: String) throws {
        guard let url = checkpoint(name) else { return }
        precondition(!Thread.isMainThread, "Approval storage ran on the main thread")
        let ready = DispatchSemaphore(value: 0)
        let status = OSAllocatedUnfairLock(initialState: 0)
        URLSession.shared.dataTask(with: URLRequest(url: url, timeoutInterval: 45)) { _, response, _ in
            status.withLock { $0 = (response as? HTTPURLResponse)?.statusCode ?? 0 }
            ready.signal()
        }.resume()
        guard ready.wait(timeout: .now() + 45) == .success, status.withLock({ $0 }) == 200 else {
            throw APIError(status: 0, message: "Fixture could not save the approval.")
        }
    }

    static func holdDismissal() async {
        guard let url = checkpoint("dismissal") else { return }
        _ = try? await URLSession.shared.data(for: URLRequest(url: url, timeoutInterval: 45))
    }
}
#endif
