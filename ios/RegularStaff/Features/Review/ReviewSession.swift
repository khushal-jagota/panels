import CoreGraphics
import Foundation
import Observation

/// Decide once at the start, even if the strip moves or reaches its end.
/// A web region must answer for this drag before the card can take it.
enum ReviewSwipe: Equatable {
    enum Region: Equatable {
        case strip(CGRect)
        case web(CGRect, answer: Answer?)
    }
    struct Answer: Equatable {
        let touch: UUID
        let ownsSwipe: Bool
    }
    case card, strip, web(UUID)

    init(start: CGPoint, regions: [Region]) {
        for region in regions {
            switch region {
            case .strip(let frame) where frame.contains(start): self = .strip; return
            case .web(let frame, _) where frame.contains(start): self = .web(UUID()); return
            default: continue
            }
        }
        self = .card
    }

    func movesCard(in regions: [Region]) -> Bool {
        switch self {
        case .card: return true
        case .strip: return false
        case .web(let touch):
            return regions.contains { region in
                guard case .web(_, let answer?) = region else { return false }
                return answer.touch == touch && !answer.ownsSwipe
            }
        }
    }
}

struct ReviewRefusal: Equatable, Sendable {
    let item: ReviewItem
    let note: String
    let refusalID: String
    var isReply = false
    var decision: ReturnedDecision?
}

struct MovedReviewer: Equatable, Sendable {
    let name: String
    let principal: Principal
}

enum ReviewEnding: Equatable, Sendable {
    case moved(MovedReviewer)
    case newVersion(ReviewItem)
    /// Decided, read, answered, deleted or put away. The queue does not say which.
    case gone
}

/// The open card no longer waits. It stays until the User leaves it.
struct ReviewNotice: Equatable, Sendable {
    static let notWaiting = "This no longer waits for you."
    let item: ReviewItem
    let ending: ReviewEnding
    var movedTo: MovedReviewer? { if case .moved(let reviewer) = ending { reviewer } else { nil } }
    var principal: Principal? { movedTo?.principal }
    var newVersion: ReviewItem? { if case .newVersion(let item) = ending { item } else { nil } }
    /// A Reviewer who hands the proposal back gives the same text a new number.
    var isNewFiling: Bool { newVersion.map { $0.waitingSince > item.waitingSince } ?? false }
    var button: String { newVersion == nil ? "Next card" : isNewFiling ? "See the new version" : "Open it again" }
}

enum ReviewPass: Equatable, Sendable { case new, skipped }

struct ReviewSummary: Equatable, Sendable {
    static let newPassTitle = "Review new"
    static let skippedPassTitle = "Review skipped"
    let newCount: Int
    let skippedCount: Int
    /// The count leaves these out, because only the web can answer them.
    var claims = 0
    static func claimsWait(_ claims: Int) -> String { claims == 1 ? "A claim waits on the web." : "Claims wait on the web." }
    private var onlyClaims: Bool { claims > 0 && newCount + skippedCount == 0 }
    /// The words the Live Activity says too (ios/LiveActivity/ReviewActivityContentState.swift).
    var wording: ReviewCountWording { ReviewCountWording(newCount: newCount, skippedCount: skippedCount) }
    var headline: String { onlyClaims ? Self.claimsWait(claims) : wording.headline }
    var detail: String? { onlyClaims ? nil : wording.detail }
    var passes: [ReviewPass] { (newCount > 0 ? [.new] : []) + (skippedCount > 0 ? [.skipped] : []) }
    func otherPass(from pass: ReviewPass) -> (pass: ReviewPass, title: String, shortTitle: String)? {
        switch pass {
        case .new: skippedCount > 0 ? (.skipped, "\(Self.skippedPassTitle) (\(skippedCount))", "Skipped (\(skippedCount))") : nil
        case .skipped: newCount > 0 ? (.new, Self.newPassTitle, Self.newPassTitle) : nil
        }
    }
}

/// The queue can change behind a conversation or while the phone shows a saved list.
struct ReviewVisit {
    let started = Date()
    private var waiting: Set<String>?

    mutating func confirm(_ review: ReviewResponse, on page: [ReviewItem]) {
        guard waiting == nil, let first = page.first else { return }
        // The shell can publish the confirmed queue before it updates the page.
        let current = review.items.lazy.filter { $0.historyKey == first.historyKey }
        waiting = Set(page.map(\.id)).union(current.map(\.id))
    }

    func arrived(_ item: ReviewItem) -> Bool {
        waiting?.contains(item.id) == false
    }
}

/// One box on the page. All waiting messages of a conversation stand in one box, and a message that
/// arrives while the User looks at the page has a box of its own below it.
struct ReviewBox: Identifiable, Equatable {
    let items: [ReviewItem]
    var arrived = false
    var together: Bool { !arrived && items[0].messageSequence != nil }
    var id: String { together ? "together:\(items[0].conversationId ?? "")" : items[0].id }

