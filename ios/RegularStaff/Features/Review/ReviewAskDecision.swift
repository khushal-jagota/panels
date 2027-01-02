import Foundation
import Observation

extension APIClient {
    func reviewAsk(_ conversationID: String) async throws -> ReviewAskState {
        try await get("/api/conversation/conversations/\(conversationID)")
    }
    @MainActor func savedReviewAsk(_ conversationID: String) -> (value: ReviewAskState, saved: Date)? {
        cachedRead("/api/conversation/conversations/\(conversationID)")
    }
}

/// The card leaves once the answer is saved in the outbox or the queue drops it, never because
/// its read finds no ask.
@MainActor @Observable final class ReviewAskDecision {
    private(set) var state: ReviewAskState?
    private(set) var loaded = false
    var error: String?
    private(set) var readLost = false
    private(set) var selected: [String: [String]] = [:]
    private(set) var editors: [String: ComposerDraft] = [:]
    private(set) var preparing = false
    private(set) var owner: ConversationOwner?
    private(set) var conversationID: String?
    private var waitingSince: Double?
    private var server: String?
    private(set) var operation: OutgoingStore.Summary?
    @ObservationIgnored private let stateChange = MessageStateChange()
    /// The saved answer. It stays after a refusal, so the question opens with it.
    private(set) var savedAnswer: AskAnswer?
    /// The saved answer was refused, or possibly arrived.
    private(set) var undelivered: Undelivered?
    var saved: Bool { operation != nil && undelivered == nil }
    var unconfirmed: Bool { undelivered?.unconfirmed == true }

    /// The same answer goes again under its own ID, so it counts once.
    func sendAgain(api: APIClient) async {
        guard unconfirmed, let operation, server == LocalStore.server(api.baseURL) else { return }
        _ = await Outbox.shared.retry(operation.id, api: api)
        refreshOperation()
    }
    /// What the User answered, in one line: "Rye".
    var answerWords: String? {
        guard let savedAnswer else { return nil }
        if savedAnswer.isDecline { return "Declined" }
        if case .permission = savedAnswer.request, let label = savedAnswer.questions.first?.labels.first,
           let session = ConversationItemPresentation.sessionPermissionResult(label) { return session }
        return savedAnswer.questions.map { question in
            question.labels.isEmpty ? (question.attachments ?? []).compactMap(\.fileName).joined(separator: ", ")
                : question.labels.map(InlineMarkdown.label).joined(separator: ", ")
        }.joined(separator: ", ")
    }
    /// The folded question: "Rye. Answered.", or "Rye. Goes when you’re back online".
    func foldedAnswer(banner: ConnectionBannerState?) -> String? {
        guard let operation, let answerWords else { return nil }
        if unconfirmed { return answerWords }
        let stop = answerWords.last.map { ".!?".contains($0) } == true ? " " : ". "
        return answerWords + stop + Undelivered.sentence(operation.messageState(banner: banner, now: .now).line ?? "Answered")
    }
    private func given(_ question: ReviewAskState.Question) -> [String] {
        savedAnswer?.questions.first { $0.id == question.questionId }?.answers ?? []
    }
    /// An answer that possibly arrived stays on screen, also after its draft is gone.
    func isChosen(_ label: String, in question: ReviewAskState.Question) -> Bool {
        (unconfirmed ? given(question) : selected[question.questionId] ?? []).contains(label)
    }
    /// The choice that has the sign: the first one of a question.
    func hasSign(_ label: String, in question: ReviewAskState.Question) -> Bool {
        undelivered != nil && given(question).first == label && (unconfirmed || saves(question))
    }
    /// The permission that was refused or possibly arrived.
    func hasSign(_ option: ReviewAskState.PermissionOption) -> Bool {
        undelivered != nil && savedAnswer?.isDecline == false && savedAnswer?.questions.first?.answers.first == option.optionId
    }
    /// What the User wrote, when no choice can show that it possibly arrived.
    func unconfirmedWords(_ question: ReviewAskState.Question) -> String? {
        guard unconfirmed, savedAnswer?.isDecline == false else { return nil }
        let words = given(question)
        if let first = words.first, question.options.contains(where: { $0.label == first }) { return nil }
        return words.first ?? answerWords
    }
    /// The question still shows what was refused.
    private func saves(_ question: ReviewAskState.Question) -> Bool {
        guard undelivered?.unconfirmed == false, let given = savedAnswer?.questions.first(where: { $0.id == question.questionId }) else { return false }
        return given.answers == answers(for: question) && (given.attachments ?? []) == (editors[question.questionId]?.attachments ?? [])
    }
    /// The refused answer in the User's own words, for the sign in its box.
    func boxSign(_ question: ReviewAskState.Question) -> Undelivered? {
        guard saves(question), editors[question.questionId]?.hasDraft == true else { return nil }
        return undelivered
    }

