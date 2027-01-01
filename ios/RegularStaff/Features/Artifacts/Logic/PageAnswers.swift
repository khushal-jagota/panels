import Foundation
import Observation
import SwiftUI

/// What the User chose and wrote in a page of an agent. `assets/htmlAnswers.js` reads the page, and
/// the web writes the same words in `web/src/lib/htmlAnswers.ts`.
struct PageAnswers: Codable, Equatable, Sendable {
    struct Field: Codable, Equatable, Sendable {
        let name: String
        let values: [String]
        fileprivate var written: [String] {
            values.map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        }
    }
    let title: String
    let fields: [Field]
    /// The state of the page before the User used it.
    let initial: [Field]
    /// Tells one version of the questions from the next.
    let form: Int
    /// The fields that the User cannot see.
    let hidden: [String]
    /// The words that were last sent from this page in a chat.
    var sent: String? = nil

    var changed: Bool { fields != initial }
    struct Answer: Equatable, Sendable {
        let name: String
        let words: String
    }

    struct Section: Equatable, Sendable {
        let title: String
        let answers: [Answer]

        var text: String {
            let lines = answers.map { "- \($0.name): \(PageAnswers.indented($0.words))" }
            return (title.isEmpty ? "Answers" : "Answers in “\(title)”") + ":\n" + lines.joined(separator: "\n")
        }

        var visible: Self {
            Self(title: HiddenCharacters.visible(title), answers: answers.map {
                Answer(name: HiddenCharacters.visible($0.name), words: HiddenCharacters.visible($0.words))
            })
        }
    }

    /// Only fields that go to the agent belong in the preview.
    var submitted: [Field] {
        let before = Dictionary(initial.map { ($0.name, $0) }, uniquingKeysWith: { _, last in last })
        return fields.filter { field in
            if hidden.contains(field.name), before[field.name]?.values == field.values { return false }
            return !field.written.isEmpty || before[field.name]?.written.isEmpty == false
        }
    }

    var section: Section? {
        let answers = submitted.map { field -> Answer in
            let words = field.written
            return Answer(name: Self.oneLine(field.name), words: words.isEmpty ? "(empty)" : words.joined(separator: ", "))
        }
        return answers.isEmpty ? nil : Section(title: Self.oneLine(title), answers: answers)
    }

    /// The button of a question that the User pressed. Only our own script in the page says it.
    struct Press: Equatable, Sendable {
        let name: String
        let value: String
        let words: String
    }
    /// What goes to the agent after this press. It is nil when the page says another answer than its button.
    /// The button can show other words than its value, and then both go.
    func text(after press: Press, named title: String) -> String? {
        guard fields == [Field(name: press.name, values: [press.value])] else { return nil }
        let shown = Self.oneLine(press.words)
        let isSame = shown.isEmpty || shown.lowercased() == Self.oneLine(press.value).lowercased()
        let said = isSame ? fields : [Field(name: press.name, values: ["\(shown) (\(press.value))"])]
        return PageAnswers(title: title, fields: said, initial: initial, form: form, hidden: hidden).section?.text
    }

    /// The page writes its names, and a line break in one would add a line that reads as the User's own.
    static func oneLine(_ text: String) -> String {
        text.components(separatedBy: .whitespacesAndNewlines).filter { !$0.isEmpty }.joined(separator: " ")
    }
    private static func indented(_ text: String) -> String {
        text.replacingOccurrences(of: "\r\n", with: "\n").components(separatedBy: .newlines).joined(separator: "\n  ")
    }

    struct Message: Equatable, Sendable {
        /// The page just opened and waits for the answers that were kept.
        let first: Bool
        let title: String
        let fields: [Field]
        let initial: [Field]
        let form: Int
        let hidden: [String]
        /// Which frame in a design it is.
        let part: Int?

        /// The writer of a page can send any message.
        init?(_ body: [String: Any]) {
            func read(_ value: Any?) -> [Field]? {
                guard let rows = value as? [[Any]] else { return nil }
                let fields = rows.compactMap { row -> Field? in
                    guard row.count == 2, let name = row[0] as? String, let values = row[1] as? [String] else { return nil }
                    return Field(name: name, values: values)
                }
                return fields.count == rows.count ? fields : nil
            }
            guard let title = body["title"] as? String, let fields = read(body["fields"]), let initial = read(body["initial"]),
                  let form = body["form"] as? Int, let hidden = body["hidden"] as? [String] else { return nil }
            first = body["first"] as? Bool ?? false
            self.title = title; self.fields = fields; self.initial = initial; self.form = form; self.hidden = hidden
            part = body["part"] as? Int
        }
    }
}

