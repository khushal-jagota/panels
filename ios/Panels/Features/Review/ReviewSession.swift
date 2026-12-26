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
    private var movedTo: MovedReviewer? { if case .moved(let reviewer) = ending { reviewer } else { nil } }
    var reviewer: String? { movedTo?.name }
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

/// Only the User leaves the card on screen. When the server drops it, it stays with its decision
/// off and a notice says what happened. A proposal that the live view still shows with the owner
/// keeps its decision until that view answers.
struct ReviewQueue: Equatable, Sendable {
    private(set) var summary = true
    private(set) var pinned: ReviewItem?
    private(set) var leaving: ReviewItem?
    private(set) var notice: ReviewNotice?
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
        return leaving ?? notice?.item ?? pinned
    }

    func isSkipped(_ item: ReviewItem) -> Bool {
        item.isReturned ? setAside.contains(item.id) : item.serverSkipped || pendingSkips.isSkipped(item)
    }

    func hidden(_ item: ReviewItem) -> Bool {
        if skipped.contains(item.id) { return true }
        switch pass {
        case .new: return isSkipped(item)
        case .skipped: return !passSkippedIDs.contains(item.id)
        }
    }

    func counts(_ cards: [ReviewItem]) -> ReviewSummary {
        let skippedCount = cards.filter(isSkipped).count
        return ReviewSummary(newCount: cards.count - skippedCount, skippedCount: skippedCount)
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
        if holding, let current = shown {
            if let reviewer = moved(current) {
                notice = ReviewNotice(item: current, ending: .moved(reviewer))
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
            notice = ReviewNotice(item: current.item, ending: ending(of: current.item, in: cards, moved: moved))
            return
        }
        if let current = pinned {
            if let fresh = cards.first(where: { $0.id == current.id }), !skipped.contains(current.id) { pinned = fresh; return }
            // The User's own act on this phone, also on another page, leaves the card at once. It
            // hides the card from `live` before the server's queue drops it.
            let own = actedHere(current) || current.isReturned || (window ?? live).contains { $0.id == current.id }
            if !own {
                let ending = ending(of: current, in: cards, moved: moved)
                // The queue can answer before the live view.
                if ending == .gone, current.isProposal, unsettled(current) { return }
                notice = ReviewNotice(item: current, ending: ending)
                pinned = nil
                return
            }
        }
        pinned = returned.first.flatMap { id in cards.first { $0.id == id } } ?? cards.first { !hidden($0) }
        returned.removeAll { $0 == pinned?.id }
        if pinned == nil { showSummary() }
    }

    private func ending(of item: ReviewItem, in cards: [ReviewItem], moved: (ReviewItem) -> MovedReviewer?) -> ReviewEnding {
        if let newer = cards.last(where: { $0.follows(item) }) { return .newVersion(newer) }
        return moved(item).map(ReviewEnding.moved) ?? .gone
    }

    mutating func openNewVersion() {
        guard let next = notice?.newVersion else { return }
        notice = nil; pinned = next
        skipped.remove(next.id)
        returned.removeAll { $0 == next.id }
    }

    func skipsWholeEntry(_ item: ReviewItem, in cards: [ReviewItem]) -> Bool {
        cards.filter { $0.historyKey == item.historyKey && $0.id != item.id && !$0.isReturned }.allSatisfy(isSkipped)
    }

    mutating func replacePendingSkips(_ list: ReviewSkipList) {
        showSummary()
        pendingSkips = list
        skipped = []
        pass = .new
        passSkippedIDs = []
    }

    mutating func showSummary() {
        summary = true; pinned = nil; notice = nil; leaving = nil
        returned = []; readBeforeRefusal = nil
    }

    mutating func skip(_ item: ReviewItem, reopens: Bool = false) {
        guard shown?.id == item.id else { return }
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

    mutating func resolve(_ item: ReviewItem, coverage: Coverage = .card) {
        guard let shown, shown.id == item.id, leaving == nil else { return }
        leaving = item
        handled[item.id] = coverage
        // The messages that the owner has not seen are the next card.
        if case .messages(let through) = coverage, (shown.latestOwnerMessageSequence ?? 0) > through {
            returned.removeAll { $0 == item.id }
            returned.insert(item.id, at: 0)
        }
    }

    mutating func finishExit(_ item: ReviewItem) {
        guard leaving?.id == item.id else { return }
        if let leaving, pinned?.id == leaving.id { pinned = nil }
        if let leaving, notice?.item.id == leaving.id { notice = nil }
        leaving = nil
    }

    mutating func startPass(_ next: ReviewPass, in cards: [ReviewItem]) {
        summary = false
        skipped = []
        pass = next
        passSkippedIDs = next == .skipped ? Set(cards.filter(isSkipped).map(\.id)) : []
        pinned = nil; notice = nil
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
    /// The Worker that the User deleted or put in the backlog from the card's own menu.
    @ObservationIgnored private var putAwayTicket: String?
    @ObservationIgnored private var server: String?
    /// How the card with this ID ended, read from the home. No text means that the read failed.
    private var reason: (cardID: String, text: String?)?
    @ObservationIgnored private var readingReason: String?
    @ObservationIgnored private let skipStores: (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore
    @ObservationIgnored private var skipStore: ReviewSkipStore?
    @ObservationIgnored private var skipScope: (server: String, name: ReviewSkipStore.Name)?

    init(skipStores: @escaping (AppStore, ReviewSkipStore.Name) -> ReviewSkipStore = { ReviewSkipStore.shared($0, $1) }) {
        self.skipStores = skipStores
    }

    private(set) var exits = 0
    var shown: ReviewItem? { queue.shown }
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
        update(review: store.review, unavailable: rawQueue?.available == false, store: store, savedWork: savedWork,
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
                  let latest = decided.last(where: { $0.kind == "askAnswer" && $0.conversationID == conversation }),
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
        actedHere = { [weak self, askDecisions] item in
            if case .manager(let id) = item.owner, archived.contains(id) { return true }
            if let ticket = item.owningTicketID, ticket == self?.putAwayTicket { return true }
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
        let held = !loaded || unavailable || shown.map { decisions.holdsCard($0.id) } ?? false
        queue.reconcile(live, refusals: refusals, moved: moved,
            window: window, holding: held, actedHere: actedHere, unsettled: unsettled)
        cards = queue.cards(live, refusals: refusals)
        if shown?.owningTicketID != putAwayTicket { putAwayTicket = nil }
    }

    func skip(_ item: ReviewItem, store: AppStore) {
        guard shown?.id == item.id else { return }
        if notice != nil {
            keepWords()
            queue.skip(item)
            reconcile()
            return
        }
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

    /// The line of the ended card. It stays empty while the home is asked.
    var noticeLine: String? {
        guard let notice else { return nil }
        switch notice.ending {
        case .moved(let reviewer): return "\(reviewer.name) reviews this now."
        case .newVersion: return notice.isNewFiling ? "The Worker filed a new version." : "This waits for you again."
        case .gone: return reason.flatMap { $0.cardID == notice.item.id ? $0.text ?? ReviewNotice.notWaiting : nil }
        }
    }

    private func readReason(api: APIClient) {
        guard let notice, notice.ending == .gone else { return }
        let item = notice.item
        guard readingReason != item.id, reason?.cardID != item.id || reason?.text == nil else { return }
        readingReason = item.id
        Task {
            let text = await api.howEnded(item)
            if readingReason == item.id { readingReason = nil }
            if self.notice?.item.id == item.id { reason = (item.id, text) }
        }
    }

    func openNewVersion(_ item: ReviewItem) {
        guard shown?.id == item.id else { return }
        keepWords()
        queue.openNewVersion()
        // Also when the open card waits again by now: it left the screen for the new version.
        exits += 1
        reconcile()
    }

    /// The card's own menu deleted its Worker or put it in the backlog.
    func putAway(_ ticketID: String) {
        if let item = notice?.item, item.owningTicketID == ticketID { keepWords(); queue.skip(item); exits += 1 }
        else { putAwayTicket = ticketID }
        reconcile()
    }

    /// The User leaves an ended card. The new version takes the note when it opens
    /// (`DecisionGuidance.restoreNote`). Other words go to the message box of their agent, unsent.
    private func keepWords() {
        guard let notice, let server else { return }
        let item = notice.item
        switch item.reviewItemType {
        case "message":
            guard let owner = item.owner, let decision = messageDecisions.loaded(item.id),
                  decision.returnedWords == nil, !decision.accepted else { return }
            decision.composer.moveToMessageBox(of: owner)
        case "ask":
            guard let owner = item.owner, let decision = askDecisions.loaded(item.id), !decision.saved else { return }
            for id in decision.editors.keys.sorted() { decision.editors[id]?.moveToMessageBox(of: owner) }
        default:
            guard let decision = decisions.loaded(item.id), let proposal = decision.proposal else { return }
            let note = decision.noteAttachments
            let answers = KeptAnswers.shared.summary(AnswersScope(server: server, ticketID: item.ticketId, proposal: proposal))
            // The same text that comes back keeps its answers itself.
            if answers.changed, notice.newVersion == nil || notice.isNewFiling { note.draft = answers.under(note.draft) }
            if notice.newVersion == nil { note.moveToMessageBox(of: .ticket(item.ticketId)) }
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
        exits == presentation && shown?.id == item.id
    }

    func upcoming(_ count: Int) -> [ReviewItem] {
        let shown = self.shown, newVersion = notice?.newVersion
        // A new version takes the note as it loads, so it loads only once the User opens it.
        let waiting = cards.filter { !queue.hidden($0) && $0.id != shown?.id && $0.id != newVersion?.id }
        return Array(((shown.map { [$0] } ?? []) + waiting).prefix(count))
    }

    func retainLoaded() {
        let ids = Set(cards.map(\.id)).union([shown?.id].compactMap { $0 })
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
    func decision(for item: ReviewItem, savedWork: ReviewSavedWork) -> ReviewMessageDecision {
        if let existing = decisions[item.id] { return existing }
        let decision = ReviewMessageDecision(refreshSavedWork: savedWork.refresh)
        decisions[item.id] = decision
        return decision
    }
    func loaded(_ id: String) -> ReviewMessageDecision? { decisions[id] }
    func refreshAttempts() { for decision in decisions.values { decision.refreshAttempt() } }
    func retain(_ ids: Set<String>) { decisions = decisions.filter { ids.contains($0.key) } }
    func drop(_ id: String) { decisions[id] = nil }
    func skipThrough(_ id: String) -> Int { decisions[id]?.skipThrough ?? 0 }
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