    static func boxes(of items: [ReviewItem], arrived: (ReviewItem) -> Bool) -> [ReviewBox] {
        var boxes: [ReviewBox] = []
        for item in items {
            let box = ReviewBox(items: [item], arrived: item.isMessage && arrived(item))
            if box.together, let place = boxes.firstIndex(where: { $0.id == box.id }) {
                boxes[place] = ReviewBox(items: (boxes[place].items + [item]).sorted { ($0.messageSequence ?? 0) < ($1.messageSequence ?? 0) })
            } else { boxes.append(box) }
        }
        return boxes
    }
}

/// Only the User leaves the card on screen. When the server drops it, it stays with its decision
/// off and a notice says what happened. A proposal that the live view still shows with the owner
/// keeps its decision until that view answers.
struct ReviewQueue: Equatable, Sendable {
    struct MessageWork {
        var draft = false
        /// Each unanswered form and whether it has unsent input.
        var forms: [Int: Bool] = [:]

        /// `answering` is true when the reply has the answers of a form, also of a form in another message.
        func waitsAfter(_ submitted: Set<Int>, typedReply: Bool = false, answering: Bool = false) -> Bool {
            if draft && !typedReply { return true }
            return forms.contains { place, edited in
                !submitted.contains(place) && (edited || ((answering || !submitted.isEmpty) && !typedReply))
            }
        }
    }

    private(set) var summary = true
    private(set) var page: [ReviewItem] = []
    private(set) var notices: [String: ReviewNotice] = [:]
    var pinned: ReviewItem? { page.first }
    var notice: ReviewNotice? { pinned.flatMap { notices[$0.id] } }
    private(set) var leaving: ReviewItem?
    /// The other messages of the box that leaves.
    private var leavingTogether: [ReviewItem] = []
    private(set) var skipped: Set<String> = []
    /// The server does not know the cards of refused decisions, so the skip holds for this run.
    private(set) var setAside: Set<String> = []
    var pendingSkips = ReviewSkipList()
    private(set) var pass = ReviewPass.new
    private(set) var passSkippedIDs: Set<String> = []
    enum Coverage: Equatable, Sendable {
        case card
        case messages(through: Int)
    }
    private(set) var handled: [String: Coverage] = [:]
    private(set) var seenRefusals: Set<String> = []
    private(set) var returned: [String] = []
    /// The reason waits until the card opens again, so it does not move the text under the
    /// reader.
    private(set) var readBeforeRefusal: String?

    func cards(_ live: [ReviewItem], refusals: [ReviewRefusal]) -> [ReviewItem] {
        let refusedIDs = Set(refusals.map(\.item.id))
        let remaining = live.filter { !isHandled($0) && !refusedIDs.contains($0.id) }
        var seen: Set<String> = []
        return (refusals.map(\.item).filter { !isHandled($0) } + remaining).filter { seen.insert($0.id).inserted }.map(pastHandledMessages)
    }

    /// The queue still holds the finished messages until the server applies the reply or the read mark.
    private func pastHandledMessages(_ item: ReviewItem) -> ReviewItem {
        guard item.isMessage, case .messages(let through) = handled[item.id] else { return item }
        var item = item
        item.ownerReadThroughSequence = max(item.ownerReadThroughSequence, through)
        return item
    }

    private func isHandled(_ item: ReviewItem) -> Bool {
        switch handled[item.id] {
        case .card: true
        case .messages(let through): item.ownerReadThroughSequence < through && (item.latestOwnerMessageSequence ?? 0) <= through
        case nil: false
        }
    }

    var shown: ReviewItem? {
        guard !summary else { return nil }
        return pinned
    }

    func isSkipped(_ item: ReviewItem) -> Bool {
        item.isReturned ? setAside.contains(item.id) : item.serverSkipped || pendingSkips.isSkipped(item)
    }

    func waiting(_ cards: [ReviewItem]) -> [ReviewItem] {
        let newPages = Set(cards.lazy.filter { !isSkipped($0) }.map(\.historyKey))
        return cards.filter { item in
            if skipped.contains(item.id) { return false }
            return pass == .new ? newPages.contains(item.historyKey) : passSkippedIDs.contains(item.id)
        }
    }

    func counts(_ cards: [ReviewItem]) -> ReviewSummary {
        let pages = Dictionary(grouping: cards, by: \.historyKey)
        let skippedCount = pages.values.filter { $0.allSatisfy(isSkipped) }.count
        return ReviewSummary(newCount: pages.count - skippedCount, skippedCount: skippedCount)
    }

