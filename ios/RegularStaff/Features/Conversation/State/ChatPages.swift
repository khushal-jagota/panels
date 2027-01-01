import Foundation
import Observation

/// The live pages in the messages of one conversation: which pages run, and what the User answered
/// on each. The rows read it apart from the thread, so an answer redraws only its page.
@MainActor @Observable final class ChatPages {
    /// The pages that the home holds an answer of.
    private(set) var answered: Set<String> = []
    /// What this phone sent, also while the home did not take it yet.
    private(set) var sent: [String: [PageAnswers.Field]] = [:]
    @ObservationIgnored private var pages: [String: ChatPage] = [:]
    /// The pages with a web view, the last one near the screen at the end.
    @ObservationIgnored private var open: [ChatPage] = []
    @ObservationIgnored private var sentByID: [String: [AnsweredPage]] = [:]
    private var forms: [String: MessagePageLink] = [:]
    @ObservationIgnored weak var reviewComposer: ComposerDraft?
    var recording = false
    private(set) var revealAnswer: String?
    fileprivate(set) var replyRequest = 0

    func reviewWork(_ sequence: Int?) -> ReviewQueue.MessageWork {
        var work = ReviewQueue.MessageWork()
        if let composer = reviewComposer {
            work.draft = composer.hasDraft || composer.hasPendingVoice || composer.preparingPhoto || recording
        }
        // An offscreen page can still be asleep. A form submission cannot settle it unseen.
        for page in pages.values where page.link.sequence == sequence && page.answered == nil
            && (page.frame.answersKind != nil || !page.frame.isShown) {
            let answers = KeptAnswers.shared.answers(page.scope, page: page.link.address)
            work.forms[page.link.place] = answers?.changed == true && answers?.section != nil
        }
        return work
    }

    func revealRemainingAnswer(_ sequence: Int?) {
        let next = reviewWork(sequence).forms.keys.min()
        let page = pages.values.first { $0.link.sequence == sequence && $0.link.place == next }
        revealAnswer = page?.place == .onScreen ? nil : page?.link.address
    }

    func offer(_ link: MessagePageLink, active: Bool) {
        if active { forms[link.key] = link } else { forms[link.key] = nil }
    }

    func reply(in scope: AnswersScope, conversationID: String?, only sequence: Int? = nil) -> ReplyAnswers {
        reply(in: [scope], conversationID: conversationID, only: sequence.map { [$0] })
    }
    /// The answers for the messages of one box.
    func reply(in scopes: [AnswersScope], conversationID: String?, only sequences: Set<Int>?) -> ReplyAnswers {
        var reply = ReplyAnswers()
        guard let server = scopes.first?.server else { return reply }
        for link in forms.values.sorted(by: { ($0.sequence, $0.place) < ($1.sequence, $1.place) })
        where link.file.conversation == conversationID && (sequences == nil || sequences?.contains(link.sequence) == true)
            && !answered.contains(link.key) && sent[link.key] == nil {
            reply.add(AnswersScope(server: server, page: link), page: link.address, link: link)
        }
        for scope in scopes {
            for page in KeptAnswers.shared.files(scope) { reply.add(scope, page: page) }
        }
        return reply
    }

    /// A page near the screen always runs. The others keep their state only up to this number.
    static let openLimit = 3

    func page(_ link: MessagePageLink, home: URL, in sealed: SealedPage) -> ChatPage {
        if let page = pages[link.address] { return page }
        let page = ChatPage(link, home: home, in: sealed, pages: self)
        pages[link.address] = page
        return page
    }

    /// A status can come without this fact, and then the last one stays.
    func read(_ status: ConversationStatus?) {
        guard let keys = status?.answeredPages.map(Set.init), keys != answered else { return }
        answered = keys
    }
    func add(answered keys: [String]) { if !answered.isSuperset(of: keys) { answered.formUnion(keys) } }

    /// A message that was refused gives its page back.
    func readSent(server: String, conversationID: String?, store: LocalStore) {
        guard let store = try? store.outgoing else { return }
        let rows = conversationID.flatMap { try? store.summaries(server: server, conversationID: $0) } ?? []
        var next: [String: [PageAnswers.Field]] = [:]
        var byID: [String: [AnsweredPage]] = [:]
        for row in rows where !row.refused && row.answersPage != nil {
            guard let pages = sentByID[row.id] ?? (try? store.work(server: server, id: row.id))?.message?.answeredPages else { continue }
            byID[row.id] = pages
            for page in pages {
                next[page.key] = page.fields.map { .init(name: $0.name, values: $0.values) }
            }
        }
        sentByID = byID
        if next != sent { sent = next }
    }

    fileprivate func opened(_ page: ChatPage) {
        open.removeAll { $0 === page }
        open.append(page)
        let extra = open.count - Self.openLimit
        guard extra > 0 else { return }
        for page in open.filter({ !$0.isNear }).prefix(extra) { page.frame.close() }
        open.removeAll { !$0.isNear && $0.frame.webView == nil }
    }

    /// The chat left the screen, or shows another conversation.
    func close() {
        for page in pages.values { page.place = .away; if page.frame.isAsleep { page.frame.close() } }
        open.removeAll { $0.frame.isAsleep }
    }
    func reset() {
        close()
        pages = [:]; forms = [:]; sentByID = [:]
        if !answered.isEmpty { answered = [] }
        if !sent.isEmpty { sent = [:] }
    }
}

