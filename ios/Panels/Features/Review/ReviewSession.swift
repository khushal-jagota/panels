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

/// A refused decision, reply or mark read. Its card comes back as the next card with the
/// server's reason and the saved note.
struct ReviewRefusal: Equatable, Sendable {
    let item: ReviewItem
    let note: String
    /// One refused attempt; each is the next card once.
    let refusalID: String
    /// Set for an approval or a send-back.
    var decision: ReturnedDecision?
}

/// Who reviews a proposal now after it moved away from the User.
struct MovedReviewer: Equatable, Sendable {
    let name: String
    let principal: Principal
}

/// A proposal that moved to another reviewer while it was on screen.
struct ReviewNotice: Equatable, Sendable {
    let item: ReviewItem
    /// Who reviews it now, as the card says it.
    let reviewer: String
    /// Who reviews it now, so the card shows the matching face beside the role.
    let principal: Principal
}

/// Review's two passes: the cards that are not skipped, and the skipped ones.
enum ReviewPass: Equatable, Sendable { case new, skipped }

/// The summary screen's words, from the server's cards and any unsent local skips.
struct ReviewSummary: Equatable, Sendable {
    static let newPassTitle = "Review new"
    static let skippedPassTitle = "Review skipped"
    let newCount: Int
    let skippedCount: Int
    /// The words the Live Activity says too (ios/LiveActivity/ReviewActivityContentState.swift).
    var wording: ReviewCountWording { ReviewCountWording(newCount: newCount, skippedCount: skippedCount) }
    var headline: String { wording.headline }
    var detail: String { wording.detail }
    /// The passes the summary offers, new first.
    var passes: [ReviewPass] { (newCount > 0 ? [.new] : []) + (skippedCount > 0 ? [.skipped] : []) }
    /// The other pass, for the top bar of a card in `pass`. `shortTitle` is for a bar too
    /// narrow for the title beside the card's own action.
    func otherPass(from pass: ReviewPass) -> (pass: ReviewPass, title: String, shortTitle: String)? {
        switch pass {
        case .new: skippedCount > 0 ? (.skipped, "\(Self.skippedPassTitle) (\(skippedCount))", "Skipped (\(skippedCount))") : nil
        case .skipped: newCount > 0 ? (.new, Self.newPassTitle, Self.newPassTitle) : nil
        }
    }
}

/// Review's queue on the phone, one card per purpose. Every rule here is a function of
/// the server-owned `/api/review/queue` response and what happened on this phone during this run.
///
/// The card on screen is always in the latest queue: it leaves when the server drops it, so
/// nothing read or handled elsewhere stays on screen. Four things hold a card that the queue
/// no longer has: its own exit while it runs, a refused decision, a proposal that moved to
/// another reviewer while on screen (a notice until Skip), and a proposal that the live view
/// still shows with the owner, until that view says what happened to it.
struct ReviewQueue: Equatable, Sendable {
    /// The summary screen is up. The app opens on it.
    private(set) var summary = true
    /// The card on screen, kept by identity: a later refresh does not replace it while still waiting.
    private(set) var pinned: ReviewItem?
    /// The card running its exit after the owner handled it here.
    private(set) var leaving: ReviewItem?
    private(set) var notice: ReviewNotice?
    /// Cards skipped in this pass. They stay hidden until the next pass starts.
    private(set) var skipped: Set<String> = []
    /// Skipped cards of refused decisions. The server does not know these cards, so the skip
    /// holds for this run.
    private(set) var setAside: Set<String> = []
    /// Unsent offline skips waiting for `POST /api/review-skips`.
    var pendingSkips = ReviewSkipList()
    private(set) var pass = ReviewPass.new
    /// The card IDs that were skipped when the skipped pass began.
    private(set) var passSkippedIDs: Set<String> = []
    /// Cards handled here, hidden until saved work or the server queue catches up, so a
    /// handled card is never shown again before then. A refusal brings it back.
    enum Coverage: Equatable, Sendable {
        case card
        case markRead(through: Int)
        case reply(through: Int)
    }
    private(set) var handled: [String: Coverage] = [:]
    private(set) var seenRefusals: Set<String> = []
    /// Cards that came back and were not on screen since. They are next, skipped or not.
    private(set) var returned: [String] = []
    /// The card that was open when its reason arrived. The reason waits until the card opens
    /// again, so it does not move the text under the reader.
    private(set) var readBeforeRefusal: String?
    /// The card on screen when the app went to the background, and the connection
    /// session then. The first fresh queue of a later session decides whether it is still there.
    private(set) var away: (cardID: String, session: Int)?