    mutating func reconcile(_ live: [ReviewItem], refusals: [ReviewRefusal], moved: (ReviewItem) -> MovedReviewer?,
                            window: [ReviewItem]? = nil, holding: Bool = false, actedHere: (ReviewItem) -> Bool = { _ in false },
                            unsettled: (ReviewItem) -> Bool = { _ in false }) {
        var liveHandled = Set(live.filter(isHandled).map(\.id))
        // Saved work can hide the old run before a newer message joins it.
        for item in live + (window ?? []) where item.isMessage {
            if case .messages(let through) = handled[item.id], item.ownerReadThroughSequence < through { liveHandled.insert(item.id) }
        }
        let heldAsks = Set((window ?? live).filter { $0.isAsk && $0.waitingSince != ReviewItem.unknownAskTime }.map(\.id))
        handled = handled.filter { liveHandled.contains($0.key) || heldAsks.contains($0.key) }
        if leaving == nil {
            for refusal in refusals where !seenRefusals.contains(refusal.refusalID) { handled[refusal.item.id] = nil }
        }
        let cards = cards(live, refusals: refusals)
        let newRefusals = refusals.filter { !seenRefusals.contains($0.refusalID) }
        // A refusal that lands during an exit is next once the exit ends.
        if leaving != nil { return }
        if holding, shown != nil {
            for current in page {
                if let reviewer = moved(current) { notices[current.id] = ReviewNotice(item: current, ending: .moved(reviewer)) }
            }
            return
        }
        seenRefusals.formUnion(refusals.map(\.refusalID))
        if summary { return }
        for refusal in newRefusals {
            if page.contains(where: { $0.id == refusal.item.id }) {
                if refusal.decision != nil { readBeforeRefusal = refusal.item.id }
            } else if !returned.contains(refusal.item.id) {
                skipped.remove(refusal.item.id)
                returned.append(refusal.item.id)
            }
        }
        returned.removeAll { id in !cards.contains { $0.id == id } }
        let previous = page.first?.historyKey
        let fresh = Dictionary(uniqueKeysWithValues: cards.map { ($0.id, $0) })
        var kept: [ReviewItem] = []
        for current in page {
            if let updated = fresh[current.id] {
                notices[current.id] = nil
                kept.append(updated)
            } else if actedHere(current) || current.isReturned || (window ?? live).contains(where: { $0.id == current.id }) {
                notices[current.id] = nil
            } else {
                let result = ending(of: current, in: cards, moved: moved)
                if result != .gone || !current.isProposal || !unsettled(current) {
                    notices[current.id] = ReviewNotice(item: current, ending: result)
                }
                kept.append(current)
            }
        }
        page = kept
        if page.isEmpty {
            let first = returned.first.flatMap { fresh[$0] } ?? waiting(cards).first
            guard let first else { showSummary(); return }
            page = cards.filter { $0.historyKey == first.historyKey && !skipped.contains($0.id) }
        } else {
            let ids = Set(page.map(\.id))
            let added = cards.filter { $0.historyKey == previous && !ids.contains($0.id) && !skipped.contains($0.id) }
            page += added
        }
        let open = Set(page.map(\.id))
        returned.removeAll { open.contains($0) }
        if let id = readBeforeRefusal, !open.contains(id) { readBeforeRefusal = nil }
    }

    private func ending(of item: ReviewItem, in cards: [ReviewItem], moved: (ReviewItem) -> MovedReviewer?) -> ReviewEnding {
        if let newer = cards.last(where: { $0.follows(item) }) { return .newVersion(newer) }
        return moved(item).map(ReviewEnding.moved) ?? .gone
    }

    mutating func dismiss(_ item: ReviewItem) {
        page.removeAll { $0.id == item.id }
        notices[item.id] = nil
    }

    mutating func openNewVersion(_ item: ReviewItem) {
        guard let next = notices[item.id]?.newVersion else { return }
        for old in page where notices[old.id]?.newVersion?.id == next.id { dismiss(old) }
    }

    mutating func replacePendingSkips(_ list: ReviewSkipList) {
        showSummary()
        pendingSkips = list
        skipped = []
        pass = .new
        passSkippedIDs = []
    }

    mutating func showSummary() {
        summary = true; page = []; notices = [:]; leaving = nil; leavingTogether = []
        returned = []; readBeforeRefusal = nil
    }

    mutating func skip(_ item: ReviewItem, reopens: Bool = false) {
        guard page.contains(where: { $0.id == item.id }) else { return }
        if reopens {
            readBeforeRefusal = nil
            returned.insert(item.id, at: 0)
        } else {
            skipped.insert(item.id)
            if item.isReturned { setAside.insert(item.id) }
        }
        dismiss(item)
    }

    mutating func resolve(_ item: ReviewItem, with others: [ReviewItem] = [], coverage: Coverage = .card) {
        guard let shown = page.first(where: { $0.id == item.id }), leaving == nil else { return }
        leaving = item
        leavingTogether = others
        for item in [item] + others { handled[item.id] = coverage }
        // The messages that the owner has not seen are the next card.
        if case .messages(let through) = coverage, (shown.latestOwnerMessageSequence ?? 0) > through {
            returned.removeAll { $0 == item.id }
            returned.insert(item.id, at: 0)
        }
    }