/// The answers of one proposal, which go with its decision, or of the pages of one agent.
struct AnswersScope: Hashable, Sendable {
    let server: String
    let id: String

    init(server: String, ticketID: String, proposal: TicketProposal) {
        self.server = server
        id = "answers:proposal:\(ticketID):\(proposal.field):\(proposal.createdAt)"
    }
    private(set) var reviewMessageID: String?
    init(server: String, owner: ConversationOwner, reviewMessageID: String? = nil, conversationID: String? = nil) {
        self.server = server
        self.reviewMessageID = reviewMessageID
        id = reviewMessageID.map { "answers:review:\($0)" } ?? "answers:send:\(owner.savedName):\(conversationID ?? "")"
    }
    /// Each live page of a message has its own answer.
    init(server: String, page: MessagePageLink) {
        self.server = server
        id = "answers:chat:\(page.file.conversation):\(page.key)"
    }
}

/// Where the answers in an open page go.
enum AnswersGo: Equatable {
    case decision(AnswersScope)
    case agent(ConversationOwner, AnswersScope)

    var scope: AnswersScope { switch self { case .decision(let scope), .agent(_, let scope): scope } }

    enum File {
        case artifact(ConversationOwner)
        case attachment(ConversationFileLink?)
    }

    @MainActor init?(_ dock: ArtifactDock?, file: File, session: ReviewSession?, store: AppStore, conversationID: String? = nil) {
        let server = LocalStore.server(store.baseURL)
        switch dock {
        case .conversation(let owner):
            let conversation: String?
            switch file {
            case .attachment(let link): conversation = link?.conversation
            case .artifact: conversation = conversationID ?? store.currentConversationID(owner) ?? nil
            }
            self = .agent(owner, AnswersScope(server: server, owner: owner, conversationID: conversation))
        case .ticketProposal(let id, let source): self = .decision(AnswersScope(server: server, ticketID: id, proposal: source))
        case .reviewProposal(let id):
            guard let session, let shown = session.waitingCard(id), shown.isProposal, let proposal = session.decisions.decision(for: shown).proposal else { return nil }
            self = .decision(AnswersScope(server: server, ticketID: shown.ticketId, proposal: proposal))
        case .reviewMessage(let id):
            guard let item = session?.waitingCard(id), item.isMessage, let owner = item.owner,
                  let sequence = item.messageSequence, let conversation = item.conversationId,
                  item.addressCurrent else { return nil }
            if let current = store.currentConversationID(owner), current != conversation { return nil }
            switch file {
            case .artifact(let source):
                guard source == owner else { return nil }
            case .attachment(let link):
                guard let link, link.conversation == conversation else { return nil }
                if let page = MessagePageLink(link) {
                    guard page.sequence == sequence else { return nil }
                } else {
                    let messages = session?.messageDecisions.loaded(id)?.messages
                    guard messages?.contains(where: { $0.sequence == sequence && $0.pieces.contains { $0.storedFileId == link.file } }) == true else { return nil }
                }
            }
            self = .agent(owner, AnswersScope(server: server, owner: owner, reviewMessageID: id))
        case nil: return nil
        }
    }
}

/// The answers stay on the phone until they are sent, and after that in case the decision comes back.
@MainActor @Observable final class KeptAnswers {
    static let shared = KeptAnswers()
    private var revision = 0
    @ObservationIgnored private var kept: [AnswersScope: [String: PageAnswers]] = [:]

    struct Summary: Equatable {
        let text: String
        let sections: [PageAnswers.Section]
        var count: Int { sections.reduce(0) { $0 + $1.answers.count } }
        let changed: Bool
        let sent: String?
        /// A decision without answers keeps its note as it is.
        func under(_ note: String) -> String {
            [note.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "" : note, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
        }
    }

