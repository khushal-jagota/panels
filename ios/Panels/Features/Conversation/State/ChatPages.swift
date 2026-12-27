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
    @ObservationIgnored private var sentIDs: [String: String] = [:]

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
        var next: [String: [PageAnswers.Field]] = [:], ids: [String: String] = [:]
        for row in rows where !row.refused {
            guard let key = row.answersPage else { continue }
            ids[key] = row.id
            next[key] = sentIDs[key] == row.id ? sent[key]
                : (try? store.work(server: server, id: row.id))?.message?.answersPage?.fields.map { .init(name: $0.name, values: $0.values) }
        }
        sentIDs = ids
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
        pages = [:]; sentIDs = [:]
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
    /// A press that did not send, because the page says another answer than its button.
    var pressWaits: Bool {
        frame.answersKind == .press && answered == nil && !sending && KeptAnswers.shared.summary(scope, page: link.address).count > 0
    }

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
        Task { await send(text, to: answersTo.owner, api: answersTo.api) }
    }

    @discardableResult func send(_ text: String, to owner: ConversationOwner, api: APIClient, finished: Int? = nil) async -> Bool {
        guard answered == nil, !sending else { return false }
        sending = true
        defer { sending = false }
        guard let answers = KeptAnswers.shared.answers(scope, page: link.address) else { return false }
        let fields = finished == nil ? answers.fields : answers.submitted
        let id = UUID().uuidString
        var message = ConversationSend(conversationId: link.file.conversation, content: [.init(text: text)],
                                       senderMessageId: id, sentAtUnixMilliseconds: Int64(Date().timeIntervalSince1970 * 1000))
        if finished != nil { message.ownerReadThroughSequence = 0 }
        message.answersPage = AnsweredPage(sequence: link.sequence, place: link.place, fields: fields.map { .init(name: $0.name, values: $0.values) })
        do {
            try Outbox.shared.enqueue(PendingWork(id: id, created: .now, kind: .message, owner: owner, message: message, finishedSequence: finished), api: api)
            error = nil
            pages?.readSent(server: scope.server, conversationID: link.file.conversation, store: .shared)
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