/// One live page of a message. Its frame outlives the row, which the list takes away and builds again.
@MainActor @Observable final class ChatPage {
    let link: MessagePageLink
    let frame: SealedFrame
    let scope: AnswersScope
    private(set) var sending = false
    private(set) var error: String?
    /// Who gets the answers, or nil where nobody can answer.
    @ObservationIgnored var inReview = false
    @ObservationIgnored var answersTo: (owner: ConversationOwner, api: APIClient)?
    @ObservationIgnored private weak var pages: ChatPages?
    private var saved: [PageAnswers.Field]?

    /// The place of a page that still arrives, and of a page that never showed here.
    static let firstHeight = 132.0

    fileprivate init(_ link: MessagePageLink, home: URL, in sealed: SealedPage, pages: ChatPages) {
        self.link = link; self.pages = pages
        scope = AnswersScope(server: LocalStore.server(home), page: link)
        frame = SealedFrame(page: sealed, home: home, address: link.address, firstHeight: Self.firstHeight)
        frame.loadsAtOnce = ChatPages.openLimit
        frame.sleep()
        frame.onAnswers = { [weak self] in self?.sendPress() }
        frame.onReview = { [weak self] in
            guard let self, self.answersTo != nil, self.answered == nil else { return }
            // Removing a draft hides those words. Another press can offer the same words again.
            if KeptAnswers.shared.answers(self.scope, page: self.link.address)?.sent != nil {
                KeptAnswers.shared.sent(nil, in: self.scope, page: self.link.address)
            }
            self.offerForm(true)
            self.pages?.replyRequest += 1
        }
        frame.onShown = { [weak self] in self?.follow() }
    }

    /// The views that show the page. The last one has it. A new row appears before the old one goes, and either can stay.
    var views: [UUID] = []
    enum Place { case onScreen, near, away }
    @ObservationIgnored var place = Place.away {
        didSet {
            guard place != oldValue else { return }
            if oldValue == .away { pages?.opened(self) }
            follow()
        }
    }
    var isNear: Bool { place != .away }

    /// A page outside the screen runs nothing. Near the screen it only loads, so that it is there in time.
    private func follow() {
        if place == .onScreen || (place == .near && !frame.isShown) { frame.wake() } else { frame.sleep() }
    }

    var isSaved: Bool { pages?.answered.contains(link.key) == true }
    /// What was sent from the page, on any device. Nil while it takes an answer.
    var answered: [PageAnswers.Field]? { isSaved ? saved ?? [] : pages?.sent[link.key] }
    func offerForm(_ active: Bool) { pages?.offer(link, active: active) }

    func readSaved(_ api: APIClient) async {
        guard isSaved else { saved = nil; return }
        KeptAnswers.shared.forget(scope)
        guard saved == nil, let fields = try? await api.pageAnswers(link) else { return }
        saved = fields.map { .init(name: $0.name, values: $0.values) }
    }

    /// The User sees what goes to the agent before it goes. So a press sends only the answer that its button shows.
    private func sendPress() {
        guard frame.answersKind == .press, answered == nil, !sending, let answersTo,
              let press = frame.press,
              let text = KeptAnswers.shared.answers(scope, page: link.address)?.text(after: press, named: link.name) else { return }
        Task { await send(text, to: answersTo.owner, api: answersTo.api, finished: inReview ? link.sequence : nil) }
    }

    @discardableResult func send(_ text: String, to owner: ConversationOwner, api: APIClient, finished: Int? = nil) async -> Bool {
        guard answered == nil, !sending else { return false }
        sending = true
        defer { sending = false }
        guard let answers = KeptAnswers.shared.answers(scope, page: link.address) else { return false }
        let fields = answers.fields
        let id = UUID().uuidString
        var message = ConversationSend(conversationId: link.file.conversation, content: [.init(text: text)],
                                       senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
        if finished != nil { message.ownerReadThroughSequence = 0 }
        let partial = finished != nil && pages?.reviewWork(link.sequence).waitsAfter([link.place]) == true
        message.ownerFinishedSequences = partial ? [] : [link.sequence]
        message.answersPage = AnsweredPage(sequence: link.sequence, place: link.place, fields: fields.map { .init(name: $0.name, values: $0.values) })
        do {
            try Outbox.shared.enqueue(PendingWork(id: id, created: .now, kind: .message, owner: owner, message: message, finishedSequence: partial ? nil : finished), api: api)
            error = nil
            pages?.readSent(server: scope.server, conversationID: link.file.conversation, store: .shared)
            if partial { pages?.revealRemainingAnswer(link.sequence) }
            return true
        } catch {
            self.error = ServerActionFailure.readMessage(error)
            return false
        }
    }
}

extension APIClient {
    /// What was sent from a live page. Empty when the home gave the page back in the meantime.
    func pageAnswers(_ page: MessagePageLink) async throws -> [AnsweredPage.Field] {
        struct Answers: Decodable { let fields: [AnsweredPage.Field]? }
        let answers: Answers = try await get("/api/conversation/conversations/\(page.file.conversation)/page-answers/\(page.file.file)")
        return answers.fields ?? []
    }
}