    private func saved(_ scope: AnswersScope) -> [String: PageAnswers] {
        _ = revision
        if let pages = kept[scope] { return pages }
        let read = LocalStore.shared.draft(server: scope.server, id: scope.id)
            .flatMap { try? JSONDecoder().decode([String: PageAnswers].self, from: Data($0.utf8)) } ?? [:]
        kept[scope] = read
        return read
    }
    private func keep(_ pages: [String: PageAnswers], in scope: AnswersScope) {
        kept[scope] = pages
        revision += 1
        guard let data = try? JSONEncoder().encode(pages) else { return }
        LocalStore.shared.saveDraft(String(decoding: data, as: UTF8.self), server: scope.server, id: scope.id)
    }

    func summary(server: String, ticketID: String, proposal: TicketProposal) -> Summary {
        summary(AnswersScope(server: server, ticketID: ticketID, proposal: proposal), proposal: proposal)
    }

    /// Everything that goes to the agent from one scope, or from one page of it.
    func summary(_ scope: AnswersScope, page: String? = nil, proposal: TicketProposal? = nil) -> Summary {
        let all = saved(scope)
        let shown: [PageAnswers]
        if let page { shown = all[page].map { [$0] } ?? [] }
        else if all.count > 1 {
            // A design numbers its inner frames in display order. They can finish loading in any order.
            let order = proposal?.answerPages ?? []
            func place(_ key: String) -> (Int, String, Int) {
                let address = String(key.prefix { $0 != "#" })
                let part = Int(key.dropFirst(address.count + 1)) ?? 0
                return (order.firstIndex(of: address) ?? order.count, address, part)
            }
            shown = all.sorted { place($0.key) < place($1.key) }.map(\.value)
        } else { shown = Array(all.values) }
        let sections = shown.compactMap(\.section)
        return Summary(text: sections.map(\.text).joined(separator: "\n\n"), sections: sections.map(\.visible),
                       changed: shown.contains(where: \.changed), sent: shown.first?.sent)
    }

    /// Hands back what the page showed when it closed. Only its first message asks for that.
    @discardableResult
    func hear(_ message: PageAnswers.Message, in scope: AnswersScope, page: String, name: String) -> [PageAnswers.Field]? {
        let key = message.part.map { "\(page)#\($0)" } ?? page
        var pages = saved(scope)
        // The agent can write the same file again with other questions. Then the old answers go.
        let before = pages[key].flatMap { $0.form == message.form ? $0 : nil }
        let fields = message.first ? before?.fields : nil
        let title = message.title.trimmingCharacters(in: .whitespacesAndNewlines)
        let sent = message.first || before?.fields == message.fields ? before?.sent : nil
        pages[key] = PageAnswers(title: title.isEmpty ? name : title, fields: fields ?? message.fields, initial: message.initial, form: message.form, hidden: message.hidden, sent: sent)
        keep(pages, in: scope)
        return fields
    }

    func files(_ scope: AnswersScope) -> [String] { saved(scope).keys.sorted() }

    func answers(_ scope: AnswersScope, page: String) -> PageAnswers? { saved(scope)[page] }
    /// The home has the answer.
    func forget(_ scope: AnswersScope) {
        if !saved(scope).isEmpty { keep([:], in: scope) }
    }

    func sent(_ text: String?, in scope: AnswersScope, page: String) {
        var pages = saved(scope)
        pages[page]?.sent = text
        keep(pages, in: scope)
    }
}

/// The words on the screen when a press began.
struct PressedWords {
    private var began: String?
    private var ended: Date?

    mutating func press(_ isPressed: Bool, words: String, at time: Date = .now) {
        if isPressed { began = words; ended = nil } else { ended = time }
    }
    /// True when `words` are those from the start of the press. A press by VoiceOver or a keyboard has no start and uses `shown`.
    mutating func take(shown: String, now words: String, at time: Date = .now) -> Bool {
        defer { began = nil; ended = nil }
        let isOld = ended.map { time.timeIntervalSince($0) > 0.5 } ?? false
        let first = isOld ? nil : began
        return (first ?? shown) == words
    }
}

extension [PageAnswers.Field]? {
    /// As the page reads it. A page that has no kept answers still waits for this.
    var forPage: Any {
        guard let fields = self else { return NSNull() }
        return fields.map { field -> [Any] in [field.name, field.values] }
    }
}

extension EnvironmentValues {
    /// Set where a proposal waits for a decision of the User.
    @Entry var answersScope: AnswersScope? = nil
    @Entry var artifactDock: ArtifactDock? = nil
}

/// The home puts the closed page of a file in a frame that stays where it is. So the app opens a pressed link itself.
enum ClosedFileLinks {
    static let door = "regularStaffClosedLink"
    /// It runs in the app's own script world, and before the scripts of the frame.
    static let script = """
    if (parent !== window && parent === top) addEventListener("click", (event) => {
      if (!event.isTrusted || !document.documentElement.matches("[data-regular-staff-closed], [data-panels-closed]")) return;
      const link = event.composedPath().find((one) => one instanceof Element && one.matches("a[href], area[href]"));
      if (!link || link.getAttribute("href").startsWith("#") || !/^https?:$/.test(new URL(link.href, document.baseURI).protocol)) return;
      event.preventDefault();
      event.stopImmediatePropagation();
      webkit.messageHandlers.regularStaffClosedLink.postMessage(new URL(link.href, document.baseURI).href);
    }, true);
    """
}

/// A snapshot of the answers shown beside the draft. The words also reach older homes
/// that do not know how to save several page references on one message.
struct ReplyAnswers: Equatable {
    struct Tile: Equatable {
        let scope: AnswersScope
        let page: String
        let summary: KeptAnswers.Summary
        let answer: AnsweredPage?