    static func == (lhs: ReviewQueue, rhs: ReviewQueue) -> Bool {
        lhs.summary == rhs.summary && lhs.pinned == rhs.pinned && lhs.leaving == rhs.leaving && lhs.notice == rhs.notice
            && lhs.skipped == rhs.skipped && lhs.setAside == rhs.setAside && lhs.handled == rhs.handled
            && lhs.pendingSkips == rhs.pendingSkips && lhs.pass == rhs.pass && lhs.passSkippedIDs == rhs.passSkippedIDs
            && lhs.seenRefusals == rhs.seenRefusals && lhs.returned == rhs.returned && lhs.readBeforeRefusal == rhs.readBeforeRefusal && lhs.away?.cardID == rhs.away?.cardID && lhs.away?.session == rhs.away?.session
    }

    /// The queue in server order, with refused decisions first.
    func cards(_ live: [ReviewItem], refusals: [ReviewRefusal]) -> [ReviewItem] {
        let refusedIDs = Set(refusals.map(\.item.id))
        let remaining = live.filter { !isHandled($0) && !refusedIDs.contains($0.id) }
        var seen: Set<String> = []
        return (refusals.map(\.item).filter { !isHandled($0) } + remaining).filter { seen.insert($0.id).inserted }
    }

    private func isHandled(_ item: ReviewItem) -> Bool {
        switch handled[item.id] {
        case .card: true
        // The first remaining message can share the old timestamp and card ID.
        case .markRead(let through): item.ownerReadThroughSequence < through
        case .reply(let through): item.unreadRunIsCovered(through: through)
        case nil: false
        }
    }

    /// The card on screen; nil is the summary.
    var shown: ReviewItem? {
        guard !summary else { return nil }
        return leaving ?? notice?.item ?? pinned
    }

    /// True when the server marked this card skipped, or an unsent local skip covers it.
    func isSkipped(_ item: ReviewItem) -> Bool {
        item.isReturned ? setAside.contains(item.id) : item.serverSkipped || pendingSkips.isSkipped(item)
    }

    /// Not part of this pass: skipped in it; in the new pass, skipped; in the skipped pass, not
    /// in the set of cards skipped when the pass began.
    func hidden(_ item: ReviewItem) -> Bool {
        if skipped.contains(item.id) { return true }
        switch pass {
        case .new: return isSkipped(item)
        case .skipped: return !passSkippedIDs.contains(item.id)
        }
    }

    /// Exact card counts from the server-owned queue and any unsent local skips.
    func counts(_ cards: [ReviewItem]) -> ReviewSummary {
        let skippedCount = cards.filter(isSkipped).count
        return ReviewSummary(newCount: cards.count - skippedCount, skippedCount: skippedCount)
    }