    func refreshOperation() {
        guard let server, let conversationID, let id = state?.askIdentity else { operation = nil; savedAnswer = nil; undelivered = nil; return }
        operation = try? LocalStore.shared.outgoing.summaries(server: server, conversationID: conversationID)
            .last { $0.askID == id }
        savedAnswer = operation.flatMap { Outbox.shared.work(server, id: $0.id)?.askAnswer }
        undelivered = operation?.messageState(banner: nil, now: .now).undelivered
        stateChange.schedule(operation?.nextMessageState(after: .now, hasFiles: false)) { [weak self] in self?.refreshOperation() }
    }

    private func draftKey(_ questionID: String) -> String {
        let parts = [conversationID ?? "", userInput?.requestId ?? "", questionID]
        return LocalStore.questionDraftPrefix + parts.map { "\($0.utf8.count):\($0)" }.joined()
    }

    private var choicesKey: String { draftKey("") + ":choices" }

    private func saveChoices() {
        guard let server, let bytes = try? JSONEncoder().encode(selected) else { return }
        LocalStore.shared.saveDraft(String(decoding: bytes, as: UTF8.self), server: server, id: choicesKey)
    }

    private func restoreChoices() {
        guard let server, let input = userInput,
              let saved = LocalStore.shared.draft(server: server, id: choicesKey),
              let choices = try? JSONDecoder().decode([String: [String]].self, from: Data(saved.utf8)) else { return }
        for question in input.questions {
            let labels = choices[question.questionId] ?? []
            let valid = labels.filter { label in question.options.contains { $0.label == label } }
            selected[question.questionId] = question.multiSelect ? valid : Array(valid.prefix(1))
        }
    }

    /// Only the current turn can authorize the actions in a transcript row.
    func loadChat(_ request: ConversationStatus.RequestIdentity, id: String, owner: ConversationOwner, api: APIClient) async {
        self.owner = owner
        conversationID = id
        server = LocalStore.server(api.baseURL)
        error = nil; readLost = false
        if let saved = api.savedReviewAsk(id), let match = saved.value.matching(request) {
            accept(match, knownAt: saved.saved, api: api)
            return
        }
        do {
            let read = try await api.reviewAsk(id)
            guard !Task.isCancelled else { return }
            guard let match = read.matching(request) else {
                state = nil
                loaded = false
                error = "This request is no longer current. Refresh the conversation."
                return
            }
            accept(match, knownAt: .now, api: api)
        } catch {
            if !Task.isCancelled { showReadFailure(error) }
        }
    }

    /// Values typed into a credential request are held in memory only and never persisted.
    let credentialDrafts = CredentialRequestDrafts()
    private var loading = false
    /// This phone saved or declined the key. That write does not go through the outbox.
    func settledKey(_ item: ReviewItem) -> Bool {
        guard let request = item.keyRequest else { return false }
        let draft = credentialDrafts.draft(for: request)
        return draft.busy || CredentialRequestEntry.current(request, draft: draft).state != "pending"
    }

    var permission: ReviewAskState.Permission? { state?.pendingPermissionAsk }
    var userInput: ReviewAskState.UserInput? { state?.pendingUserInput }
    var foundNoAsk: Bool { loaded && permission == nil && userInput == nil }
    /// An ask taken from the view counts only while that view is recent.
    var available: Bool {
        !saved && !unconfirmed && !preparing && state?.isRunning == true && state?.waiting == true && windowFreshAt.map { Self.windowAskCurrent(viewFreshAt: $0, now: .now) } ?? true
    }
    /// The view's ask stands in for a read only while the view's last fresh snapshot is recent.
    static func windowAskCurrent(viewFreshAt: Date?, now: Date) -> Bool {
        viewFreshAt.map { now.timeIntervalSince($0) <= DisplayCacheConfiguration.pendingAskMaximumAge } ?? false
    }
    private var windowFreshAt: Date?