        @MainActor func remove() { KeptAnswers.shared.sent(summary.text, in: scope, page: page) }
    }

    var tiles: [Tile] = []
    var pages: [AnsweredPage] { tiles.compactMap(\.answer) }
    var text: String { tiles.map(\.summary.text).joined(separator: "\n\n") }

    @MainActor mutating func add(_ scope: AnswersScope, page: String, link: MessagePageLink? = nil) {
        let kept = KeptAnswers.shared
        guard let answers = kept.answers(scope, page: page), let section = answers.section,
              section.text != answers.sent else { return }
        let answer = link.map { link in
            AnsweredPage(sequence: link.sequence, place: link.place, fields: answers.submitted.map { .init(name: $0.name, values: $0.values) })
        }
        tiles.append(Tile(scope: scope, page: page, summary: kept.summary(scope, page: page), answer: answer))
    }

    func including(_ words: String) -> String {
        [words, text].filter { !$0.isEmpty }.joined(separator: "\n\n")
    }

    func including(_ content: [ConversationSend.Piece]) -> [ConversationSend.Piece] {
        guard !tiles.isEmpty else { return content }
        var result = content
        if let words = result.first?.text { result[0].text = including(words) }
        else { result.insert(.init(text: text), at: 0) }
        return result
    }

    func attach(to message: inout ConversationSend) {
        guard !tiles.isEmpty else { return }
        message.content = including(message.content)
        message.answeredPages = pages
        let sequences = Set(pages.map(\.sequence))
        if message.ownerReadThroughSequence == nil || !sequences.isEmpty {
            message.ownerFinishedSequences = sequences.sorted()
        }
    }

    /// Read only complete answer blocks at the end, as the web bubble does.
    static func split(_ text: String) -> (words: String, tiles: [KeptAnswers.Summary]) {
        guard text.contains("Answers") else { return (text, []) }
        var blocks = text.components(separatedBy: "\n\n")
        var tiles: [KeptAnswers.Summary] = []
        while let block = blocks.last {
            let lines = block.components(separatedBy: "\n")
            guard let heading = lines.first, lines.count > 1 else { break }
            let title: String
            if heading == "Answers:" { title = "" }
            else if heading.hasPrefix("Answers in “"), heading.hasSuffix("”:") {
                title = String(heading.dropFirst("Answers in “".count).dropLast(2))
            } else { break }
            var answers: [PageAnswers.Answer] = []
            for line in lines.dropFirst() {
                if line.hasPrefix("- "), let split = line.dropFirst(2).range(of: ": ") {
                    answers.append(.init(name: String(line[line.index(line.startIndex, offsetBy: 2)..<split.lowerBound]),
                                         words: String(line[split.upperBound...])))
                } else if line.hasPrefix("  "), let previous = answers.popLast() {
                    answers.append(.init(name: previous.name, words: previous.words + "\n" + line.dropFirst(2)))
                } else { return (blocks.joined(separator: "\n\n"), tiles.reversed()) }
            }
            let section = PageAnswers.Section(title: title, answers: answers)
            tiles.append(.init(text: block, sections: [section.visible], changed: false, sent: block))
            blocks.removeLast()
        }
        return (blocks.joined(separator: "\n\n"), tiles.reversed())
    }
}