    /// Brings the queue up to the latest server response.
    /// - `moved`: who reviews a proposal now, when it waits for someone else.
    /// - `unsettled`: the live view does not show yet why the queue dropped this proposal.
    /// - `freshSession`: the connection session whose first fresh queue this is, if any.
    /// - `window`: the queue's cards before saved work hides any; nil when it is `live`.
    mutating func reconcile(_ live: [ReviewItem], refusals: [ReviewRefusal], moved: (ReviewItem) -> MovedReviewer?, freshSession: Int?,
                            window: [ReviewItem]? = nil, holding: Bool = false,
                            unsettled: (ReviewItem) -> Bool = { _ in false }) {
        var liveHandled = Set(live.filter(isHandled).map(\.id))
        // Saved work can hide the old run before a newer message joins it offline.
        for item in window ?? [] where item.isMessage {
            if case .markRead = handled[item.id], isHandled(item) { liveHandled.insert(item.id) }
        }
        let heldAsks = Set((window ?? live).filter { $0.isAsk && $0.waitingSince != ReviewItem.unknownAskTime }.map(\.id))
        handled = handled.filter { liveHandled.contains($0.key) || heldAsks.contains($0.key) }
        if leaving == nil {
            for refusal in refusals where !seenRefusals.contains(refusal.refusalID) { handled[refusal.item.id] = nil }
        }
        let cards = cards(live, refusals: refusals)
        let newRefusals = refusals.filter { !seenRefusals.contains($0.refusalID) }
        if let away, let freshSession, freshSession > away.session {
            self.away = nil
            // A card that left while the app was away gives way to the summary, or to a card that came back.
            if !summary && returned.isEmpty && newRefusals.isEmpty && !cards.contains(where: { $0.id == away.cardID }) { showSummary() }
        }
        // A refusal that lands during an exit is next once the exit ends.
        if leaving != nil { return }
        if holding, let current = shown {
            if let reviewer = moved(current) {
                notice = ReviewNotice(item: current, reviewer: reviewer.name, principal: reviewer.principal)
                pinned = nil
            }
            return
        }
        seenRefusals.formUnion(refusals.map(\.refusalID))
        if summary { return }
        for refusal in newRefusals {
            if refusal.item.id == shown?.id {
                if refusal.decision != nil { readBeforeRefusal = refusal.item.id }
            } else if !returned.contains(refusal.item.id) {
                skipped.remove(refusal.item.id)
                returned.append(refusal.item.id)
            }
        }
        returned.removeAll { id in !cards.contains { $0.id == id } }
        defer { if readBeforeRefusal != shown?.id { readBeforeRefusal = nil } }
        if let current = notice {
            if let back = cards.first(where: { $0.id == current.item.id }) { notice = nil; pinned = back; return }
            if let reviewer = moved(current.item) { notice = ReviewNotice(item: current.item, reviewer: reviewer.name, principal: reviewer.principal); return }
            notice = nil; pinned = nil
        }
        if let current = pinned {
            // The card on screen stays until the owner acts on it here, even when it changed.
            if let fresh = cards.first(where: { $0.id == current.id }), !skipped.contains(current.id) { pinned = fresh; return }
            if current.isProposal, !cards.contains(where: { $0.id == current.id }), let reviewer = moved(current) {
                notice = ReviewNotice(item: current, reviewer: reviewer.name, principal: reviewer.principal)
                pinned = nil
                return
            }
            // The queue can answer before the live view. A decision saved on this phone hides
            // the card from `live` only, so that card leaves at once.
            if current.isProposal, !(window ?? live).contains(where: { $0.id == current.id }), unsettled(current) { return }
        }
        pinned = returned.first.flatMap { id in cards.first { $0.id == id } } ?? cards.first { !hidden($0) }
        returned.removeAll { $0 == pinned?.id }
        if pinned == nil { showSummary() }
    }

    /// True when every remaining card of `item`'s entry is already skipped.
    func skipsWholeEntry(_ item: ReviewItem, in cards: [ReviewItem]) -> Bool {
        cards.filter { $0.historyKey == item.historyKey && $0.id != item.id && !$0.isReturned }.allSatisfy(isSkipped)
    }

    /// Resets pass state when another server answers.
    mutating func replacePendingSkips(_ list: ReviewSkipList) {
        showSummary()
        pendingSkips = list
        skipped = []
        pass = .new
        passSkippedIDs = []
    }

    mutating func showSummary() {
        summary = true; pinned = nil; notice = nil; away = nil; leaving = nil
        returned = []; readBeforeRefusal = nil
    }

    /// Skip is per card. The session queues the server-stamped mark for `POST /api/review-skips`.
    /// `reopens` is set for a card whose reason arrived under the reader: it opens again with it.
    mutating func skip(_ item: ReviewItem, reopens: Bool = false) {
        guard shown?.id == item.id else { return }
        away = nil
        if reopens {
            readBeforeRefusal = nil
            returned.insert(item.id, at: 0)
        } else {
            skipped.insert(item.id)
            if item.isReturned { setAside.insert(item.id) }
        }
        if notice?.item.id == item.id { notice = nil }
        if pinned?.id == item.id { pinned = nil }
    }

    /// Handled here: the card stays only while its exit runs.
    mutating func resolve(_ item: ReviewItem, coverage: Coverage = .card) {
        guard shown?.id == item.id, leaving == nil else { return }
        leaving = item
        away = nil
        handled[item.id] = coverage
    }