    func load(item: ReviewItem, api: APIClient, viewFreshAt: Date?, now: Date = .now) async {
        guard let id = item.conversationId, !loading else { return }
        if let ask = item.pendingAsk, item.cardIdentity != nil || ask.pendingPermissionAsk?.connection != nil, let owner = item.owner {
            waitingSince = item.waitingSince
            loadConnection(ask, id: id, owner: owner, api: api)
            return
        }
        dropStaleWindowAsk(now: now)
        owner = item.owner
        conversationID = id
        server = LocalStore.server(api.baseURL)
        waitingSince = item.waitingSince
        for editor in editors.values { editor.reloadDraft() }
        restoreChoices()
        if state == nil, let saved = api.savedReviewAsk(id), item.requestID == nil || saved.value.askIdentity == item.requestID { accept(saved.value, knownAt: saved.saved, api: api) }
        // The view's ask stands in only when there is no read or the read predates the ask; a
        // later read already knows.
        if let windowAsk = item.pendingAsk, windowAsk.askIdentity != state?.askIdentity,
           Self.windowAskCurrent(viewFreshAt: viewFreshAt, now: now) {
            // An ask with no raised time is never newer than a read.
            let raised = item.waitingSince == ReviewItem.unknownAskTime ? .distantPast : Date(timeIntervalSince1970: item.waitingSince)
            if stateKnownAt.map({ $0 < raised }) ?? true { accept(windowAsk, knownAt: raised, api: api); windowFreshAt = viewFreshAt }
        }
        loading = true; defer { loading = false }
        readLost = false
        do {
            let read = try await api.reviewAsk(id)
            guard !Task.isCancelled else { return }
            if let request = item.requestID, read.askIdentity != request {
                // A conversation read can name a different request on this page.
                // Offer the conversation if this card has no body of its own.
                if state == nil { loaded = true; error = nil }
                return
            }
            error = nil; readLost = false
            // The question that is on screen ended. It stays, and it takes no answer.
            if confirmed, state?.waiting == true, !read.waiting { state?.isRunning = false; return }
            accept(read, knownAt: .now, api: api)
            confirmed = true
        } catch {
            guard !Task.isCancelled else { return }
            if state == nil { showReadFailure(error) }
        }
    }
    /// The card has all that the ask needs, and it outlives its turn.
    func loadConnection(_ ask: ReviewAskState, id: String, owner: ConversationOwner, api: APIClient) {
        self.owner = owner
        conversationID = id
        server = LocalStore.server(api.baseURL)
        error = nil; readLost = false
        accept(ask, knownAt: .now, api: api)
    }
    private func showReadFailure(_ error: any Error) {
        let failure = ServerReadFailure(error)
        readLost = failure.cannotReach
        self.error = failure.note
    }
    private var stateKnownAt: Date?
    /// A read of this card found its question.
    private var confirmed = false
    @discardableResult private func dropStaleWindowAsk(now: Date) -> Bool {
        guard let windowFreshAt, !Self.windowAskCurrent(viewFreshAt: windowFreshAt, now: now) else { return false }
        state = nil; stateKnownAt = nil; self.windowFreshAt = nil; loaded = false
        return true
    }
    private func accept(_ read: ReviewAskState, knownAt: Date, api: APIClient) {
        let changed = state?.pendingUserInput != read.pendingUserInput
        state = read
        stateKnownAt = knownAt
        windowFreshAt = nil
        loaded = true
        refreshOperation()
        if changed {
            selected = [:]
            editors = [:]
            restoreChoices()
            if let owner, let userInput {
                for question in userInput.questions where question.takesWords {
                    let editor = ComposerDraft()
                    editor.restore(owner: owner, api: api, draftID: draftKey(question.questionId))
                    editors[question.questionId] = editor
                }
            }
        }
    }

    func toggle(_ label: String, in question: ReviewAskState.Question) {
        guard available, userInput?.questions.contains(question) == true,
              question.options.contains(where: { $0.label == label }) else { return }
        let current = selected[question.questionId] ?? []
        if question.multiSelect {
            selected[question.questionId] = current.contains(label) ? current.filter { $0 != label } : current + [label]
        } else {
            selected[question.questionId] = [label]
            editors[question.questionId]?.draft = ""
            editors[question.questionId]?.attachments = []
        }
        saveChoices()
    }

    func wordsChanged(in question: ReviewAskState.Question) {
        guard !question.multiSelect, let editor = editors[question.questionId],
              !editor.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !editor.attachments.isEmpty else { return }
        guard selected[question.questionId]?.isEmpty == false else { return }
        selected[question.questionId] = []
        saveChoices()
    }

    func answers(for question: ReviewAskState.Question) -> [String] {
        let chosen = selected[question.questionId] ?? []
        let own = editors[question.questionId]?.draft.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        if own.isEmpty { return chosen }
        return question.multiSelect ? chosen + [own] : [own]
    }

    var chatQuestionIndex = 0

    var started: Bool { selected.values.contains { !$0.isEmpty } || editors.values.contains { $0.hasDraft || $0.preparingPhoto } }

    var complete: Bool {
        guard let questions = userInput?.questions, !questions.isEmpty else { return false }
        return questions.allSatisfy { isAnswered($0) }
    }

