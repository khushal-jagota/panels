import Foundation
import Observation

@MainActor @Observable final class ReviewChiefMessageModel {
    static let attemptDraftID = "review-chief-attempt"
    static let chiefDraftID = "conversation:" + ConversationOwner.chief.savedName
    let composer: ConversationModel
    private let outbox: Outbox
    private(set) var attempt: OutgoingStore.Summary?
    private(set) var busy = false
    private(set) var error: String?
    private(set) var storageError: String?
    private var generation = 0
    private var api: APIClient?
    private var server: String { api.map { LocalStore.server($0.baseURL) } ?? "" }
    var sendBlocked: Bool { busy || storageError != nil || composer.hasPendingVoice }
    @ObservationIgnored private let stateChange = MessageStateChange()
    /// The refused message whose words are back in the box.
    private(set) var returnedWords: ReturnedWords?
    /// The newest message that possibly arrived. It stands above the box, which is free.
    private(set) var unconfirmed: UnconfirmedMessage?

    init(outbox: Outbox = .shared) {
        self.outbox = outbox
        composer = ConversationModel(outbox: outbox)
    }

    func restore(api: APIClient) {
        let changedServer = self.api?.baseURL != api.baseURL
        if changedServer { generation += 1; busy = false; attempt = nil; returnedWords = nil; unconfirmed = nil; error = nil; storageError = nil }
        self.api = api
        composer.restore(owner: .chief, api: api, savedWork: [], recoverConversationID: false)
        composer.deliveryMode = "steer"
        refreshAttempt()
        if !changedServer, storageError == nil { composer.reloadDraft() }
    }

    func refreshAttempt() {
        guard api != nil else { return }
        do {
            let outgoing = try outbox.store.outgoing
            let latest = try outgoing.summaries(server: server, draftID: Self.attemptDraftID).last
            let previous = attempt
            attempt = latest
            storageError = nil
            let work = latest.flatMap { try? outgoing.work(server: server, id: $0.id) }
            let state = latest?.messageState(banner: nil, now: .now, missingFile: work?.hasMissingFile == true).undelivered
            unconfirmed = state.flatMap { state in
                guard state.unconfirmed, let work else { return nil }
                return UnconfirmedMessage(id: work.id, text: work.displayText, undelivered: state)
            }
            // With a newer draft in the box, the refused words stay in the chat with The Boss.
            returnedWords = state.flatMap { state in
                guard !state.unconfirmed, latest?.wordsInBox == true else { return nil }
                return ReturnedWords(undelivered: state.at(.box), content: work?.message?.content ?? [])
            }
            stateChange.schedule(latest?.nextMessageState(after: .now, hasFiles: false)) { [weak self] in self?.refreshAttempt() }
            // Reload a draft only when the outbox restored it, since a refusal must not replace
            // newer edits.
            if let latest, latest.refused, !latest.gaveUp, let completed = latest.completed,
               latest.refusalAttempt != previous?.refusalAttempt,
               (try? outgoing.captureDraft(server: server, id: Self.chiefDraftID))?.text?.updated == completed {
                composer.reloadDraft()
            }
        } catch {
            storageError = "The saved delivery status could not be read."
        }
    }

    /// Sends the message that possibly arrived once more, after a tap.
    func sendAgain() async {
        guard let api, !busy, let unconfirmed else { return }
        busy = true; error = nil
        defer { busy = false }
        if await outbox.retry(unconfirmed.id, api: api) == nil { error = "The message could not be sent again." }
        refreshAttempt()
    }
    /// The menu's Dismiss. The words in the box stay.
    func dismissAttempt() {
        guard let attempt else { return }
        do { try outbox.removeFailed(attempt.id, server: server) } catch { self.error = error.localizedDescription }
        refreshAttempt()
    }

    func send() async -> Bool {
        guard let api, !busy else { return false }
        refreshAttempt()
        guard !sendBlocked, !composer.preparingPhoto else { return false }
        let generation = self.generation
        let server = self.server
        busy = true; error = nil
        defer { if generation == self.generation { busy = false } }
        do {
            let draft = try outbox.store.outgoing.captureDraft(server: server, id: Self.chiefDraftID)
            let content = try await composer.preparedContent(updateDraft: false)
            guard generation == self.generation, !content.isEmpty else { return false }
            refreshAttempt()
            guard storageError == nil else { return false }
            let created = Date.now
            let id = UUID().uuidString
            // Home picks Chief's current conversation. The send marks no messages read.
            let message = ConversationSend(conversationId: nil, content: content, mode: "steer",
                senderMessageId: id, sentAtUnixMilliseconds: Int64(created.timeIntervalSince1970 * 1000),
                ownerReadThroughSequence: 0)
            let work = PendingWork(id: id, created: created, kind: .message, owner: .chief,
                message: message, draftID: Self.attemptDraftID)
            try outbox.enqueue(work, api: api, capturedDraft: draft)
            composer.reloadDraft()
            refreshAttempt()
            return true
        } catch is CancellationError { return false }
        catch { if generation == self.generation { self.error = error.localizedDescription }; return false }
    }
}