    /// The exit of `item` finished. The next reconcile shows the next card.
    mutating func finishExit(_ item: ReviewItem) {
        guard leaving?.id == item.id else { return }
        if let leaving, pinned?.id == leaving.id { pinned = nil }
        if let leaving, notice?.item.id == leaving.id { notice = nil }
        leaving = nil
    }

    /// Starts "Review new" or "Review skipped" immediately over the server-owned queue.
    mutating func startPass(_ next: ReviewPass, in cards: [ReviewItem]) {
        summary = false
        away = nil
        skipped = []
        pass = next
        passSkippedIDs = next == .skipped ? Set(cards.filter(isSkipped).map(\.id)) : []
        pinned = nil; notice = nil
        returned = []; readBeforeRefusal = nil
    }

    /// The app went to the background during `session`.
    mutating func leaveApp(session: Int) {
        away = shown.flatMap { $0.id == leaving?.id ? nil : ($0.id, session) }
    }
}

/// Review's queue and loaded cards. The shell owns it and feeds it from `GET /api/review/queue`.
@MainActor @Observable final class ReviewSession {
    private(set) var queue = ReviewQueue()
    /// The queue in order, as the summary and the read-ahead see it.
    private(set) var cards: [ReviewItem] = []
    /// Each refused reply's, answer's or mark read's reason, by card.
    private(set) var refusalNotes: [String: String] = [:]
    private var returnedDecisions: [String: ReturnedDecision] = [:]
    /// Why the decision on this card came back.
    func returnedDecision(_ cardID: String) -> ReturnedDecision? {
        queue.readBeforeRefusal == cardID ? nil : returnedDecisions[cardID]
    }
    /// Goes up when a decision comes back to a card while the app runs.
    private(set) var decisionReturns = 0
    @ObservationIgnored private var knownReturns: Set<String>?
    @ObservationIgnored let decisions = ReviewProposalDecisions()
    @ObservationIgnored let messageDecisions = ReviewMessageDecisions()
    @ObservationIgnored let askDecisions = ReviewAskDecisions()
    @ObservationIgnored private var live: [ReviewItem] = []
    @ObservationIgnored private var window: [ReviewItem] = []
    @ObservationIgnored private var refusals: [ReviewRefusal] = []
    /// Reads the refusals again. What the note boxes hold and which card is open can change
    /// between two updates.
    @ObservationIgnored private var readRefusals: () -> [ReviewRefusal] = { [] }
    @ObservationIgnored private var moved: (ReviewItem) -> MovedReviewer? = { _ in nil }
    @ObservationIgnored private var unsettled: (ReviewItem) -> Bool = { _ in false }
    /// The unsent skip store for a server. Tests supply their own.
    @ObservationIgnored private let skipStores: (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore
    @ObservationIgnored private var skipStore: ReviewSkipStore?
    @ObservationIgnored private var skipScope: (server: String, name: ReviewSkipStore.Name)?

    init(skipStores: @escaping (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore = { ReviewSkipStore.shared($0, $1) }) {
        self.skipStores = skipStores
    }

    /// Identifies a card presentation after an exit or an explicit summary selection.
    private(set) var exits = 0
    var shown: ReviewItem? { queue.shown }
    var notice: ReviewNotice? { queue.notice }
    var summary: ReviewSummary { queue.counts(cards) }
    var pass: ReviewPass { queue.pass }
    /// True once an available server queue has been admitted.
    private(set) var loaded = false
    /// True when the server explicitly reported `available: false` (fail closed).
    private(set) var unavailable = false

    /// Updates the session from the latest `/api/review/queue` response and saved outbox work.
    func update(store: AppStore, savedWork: ReviewSavedWork) {
        let rawQueue = store.reviewQueueResource.value
        update(review: store.review, unavailable: rawQueue?.available == false, store: store, savedWork: savedWork,
               session: store.connectionSession, connected: store.followsChanges)
    }

    /// Updates the session from an explicit projected `ReviewResponse` (used by tests and `update(store:...)`).
    func update(review: ReviewResponse?, unavailable: Bool = false, store: AppStore, savedWork: ReviewSavedWork, session: Int, connected: Bool) {
        let server = LocalStore.server(store.baseURL)
        let decided = savedWork.decisions(server)
        self.unavailable = unavailable
        let decidedHere = Set(window.map(\.id)).subtracting(live.map(\.id))
        window = review?.items ?? []
        live = ReviewSavedWork.cards(window, decisions: decided)
        // Undo took the decision back, so its card can be decided again.
        for item in live where decidedHere.contains(item.id) { decisions.dropResolved(item.id) }
        let view = store.view
        let presentation = store.presentation
        var asks: [ReviewRefusal] = []
        for item in window where item.isAsk && item.keyRequest == nil {
            guard let conversation = item.conversationId,
                  let latest = decided.last(where: { $0.kind == "askAnswer" && $0.conversationID == conversation }),
                  latest.refused, let work = Outbox.shared.work(server, id: latest.id), let answer = work.askAnswer else { continue }
            let matches = (item.pendingAsk?.askIdentity).map { $0 == answer.request.id }
                ?? (item.waitingSince != ReviewItem.unknownAskTime && work.reviewAskWaitingSince == item.waitingSince)
            if matches { asks.append(ReviewRefusal(item: item, note: latest.note, refusalID: latest.refusalAttempt)) }
        }
        readRefusals = { [window, live, weak self] in
            // A proposal that was decided here cannot take an older decision.
            ReviewSavedWork.refusals(decided, live: window.filter { item in !item.isProposal || live.contains(item) }, title: { summary in
                presentation?.ticketsById[summary.ticketID ?? ""]?.title ?? Outbox.shared.work(server, id: summary.id)?.ticketTitle
            }, waits: { item in view.flatMap { presentation?.proposalWaits(item, in: $0) } ?? nil },
               settled: { version in view.flatMap { presentation?.settledReason(version, in: $0) } },
               known: review != nil, shown: self?.shown?.id, note: { savedWork.note(server, $0) }) + asks
        }
        // The owner's own move from the card takes the card away, so it shows no notice.
        moved = { [decisions] item in
            decisions.isMovingReviewer(item.id) ? nil : view.flatMap { presentation?.movedReviewer(for: item, in: $0) }
        }
        unsettled = { [decisions] item in
            decisions.isMovingReviewer(item.id) || connected && view.flatMap { presentation?.waitsForOwner(item, in: $0) } == true
        }
        loaded = review != nil
        loadPendingSkips(server: server, name: review?.skipStoreName, store: store)
        // The queue is its own read: a live connection can still show the old one.
        reconcile(freshSession: review?.current == true ? session : nil)
        noteReturns(decided, known: savedWork.key?.server == server)
        // When following changes, flush any offline skips waiting in the store.
        if connected { sendSkips(store: store) }
    }

    private func refreshRefusals() {
        refusals = readRefusals()
        returnedDecisions = Dictionary(refusals.compactMap { refusal in refusal.decision.map { (refusal.item.id, $0) } }, uniquingKeysWith: { first, _ in first })
        refusalNotes = Dictionary(refusals.filter { $0.decision == nil }.map { ($0.item.id, $0.note) }, uniquingKeysWith: { first, _ in first })
        // A refused decision's card acts again on a fresh read of its proposal. A refusal can mean
        // that this phone holds an old Ticket, so the card reads past the shared copy one time.
        for refusal in refusals {
            decisions.dropResolved(refusal.item.id)
            if let returned = refusal.decision, !returned.gaveUp, knownReturns?.contains(returned.attempt) == false, !refusal.item.isReturned {
                decisions.decision(for: refusal.item).readsDirectly = true
            }
        }
    }

    /// A refusal from before this run is already known. One with no card stays silent.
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
        // The home at this address got its lasting name. It is the same home.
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

    /// The Reviewer sheet closed, so the card follows the queue again.
    func reviewerSheetClosed() { reconcile() }

    private func reconcile(freshSession: Int? = nil) {
        refreshRefusals()
        let held = shown.map { decisions.holdsCard($0.id) } ?? false
        queue.reconcile(live, refusals: refusals, moved: moved, freshSession: freshSession,
            window: window, holding: held, unsettled: unsettled)
        cards = queue.cards(live, refusals: refusals)
    }

    func skip(_ item: ReviewItem, store: AppStore) {
        guard shown?.id == item.id else { return }
        refreshRefusals()
        let reopens = queue.readBeforeRefusal == item.id && returnedDecisions[item.id] != nil
        if item.isReturned || reopens {
            queue.skip(item, reopens: reopens)
            if reopens { exits += 1 }
            reconcile()
            return
        }
        let current = window.first { $0.id == item.id } ?? item
        let whole = queue.skipsWholeEntry(current, in: cards)
        // The queue can already hold a message that arrived after the card read its run.
        let shown = item.isMessage ? messageDecisions.skipThrough(item.id) : nil
        if let skipStore {
            skipStore.enqueue(current, at: Date.now.timeIntervalSince1970, whole: whole, messagesThrough: shown)
            queue.pendingSkips = skipStore.pendingList
        } else {
            queue.pendingSkips = queue.pendingSkips.skipping(current, at: Date.now.timeIntervalSince1970, whole: whole, messagesThrough: shown)
        }
        queue.skip(item)
        // A card offered again reads its run again, as a freshly opened card does.
        if item.isMessage { messageDecisions.drop(item.id) }
        reconcile()
        sendSkips(store: store)
    }

    func resolve(_ item: ReviewItem, coverage: ReviewQueue.Coverage = .card) { queue.resolve(item, coverage: coverage) }

    func finishExit(_ item: ReviewItem) {
        guard queue.leaving?.id == item.id else { return }
        if item.isMessage { messageDecisions.drop(item.id) }
        queue.finishExit(item)
        exits += 1
        reconcile()
    }

    /// Starts "Review new" or "Review skipped" immediately.
    func startPass(_ next: ReviewPass) {
        reconcile()
        queue.startPass(next, in: cards)
        exits += 1
        for item in cards where item.isMessage { messageDecisions.drop(item.id) }
        reconcile()
    }

    func showSummary() {
        queue.showSummary()
        exits += 1
        reconcile()
    }

    func presents(_ item: ReviewItem, at presentation: Int) -> Bool {
        exits == presentation && shown?.id == item.id
    }

    func leaveApp(session: Int) { queue.leaveApp(session: session) }

    /// The shown card and the next few waiting ones, which are read ahead.
    func upcoming(_ count: Int) -> [ReviewItem] {
        let shown = self.shown
        let waiting = cards.filter { !queue.hidden($0) && $0.id != shown?.id }
        return Array(((shown.map { [$0] } ?? []) + waiting).prefix(count))
    }

    /// Drops loaded cards that left the queue.
    func retainLoaded() {
        let ids = Set(cards.map(\.id)).union([shown?.id].compactMap { $0 })
        decisions.retain(ids)
        messageDecisions.retain(ids)
        askDecisions.retain(ids)
    }
}

/// Proposal decisions keyed by card, shared by the visible card and the read-ahead.
@MainActor final class ReviewProposalDecisions {
    private var decisions: [String: ReviewDecision] = [:]
    func decision(for item: ReviewItem) -> ReviewDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewDecision()
        decisions[item.id] = decision
        return decision
    }
    var all: [ReviewDecision] { Array(decisions.values) }
    /// An approval that saves, or an open Reviewer sheet, keeps its card on screen.
    func holdsCard(_ id: String) -> Bool { decisions[id].map { $0.savingApproval || $0.choosingReviewer } ?? false }
    func isMovingReviewer(_ id: String) -> Bool { decisions[id]?.movingReviewer == true }
    func dropResolved(_ id: String) { if decisions[id]?.resolved == true { decisions[id] = nil } }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
}

/// Message decisions keyed by card, shared by the visible card and the read-ahead.
@MainActor final class ReviewMessageDecisions {
    private var decisions: [String: ReviewMessageDecision] = [:]
    func decision(for item: ReviewItem, savedWork: ReviewSavedWork) -> ReviewMessageDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewMessageDecision(refreshSavedWork: savedWork.refresh)
        decisions[item.id] = decision
        return decision
    }
    func refreshAttempts() { for decision in decisions.values { decision.refreshAttempt() } }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
    func drop(_ id: String) { decisions[id] = nil }
    func skipThrough(_ id: String) -> Int { decisions[id]?.skipThrough ?? 0 }
}

/// Ask decisions keyed by card, shared by the visible card and the read-ahead.
@MainActor final class ReviewAskDecisions {
    private var decisions: [String: ReviewAskDecision] = [:]
    func decision(for item: ReviewItem) -> ReviewAskDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewAskDecision()
        decisions[item.id] = decision
        return decision
    }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
}