    func isAnswered(_ question: ReviewAskState.Question) -> Bool {
        let editor = editors[question.questionId]
        let values = answers(for: question)
        guard editor?.preparingPhoto != true, editor?.failedAttachment == nil, editor?.hasPendingVoice != true, !filesRefused(for: question),
              question.multiSelect || values.count <= 1 else { return false }
        if !question.allowOther {
            return !values.isEmpty && values.allSatisfy { value in question.options.contains { $0.label == value } }
        }
        return !values.isEmpty || editor?.attachments.isEmpty == false
    }

    func filesRefused(for question: ReviewAskState.Question) -> Bool {
        question.textOnly == true && editors[question.questionId]?.attachments.isEmpty == false
    }

    var canDecline: Bool { userInput?.canDecline == true }
    var declineReady: Bool { canDecline && available && !editors.values.contains { $0.preparingPhoto || $0.hasPendingVoice } }
    var declineLosesAnswer: Bool {
        userInput?.questions.contains { !answers(for: $0).isEmpty || editors[$0.questionId]?.attachments.isEmpty == false } ?? false
    }

    /// Declines only the question that the User saw.
    func decline(_ input: ReviewAskState.UserInput, api: APIClient, now: Date = .now) -> Bool {
        guard !dropStaleWindowAsk(now: now), declineReady, userInput == input, let id = conversationID else { return false }
        let drafts = input.questions.filter { editors[$0.questionId] != nil }.map {
            AskAnswer.Question(id: $0.questionId, prompt: $0.question, answers: [], labels: [], draftID: draftKey($0.questionId))
        }
        return enqueue(AskAnswer(conversationID: id, request: .decline(requestID: input.requestId), questions: drafts), api: api)
    }

    func sendAnswer(api: APIClient, current: () -> Bool = { true }) async -> Bool {
        guard !dropStaleWindowAsk(now: .now), available, complete, let input = userInput,
              let id = conversationID, current() else { return false }
        preparing = true
        defer { preparing = false }
        var questions: [AskAnswer.Question] = []
        do {
            for question in input.questions {
                let editor = editors[question.questionId]
                let files = try await editor?.preparedContent().filter { $0.piece != "text" }
                let values = answers(for: question)
                questions.append(.init(id: question.questionId, prompt: question.question, answers: values, labels: values,
                                       attachments: files, draftID: editor == nil ? nil : draftKey(question.questionId)))
            }
        } catch {
            self.error = error.localizedDescription
            return false
        }
        guard !Task.isCancelled, !dropStaleWindowAsk(now: .now), current(), state?.isRunning == true,
              userInput == input, conversationID == id, complete, !saved,
              zip(input.questions, questions).allSatisfy({ original, prepared in
                  answers(for: original) == prepared.answers && editors[original.questionId]?.attachments == prepared.attachments
              }) else { return false }
        return enqueue(AskAnswer(conversationID: id, request: .userInput(requestID: input.requestId), questions: questions), api: api)
    }

    func answerPermission(_ option: ReviewAskState.PermissionOption, askID: String, api: APIClient, now: Date = .now) -> Bool {
        guard !dropStaleWindowAsk(now: now), available, let ask = permission, ask.askId == askID,
              ask.options.contains(option), let id = conversationID else { return false }
        let question = AskAnswer.Question(id: ask.askId, prompt: ask.title, answers: [option.optionId], labels: [option.label])
        let request: AskAnswer.Request = ask.connection == nil ? .permission(askID: ask.askId, optionID: option.optionId)
            : .connection(cardID: ask.askId, answer: option.optionId)
        return enqueue(AskAnswer(conversationID: id, request: request, questions: [question]), api: api)
    }

    private func enqueue(_ answer: AskAnswer, api: APIClient) -> Bool {
        guard let owner, server == LocalStore.server(api.baseURL) else { return false }
        refreshOperation()
        guard !saved, !unconfirmed else { return false }
        do {
            try Outbox.shared.enqueueAskAnswer(answer, owner: owner, api: api,
                draftID: answer.request.id == userInput?.requestId ? choicesKey : nil, reviewAskWaitingSince: waitingSince)
            refreshOperation()
            error = nil
            return true
        } catch { self.error = "Couldn’t save this \(answer.isDecline ? "decline" : "answer"): \(error.localizedDescription)"; return false }
    }
}

extension ReviewAskState {
    func matching(_ request: ConversationStatus.RequestIdentity) -> Self? {
        guard isRunning else { return nil }
        switch request.kind {
        case "permission" where pendingPermissionAsk?.askId == request.requestId:
            return Self(isRunning: true, pendingPermissionAsk: pendingPermissionAsk, pendingUserInput: nil)
        case "user_input" where pendingUserInput?.requestId == request.requestId:
            return Self(isRunning: true, pendingPermissionAsk: nil, pendingUserInput: pendingUserInput)
        default: return nil
        }
    }
}