    /// Skips select pages for a pass. On an open page every unfinished card counts.
    func waitingOnPage(except id: String? = nil) -> ReviewItem? {
        page.first { $0.id != id && notices[$0.id] == nil }
    }

    func revealAfterRemoval(visible: Set<String>) -> String? {
        guard let next = waitingOnPage(), !visible.contains(next.id) else { return nil }
        return next.id
    }

    mutating func finishExit(_ item: ReviewItem) {
        guard leaving?.id == item.id else { return }
        for item in [item] + leavingTogether { dismiss(item) }
        leaving = nil; leavingTogether = []
    }

    mutating func startPass(_ next: ReviewPass, in cards: [ReviewItem]) {
        summary = false
        skipped = []
        pass = next
        let groups = Dictionary(grouping: cards, by: \.historyKey)
        passSkippedIDs = next == .skipped ? Set(groups.values.filter { $0.allSatisfy(isSkipped) }.flatMap { $0.map(\.id) }) : []
        page = []; notices = [:]; leaving = nil; leavingTogether = []
        returned = []; readBeforeRefusal = nil
    }
}

private extension ReviewItem {
    func follows(_ other: ReviewItem) -> Bool {
        isProposal && other.isProposal && ticketId == other.ticketId && field == other.field
            && (waitingSince, proposalID ?? 0) > (other.waitingSince, other.proposalID ?? 0)
    }
}

@MainActor @Observable final class ReviewSession {
    private(set) var queue = ReviewQueue()
    private(set) var cards: [ReviewItem] = []
    private(set) var refusalNotes: [String: String] = [:]
    private var returnedDecisions: [String: ReturnedDecision] = [:]
    func returnedDecision(_ cardID: String) -> ReturnedDecision? {
        queue.readBeforeRefusal == cardID ? nil : returnedDecisions[cardID]
    }
    private(set) var decisionReturns = 0
    @ObservationIgnored private var knownReturns: Set<String>?
    @ObservationIgnored let decisions = ReviewProposalDecisions()
    @ObservationIgnored let messageDecisions = ReviewMessageDecisions()
    @ObservationIgnored let askDecisions = ReviewAskDecisions()
    @ObservationIgnored private let stateChange = MessageStateChange()
    @ObservationIgnored private var live: [ReviewItem] = []
    @ObservationIgnored private var window: [ReviewItem] = []
    @ObservationIgnored private var refusals: [ReviewRefusal] = []
    /// What the note boxes hold and which card is open can change between two updates.
    @ObservationIgnored private var readRefusals: () -> [ReviewRefusal] = { [] }
    @ObservationIgnored private var moved: (ReviewItem) -> MovedReviewer? = { _ in nil }
    @ObservationIgnored private var unsettled: (ReviewItem) -> Bool = { _ in false }
    @ObservationIgnored private var actedHere: (ReviewItem) -> Bool = { _ in false }
    @ObservationIgnored private var server: String?
    /// How the card with this ID ended, read from the home. No text means that the read failed.
    private var reasons: [String: String] = [:]
    @ObservationIgnored private var readingReasons: Set<String> = []
    @ObservationIgnored private let skipStores: (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore
    @ObservationIgnored private var skipStore: ReviewSkipStore?
    @ObservationIgnored private var skipScope: (server: String, name: ReviewSkipStore.Name)?

    init(skipStores: @escaping (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore = { ReviewSkipStore.shared($0, $1) }) {
        self.skipStores = skipStores
    }

    private(set) var exits = 0 { didSet { visit = ReviewVisit() } }
    private(set) var visit = ReviewVisit()
    /// The User opens the page or returns to it.
    func beginVisit() { visit = ReviewVisit() }
    func confirmVisit(_ review: ReviewResponse) { visit.confirm(review, on: page) }
    var boxes: [ReviewBox] { ReviewBox.boxes(of: page, arrived: visit.arrived) }
    func box(with id: String) -> ReviewBox? { boxes.first { $0.items.contains { $0.id == id } } }
    /// The part of a box that still waits, or its first part once all of them ended.
    func lead(of box: ReviewBox) -> ReviewItem { box.items.first { queue.notices[$0.id] == nil } ?? box.items[0] }
    func hasEnded(_ box: ReviewBox) -> Bool { box.items.allSatisfy { queue.notices[$0.id] != nil } }
    var shown: ReviewItem? { queue.shown }
    var page: [ReviewItem] { queue.page }
    /// A card that ended elsewhere can still be on the page.
    func waitingCard(_ id: String) -> ReviewItem? {
        guard !queue.summary, queue.notices[id] == nil, page.contains(where: { $0.id == id }) else { return nil }
        let matches = cards.filter { $0.id == id }
        return matches.count == 1 ? matches[0] : nil
    }
    private(set) var presented: Set<String> = []
    func present(_ ids: [String]) { presented.formUnion(ids) }
    var shownMessages: [ReviewBox] {
        boxes.filter { box in box.items[0].isMessage && !hasEnded(box) && box.items.contains { presented.contains($0.id) } }
    }
    var notice: ReviewNotice? { queue.notice }
    var summary: ReviewSummary {
        var summary = queue.counts(cards)
        summary.claims = claims
        return summary
    }
    private var claims = 0
    var pass: ReviewPass { queue.pass }
    private(set) var loaded = false
    private(set) var unavailable = false

    func update(store: AppStore, savedWork: ReviewSavedWork) {
        let rawQueue = store.reviewQueueResource.value
        update(review: store.review, unavailable: rawQueue?.unavailableReason != nil, store: store, savedWork: savedWork,
               connected: store.followsChanges)
    }

    func update(review: ReviewResponse?, unavailable: Bool = false, store: AppStore, savedWork: ReviewSavedWork, connected: Bool) {
        let server = LocalStore.server(store.baseURL)
        if let old = self.server, old != server { queue.showSummary(); exits += 1 }
        self.server = server
        let decided = savedWork.decisions(server)
        self.unavailable = unavailable
        claims = review?.claims ?? 0
        let decidedHere = Set(window.map(\.id)).subtracting(live.map(\.id))
        // The cards of a Manager leave at the press on Archive.
        window = (review?.items ?? []).filter { item in
            if case .manager(let id) = item.owner { !store.archives.leaving.contains(id) } else { true }
        }
        live = ReviewSavedWork.cards(window, decisions: decided)
        stateChange.schedule(decided.compactMap { $0.comesBackLater(than: .now) }.min()) { [weak self] in
            self?.update(review: review, unavailable: unavailable, store: store, savedWork: savedWork, connected: connected)
        }
        for item in live where decidedHere.contains(item.id) { decisions.dropResolved(item.id) }
        let view = store.view
        let presentation = store.presentation
        var asks: [ReviewRefusal] = []
        for item in window where item.isAsk && item.keyRequest == nil {
            guard let conversation = item.conversationId,
                  let latest = decided.last(where: { $0.kind == "askAnswer" && $0.conversationID == conversation && (item.requestID == nil || item.requestID == $0.askID) }),
                  latest.comesBack(now: .now), let work = Outbox.shared.work(server, id: latest.id), let answer = work.askAnswer else { continue }
            let matches = (item.pendingAsk?.askIdentity).map { $0 == answer.request.id }
                ?? (item.waitingSince != ReviewItem.unknownAskTime && work.reviewAskWaitingSince == item.waitingSince)
            if matches { asks.append(ReviewRefusal(item: item, note: latest.note, refusalID: latest.refusalAttempt)) }
        }
        let openAsks = Set(window.compactMap(\.pendingAsk?.askIdentity) + window.compactMap(\.keyRequest?.cardId))
        for saved in decided where saved.kind == "askAnswer" && saved.refused {
            guard let work = Outbox.shared.work(server, id: saved.id), case .connection(let card, _) = work.askAnswer?.request,
                  !openAsks.contains(card), let owner = work.owner else { continue }
            let (kind, id) = switch owner {
            case .ticket(let id): ("ticket", id)
            case .manager(let id): ("manager", id)
            case .chief: ("chief", "chief")
            }
            let item = ReviewItem(reviewItemType: ReviewItem.lateAnswerType, field: saved.id,
                                  title: presentation?.ticketsById[id]?.title ?? "Connection request",
                                  waitingSince: work.reviewAskWaitingSince ?? 0, conversationId: saved.conversationID,
                                  ownerKind: kind, ownerId: id)
            asks.append(ReviewRefusal(item: item, note: saved.note, refusalID: saved.refusalAttempt))
        }
        readRefusals = { [window, live, weak self] in
            ReviewSavedWork.refusals(decided, live: window.filter { item in !item.isProposal || live.contains(item) }, title: { summary in
                presentation?.ticketsById[summary.ticketID ?? ""]?.title ?? Outbox.shared.work(server, id: summary.id)?.ticketTitle
            }, waits: { item in view.flatMap { presentation?.proposalWaits(item, in: $0) } ?? nil },
               settled: { version in view.flatMap { presentation?.settledReason(version, in: $0) } },
               known: review != nil, shown: self?.shown?.id, note: { savedWork.note(server, $0) }) + asks
        }
        moved = { [decisions] item in
            decisions.isMovingReviewer(item.id) ? nil : view.flatMap { presentation?.movedReviewer(for: item, in: $0) }
        }
        unsettled = { [decisions] item in
            decisions.isMovingReviewer(item.id) || connected && view.flatMap { presentation?.waitsForOwner(item, in: $0) } == true
        }
        let archived = store.archives.leaving
        actedHere = { [askDecisions] item in
            if case .manager(let id) = item.owner, archived.contains(id) { return true }
            return ReviewSavedWork.cards([item], decisions: decided).isEmpty || askDecisions.loaded(item.id)?.settledKey(item) == true
        }
        loaded = review != nil
        loadPendingSkips(server: server, name: review?.skipStoreName, store: store)
        reconcile()
        readReason(api: store.client)
        noteReturns(decided, known: savedWork.key?.server == server)
        if connected { sendSkips(store: store) }
    }

    private func refreshRefusals() {
        refusals = readRefusals()
        returnedDecisions = Dictionary(refusals.compactMap { refusal in refusal.decision.map { (refusal.item.id, $0) } }, uniquingKeysWith: { first, _ in first })
        refusalNotes = Dictionary(refusals.filter { $0.decision == nil && !$0.isReply }.map { ($0.item.id, Undelivered.sentence(Undelivered.reason(in: $0.note))) }, uniquingKeysWith: { first, _ in first })
        // A refusal can mean that this phone holds an old Ticket, so the card reads past the
        // shared copy one time.
        for refusal in refusals {
            decisions.dropResolved(refusal.item.id)
            if let returned = refusal.decision, !returned.gaveUp, knownReturns?.contains(returned.attempt) == false, !refusal.item.isReturned {
                decisions.decision(for: refusal.item).readsDirectly = true
            }
        }
    }

    private func noteReturns(_ decided: [OutgoingStore.Summary], known: Bool) {
        guard known else { return }
        guard let before = knownReturns else {
            knownReturns = Set(decided.filter { $0.isDecision && $0.refused }.map(\.refusalAttempt))
            return
        }
        let new = Set(returnedDecisions.values.map(\.attempt)).subtracting(before)
        guard !new.isEmpty else { return }
        knownReturns = before.union(new)
        decisionReturns += 1
    }

    private func loadPendingSkips(server: String, name: ReviewSkipStore.Name?, store: AppStore) {
        guard let name, skipScope?.server != server || skipScope?.name != name else { return }
        let previous = skipScope
        skipScope = (server, name)
        // The same store keeps a batch that is out from going a second time under the new name.
        if previous?.server == server, let skipStore { skipStore.open(name) }
        else { skipStore = skipStores(store, name) }
        let pending = skipStore?.pendingList ?? ReviewSkipList()
        var replacing = previous != nil
        if let previous, previous.server == server, case .installation = previous.name, case .scope = name { replacing = false }
        if replacing {
            queue.replacePendingSkips(pending)
            exits += 1
        } else {
            queue.pendingSkips = pending
        }
    }

    private func sendSkips(store: AppStore) {
        guard let skipStore else { return }
        Task { [weak self] in
            guard await skipStore.sendPending(), let self, self.skipStore === skipStore else { return }
            await store.reviewQueueResource.refreshNow()
            guard self.skipStore === skipStore else { return }
            self.queue.pendingSkips = skipStore.pendingList
            self.reconcile()
        }
    }

    func reviewerSheetClosed() { reconcile() }

    private func reconcile() {
        refreshRefusals()
        // A queue that is missing or unavailable is empty, and that says nothing about the card.
        let held = !loaded || unavailable || page.contains { decisions.holdsCard($0.id) }
        queue.reconcile(live, refusals: refusals, moved: moved,
            window: window, holding: held, actedHere: actedHere, unsettled: unsettled)
        for notice in queue.notices.values {
            if let next = notice.newVersion { decisions.decision(for: next).holdsPreviousDraft = true }
        }
        presented.formIntersection(page.map(\.id))
        cards = queue.cards(live, refusals: refusals)
    }

    func skip(_ item: ReviewItem, store: AppStore) {
        guard page.contains(where: { $0.id == item.id }) else { return }
        refreshRefusals()
        keepWords()
        let visible = page.filter { presented.contains($0.id) || $0.id == item.id }
        let active = visible.filter { !$0.isReturned && queue.notices[$0.id] == nil }
        if var combined = active.first {
            combined.skipMark = active.reduce(ReviewSkipWireMarks()) { $0.merged($1.effectiveSkipMark) }
            let whole = page.allSatisfy { visible.contains($0) || queue.isSkipped($0) }
            let now = Date.now.timeIntervalSince1970
            if let skipStore {
                skipStore.enqueue(combined, at: now, whole: whole)
                queue.pendingSkips = skipStore.pendingList
            } else {
                queue.pendingSkips = queue.pendingSkips.skipping(combined, at: now, whole: whole)
            }
        }
        for card in visible {
            queue.skip(card, reopens: queue.readBeforeRefusal == card.id && returnedDecisions[card.id] != nil)
            if card.isMessage { messageDecisions.drop(card.id) }
        }
        exits += 1
        reconcile()
        sendSkips(store: store)
    }

    func canMarkRead(_ box: ReviewBox) -> Bool {
        guard let decision = messageDecisions.loaded(box.items[0].id) else { return false }
        return !decision.busy && !decision.holdsDraft
    }

    func markAllRead(_ messages: [ReviewBox], api: APIClient) {
        for box in messages {
            guard canMarkRead(box), let decision = messageDecisions.loaded(box.items[0].id) else { continue }
            do {
                try decision.finishShown(box.items.filter { presented.contains($0.id) }, api: api)
                let finished = finished(in: box)
                queue.resolve(finished[0], with: Array(finished.dropFirst()))
                queue.finishExit(finished[0])
                messageDecisions.drop(finished[0].id)
            } catch { decision.error = error.localizedDescription }
        }
        if page.isEmpty { exits += 1 }
        reconcile()
    }

    /// What leaves with a reply or a read mark: the messages that it finishes, and those that ended before.
    /// The reply of a late box can be saved after the box joined the others, and finishes its own message alone.
    func finished(in shown: ReviewBox) -> [ReviewItem] {
        guard shown.together, let decision = messageDecisions.loaded(shown.items[0].id) else { return shown.items }
        // The rows can change behind an open menu, so the box is read again.
        let box = self.box(with: shown.items[0].id) ?? shown
        let done = box.items.filter { decision.finishes($0) || queue.notices[$0.id] != nil }
        return done.isEmpty ? [lead(of: box)] : done
    }

    func close(_ box: ReviewBox) {
        for item in box.items { close(item) }
    }

    func close(_ item: ReviewItem) {
        guard let notice = queue.notices[item.id] else { return }
        keepWords(notice)
        if notice.newVersion != nil { queue.openNewVersion(item) }
        else { queue.dismiss(item) }
        reconcile()
    }

    func resolve(_ item: ReviewItem, coverage: ReviewQueue.Coverage = .card) { queue.resolve(item, coverage: coverage) }
    /// Each message of a box has its own identity, so nothing newer can hide behind it.
    func resolve(together items: [ReviewItem]) { queue.resolve(items[0], with: Array(items.dropFirst())) }

    func finishExit(_ item: ReviewItem) {
        guard queue.leaving?.id == item.id else { return }
        if item.isMessage { messageDecisions.finish(item) }
        queue.finishExit(item)
        if page.isEmpty { exits += 1 }
        reconcile()
    }

    /// The line of the ended card. It stays empty while the home is asked.
    var noticeLine: String? {
        guard let notice else { return nil }
        return noticeLine(for: notice)
    }

    func noticeLine(for notice: ReviewNotice) -> String? {
        switch notice.ending {
        case .moved(let reviewer): return "\(reviewer.name) reviews this now."
        case .newVersion: return notice.isNewFiling ? "The Worker filed a new version." : "This waits for you again."
        case .gone: return reasons[notice.item.id]
        }
    }

    private func readReason(api: APIClient) {
        let reads = ReviewMessageReads()
        reasons = reasons.filter { queue.notices[$0.key] != nil }
        for notice in queue.notices.values where notice.ending == .gone {
            let item = notice.item
            guard reasons[item.id] == nil, readingReasons.insert(item.id).inserted else { continue }
            Task {
                let text = await api.howEnded(item, reads: reads)
                readingReasons.remove(item.id)
                if queue.notices[item.id] != nil { reasons[item.id] = text ?? ReviewNotice.notWaiting }
            }
        }
    }

    /// The card's own menu deleted its Worker or put it in the backlog.
    func putAway(_ ticketID: String) {
        guard shown?.owningTicketID == ticketID else { return }
        keepWords()
        for item in page { queue.skip(item) }
        exits += 1
        reconcile()
    }

    /// The User leaves an ended card. The new version takes the note when it opens
    /// (`DecisionGuidance.restoreNote`). Other words go to the message box of their agent, unsent.
    private func keepWords() {
        for notice in queue.notices.values { keepWords(notice) }
    }

    private func keepWords(_ notice: ReviewNotice) {
        guard let server else { return }
        let item = notice.item
        switch item.reviewItemType {
        case "message":
            // The box can still hold messages that wait, and its words with them.
            guard let owner = item.owner, let decision = messageDecisions.loaded(item.id), box(with: item.id).map({ hasEnded($0) }) != false,
                  decision.returnedWords == nil, !decision.accepted else { return }
            decision.composer.moveToMessageBox(of: owner)
        case "ask":
            guard let owner = item.owner, let decision = askDecisions.loaded(item.id), !decision.saved else { return }
            for id in decision.editors.keys.sorted() { decision.editors[id]?.moveToMessageBox(of: owner) }
        default:
            guard let decision = decisions.loaded(item.id), let proposal = decision.proposal else { return }
            let note = decision.noteAttachments
            let answers = KeptAnswers.shared.summary(server: server, ticketID: item.ticketId, proposal: proposal)
            // The same text that comes back keeps its answers itself.
            if answers.changed, notice.newVersion == nil || notice.isNewFiling { note.draft = answers.under(note.draft) }
            if let next = notice.newVersion, let replacement = decisions.loaded(next.id) {
                replacement.holdsPreviousDraft = false
                if let newProposal = replacement.proposal {
                    _ = DecisionGuidance.restoreNote(server: server, ticketID: item.ticketId, proposal: newProposal)
                    replacement.noteAttachments.reloadDraft()
                }
            } else { note.moveToMessageBox(of: .ticket(item.ticketId)) }
        }
    }

    func startPass(_ next: ReviewPass) {
        keepWords()
        reconcile()
        queue.startPass(next, in: cards)
        exits += 1
        for item in cards where item.isMessage { messageDecisions.drop(item.id) }
        reconcile()
    }

    func showSummary() {
        keepWords()
        queue.showSummary()
        exits += 1
        reconcile()
    }

    func presents(_ item: ReviewItem, at presentation: Int) -> Bool {
        exits == presentation && page.contains { $0.id == item.id }
    }

    func upcoming(_ count: Int) -> [ReviewItem] {
        // The open page takes one slot, even when it has several cards.
        let open = Set(page.map(\.id))
        let waiting = queue.waiting(cards).filter { !open.contains($0.id) }
        return page + waiting.prefix(max(0, page.isEmpty ? count : count - 1))
    }

    /// All waiting messages of the conversations of these cards, as they stand when their page opens.
    func boxesAhead(_ items: [ReviewItem]) -> [ReviewBox] {
        let conversations = Set(items.map(\.conversationId))
        return ReviewBox.boxes(of: cards.filter { $0.isMessage && conversations.contains($0.conversationId) }, arrived: { _ in false })
    }

    func retainLoaded() {
        let ids = Set(cards.map(\.id)).union(page.map(\.id))
        decisions.retain(ids)
        messageDecisions.retain(ids)
        askDecisions.retain(ids)
    }
}

@MainActor final class ReviewProposalDecisions {
    private var decisions: [String: ReviewDecision] = [:]
    func decision(for item: ReviewItem) -> ReviewDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewDecision()
        decisions[item.id] = decision
        return decision
    }
    var all: [ReviewDecision] { Array(decisions.values) }
    func loaded(_ id: String) -> ReviewDecision? { decisions[id] }
    func holdsCard(_ id: String) -> Bool { decisions[id].map { $0.savingDecision || $0.choosingReviewer } ?? false }
    func isMovingReviewer(_ id: String) -> Bool { decisions[id]?.movingReviewer == true }
    func dropResolved(_ id: String) { if decisions[id]?.resolved == true { decisions[id] = nil } }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
}

@MainActor final class ReviewMessageDecisions {
    private var decisions: [String: ReviewMessageDecision] = [:]
    /// Every message of a box leads to the one decision of that box.
    func decision(for box: ReviewBox, savedWork: ReviewSavedWork) -> ReviewMessageDecision {
        let held = box.items.compactMap { decisions[$0.id] }.first { $0.together == box.together }
        let decision = held ?? ReviewMessageDecision(together: box.together, refreshSavedWork: savedWork.refresh)
        for item in box.items where decisions[item.id] !== decision {
            if let own = decisions[item.id] { decision.join(own, of: item) }
            decisions[item.id] = decision
        }
        return decision
    }
    func load(_ boxes: [ReviewBox], savedWork: ReviewSavedWork, api: APIClient, shownAt: ContinuousClock.Instant? = nil) async {
        let reads = ReviewMessageReads()
        for box in boxes {
            guard !Task.isCancelled else { return }
            let decision = decision(for: box, savedWork: savedWork)
            await decision.load(item: box.items[0], members: box.items, api: api, shownAt: shownAt, reads: reads)
        }
    }
    func loaded(_ id: String) -> ReviewMessageDecision? { decisions[id] }
    func refreshAttempts() { for decision in decisions.values { decision.refreshAttempt() } }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
    /// A message can leave the one box with the reply of its own earlier box. The one box then stays as it is.
    func finish(_ item: ReviewItem) {
        if let box = decisions[item.id], box.together, !box.hasFinished { decisions[item.id] = nil }
        else { drop(item.id) }
    }
    func drop(_ id: String) {
        guard let decision = decisions[id] else { return }
        decisions = decisions.filter { $0.value !== decision }
    }
}

@MainActor final class ReviewAskDecisions {
    private var decisions: [String: ReviewAskDecision] = [:]
    func decision(for item: ReviewItem) -> ReviewAskDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewAskDecision()
        decisions[item.id] = decision
        return decision
    }
    func loaded(_ id: String) -> ReviewAskDecision? { decisions[id] }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
}
