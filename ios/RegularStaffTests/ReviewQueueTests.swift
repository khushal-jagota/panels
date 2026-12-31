import CoreGraphics
import Foundation
import XCTest
@testable import RegularStaff

final class ReviewQueueTests: XCTestCase {
    private let proposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 1)
    private let ticketMessage = ReviewItem(reviewItemType: "message", title: "A", waitingSince: 2, conversationId: "a-conversation", ownerKind: "ticket", ownerId: "a")
    private let chiefMessage = ReviewItem(reviewItemType: "message", title: "Chief", waitingSince: 3, conversationId: "chief", ownerKind: "chief", ownerId: "chief")
    private let ask = ReviewItem(reviewItemType: "ask", title: "Manager", waitingSince: 4, conversationId: "manager", ownerKind: "manager", ownerId: "m")

    func testAnAnswerLeavesOnlyTheWorkStillDue() {
        var work = ReviewQueue.MessageWork(forms: [1: false, 2: false])
        XCTAssertTrue(work.waitsAfter([1]))
        XCTAssertFalse(work.waitsAfter([1, 2]))
        XCTAssertFalse(work.waitsAfter([]), "A blank form does not prevent Mark read")
        XCTAssertFalse(work.waitsAfter([1], typedReply: true))
        work.forms[2] = true
        XCTAssertTrue(work.waitsAfter([]))
        XCTAssertTrue(work.waitsAfter([1], typedReply: true))
        work.draft = true
        XCTAssertTrue(work.waitsAfter([1, 2]), "A page button must not discard a draft or recording")
        XCTAssertFalse(work.waitsAfter([1, 2], typedReply: true))
    }

    func testOneWorkerWithFourCardsCountsOnce() throws {
        let data = Data(#"""
        {"available":true,"entries":[{"kind":"ticket","id":"a","title":"Pier","recap":"Ready",
          "stage":"plan","waiting_since":1,"skipped":false,"skip_mark":{},"messages":[],"cards":[
          {"kind":"message","identity":"message:c:4","conversation_id":"c","sequence":4,"waiting_since":1,"skipped":true,"skip_mark":{"messages":{"c":4}}},
          {"kind":"proposal","identity":"proposal:p","ticket_id":"a","field":"plan","proposal_id":1,"waiting_since":2,"skipped":false,"skip_mark":{"proposal":{"identity":"p","order":[2,1]}}},
          {"kind":"future"},
          {"kind":"ask","identity":"ask:first","conversation_id":"c","request_id":"first","waiting_since":3,"skipped":false,"skip_mark":{"asks":{"first":3}}},
          {"kind":"ask","identity":"ask:second","conversation_id":"c","request_id":"second","waiting_since":3,"skipped":false,"skip_mark":{"asks":{"second":3}}}
        ]}]}
        """#.utf8)
        let cards = try XCTUnwrap(ReviewQueueResponse.decode(data).reviewResponse(current: true)).items
        XCTAssertEqual(cards.map(\.reviewItemType), ["message", "proposal", "ask", "ask"])
        XCTAssertEqual(Set(cards.map(\.id)).count, 4)
        XCTAssertEqual(ReviewQueue().counts(cards).newCount, 1)
        XCTAssertEqual(ReviewQueue().counts(cards).skippedCount, 0)

        var queue = ReviewQueue()
        queue.startPass(.new, in: cards)
        reconcile(&queue, cards)
        XCTAssertEqual(queue.page, cards)
        var visit = ReviewVisit()
        visit.confirm(ReviewResponse(items: cards), on: queue.page)
        var late = cards[0]
        late.cardIdentity = "message:c:7"
        late.latestOwnerMessageSequence = 7
        reconcile(&queue, [late] + cards.dropLast())
        XCTAssertEqual(queue.page, cards + [late])
        XCTAssertEqual(queue.notices[cards[3].id]?.ending, .gone)
        queue.resolve(cards[1]); queue.finishExit(cards[1])
        reconcile(&queue, [late, cards[0], cards[2]])
        XCTAssertEqual(queue.page, [cards[0], cards[2], cards[3], late])
        visit.confirm(ReviewResponse(items: queue.page), on: queue.page)
        XCTAssertEqual(queue.page.filter(visit.arrived), [late])
    }

    func testFirstConfirmedListAndReturnHaveNoNewMessageHeading() {
        var second = ticketMessage
        second.cardIdentity = "message:a-conversation:2"
        let waiting = ReviewResponse(items: [ticketMessage, second])
        var visit = ReviewVisit()
        XCTAssertFalse(visit.arrived(second), "A saved list has not caught up yet")
        visit.confirm(waiting, on: [ticketMessage])
        XCTAssertFalse(visit.arrived(second), "The queue can reach the screen before the page updates")

        var third = ticketMessage
        third.cardIdentity = "message:a-conversation:3"
        XCTAssertTrue(visit.arrived(third))
        var back = ReviewVisit()
        back.confirm(ReviewResponse(items: waiting.items + [third]), on: waiting.items + [third])
        XCTAssertFalse(back.arrived(third))
    }

    /// A second form can disappear or reuse another message's draft, even at the same file path.
    @MainActor func testReviewFormsBelongOnlyToTheirWaitingMessage() throws {
        let store = AppStore(baseURL: URL(string: "https://panels.test")!)
        let session = ReviewSession()
        let messages = (1...3).map { sequence in
            var item = ticketMessage
            item.cardIdentity = "message:a-conversation:\(sequence)"
            item.latestOwnerMessageSequence = sequence
            return item
        }
        func update(_ items: [ReviewItem]) {
            session.update(review: ReviewResponse(items: items), store: store, savedWork: ReviewSavedWork(), connected: true)
        }
        update(messages)
        session.startPass(.new)
        func answers(_ item: ReviewItem, _ file: AnswersGo.File = .artifact(.ticket("a"))) -> AnswersScope? {
            AnswersGo(.reviewMessage(itemID: item.id), file: file, session: session, store: store)?.scope
        }
        let scopes = try messages.map { try XCTUnwrap(answers($0)) }
        XCTAssertEqual(Set(scopes).count, 3)
        let second = messages[1]
        XCTAssertNil(answers(second, .artifact(.ticket("other"))))
        func attachment(_ path: String) -> AnswersGo.File {
            .attachment(ConversationFileLink(store.baseURL.appending(path: "api/conversation/conversations/" + path),
                                             baseURL: store.baseURL, label: "Form"))
        }
        XCTAssertNil(answers(second, attachment("other/files/page_2_0")))
        XCTAssertNil(answers(second, attachment("a-conversation/files/page_1_0")))
        XCTAssertEqual(answers(second, attachment("a-conversation/files/page_2_0")), scopes[1])
        update([messages[2], messages[0]])
        XCTAssertNil(answers(second))
        XCTAssertEqual(answers(messages[2]), scopes[2])
        session.showSummary()
        XCTAssertNil(answers(messages[2]))
    }

    func testSwipeBelongsToTheStripOrToOneWebTouch() throws {
        let rect = CGRect(x: 20, y: 80, width: 300, height: 60)
        let inside = CGPoint(x: 30, y: 90)
        let strip = ReviewSwipe(start: inside, regions: [.strip(rect)])
        XCTAssertFalse(strip.movesCard(in: []), "The strip keeps the drag even at its end")
        XCTAssertTrue(ReviewSwipe(start: inside, regions: []).movesCard(in: []), "A table that fits reports no strip")
        XCTAssertTrue(ReviewSwipe(start: .zero, regions: [.strip(rect)]).movesCard(in: [.strip(rect)]))

        let web = ReviewSwipe(start: inside, regions: [.web(rect, answer: nil)])
        guard case .web(let touch) = web else { return XCTFail("Expected a web touch") }
        XCTAssertFalse(web.movesCard(in: [.web(rect, answer: nil)]))
        XCTAssertFalse(web.movesCard(in: [.web(rect, answer: .init(touch: touch, ownsSwipe: true))]))
        let reply: [ReviewSwipe.Region] = [.web(rect, answer: .init(touch: touch, ownsSwipe: false))]
        XCTAssertTrue(web.movesCard(in: reply))
        XCTAssertFalse(ReviewSwipe(start: inside, regions: reply).movesCard(in: reply))
    }

    func testRecapRequestTargetsTheWorkShownOnTheCard() {
        XCTAssertEqual(proposal.recapTarget, Principal(kind: "ticket", id: "a"))
        XCTAssertEqual(ticketMessage.recapTarget, Principal(kind: "ticket", id: "a"))
        XCTAssertEqual(ask.recapTarget, Principal(kind: "manager", id: "m"))
        XCTAssertEqual(chiefMessage.recapTarget, Principal(kind: "chief", id: "chief"))
    }

    private func reconcile(_ queue: inout ReviewQueue, _ live: [ReviewItem], refusals: [ReviewRefusal] = [],
                           moved: [String: MovedReviewer] = [:], window: [ReviewItem]? = nil,
                           unsettled: Bool = false, holding: Bool = false) {
        queue.reconcile(live, refusals: refusals, moved: { moved[$0.id] }, window: window,
                        holding: holding, unsettled: { _ in unsettled })
    }

    /// Risk: after an answer to the first message, the late one is lost, or the answered one shows again
    /// while the old queue still holds it.
    func testAMessageThatWasNotSeenIsTheNextCardWithoutTheFinishedOnes() {
        var queue = ReviewQueue()
        var card = chiefMessage
        card.ownerReadThroughSequence = 60
        card.latestOwnerMessageSequence = 66
        queue.startPass(.new, in: [proposal, card])
        queue.skip(proposal); reconcile(&queue, [card])
        reconcile(&queue, [proposal, card])
        card.latestOwnerMessageSequence = 67
        reconcile(&queue, [proposal, card])
        queue.resolve(card, coverage: .messages(through: 66)); queue.finishExit(card)
        for _ in 0..<2 {
            reconcile(&queue, [proposal, card])
            XCTAssertEqual(queue.shown?.id, card.id, "Before the older proposal")
            XCTAssertEqual(queue.shown?.ownerReadThroughSequence, 66)
        }
        // The server applies the reply. The first unread message is now a later one.
        var applied = ReviewItem(reviewItemType: "message", title: "Chief", waitingSince: 9, conversationId: "chief", ownerKind: "chief", ownerId: "chief",
                                 ownerReadThroughSequence: 66)
        applied.latestOwnerMessageSequence = 67
        reconcile(&queue, [proposal, applied])
        XCTAssertNil(queue.notice, "The card still waits")
        XCTAssertEqual(queue.shown, applied)
        queue.resolve(applied, coverage: .messages(through: 67)); queue.finishExit(applied)
        reconcile(&queue, [proposal, applied])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        let refusal = ReviewRefusal(item: card, note: "Refused", refusalID: "refused")
        reconcile(&queue, [card], refusals: [refusal])
        XCTAssertEqual(queue.cards([card], refusals: [refusal]), [card], "A refusal brings all of them back")
    }

    func testMarkReadReleasesNewMessageWhenQueueCatchesUp() {
        var queue = ReviewQueue()
        var card = chiefMessage
        card.latestOwnerMessageSequence = 66
        queue.startPass(.new, in: [card])
        reconcile(&queue, [card])
        queue.resolve(card, coverage: .messages(through: 66))
        queue.finishExit(card)
        reconcile(&queue, [card])
        XCTAssertTrue(queue.cards([card], refusals: []).isEmpty)
        queue.reconcile([], refusals: [], moved: { _ in nil }, window: [card])
        card.latestOwnerMessageSequence = 67
        card.ownerReadThroughSequence = 65
        reconcile(&queue, [card])
        XCTAssertEqual(queue.cards([card], refusals: []).map(\.ownerReadThroughSequence), [66])
        card.ownerReadThroughSequence = 66
        reconcile(&queue, [card])
        XCTAssertEqual(queue.cards([card], refusals: []), [card])
    }

    /// Risk: a card that ends elsewhere takes the reader away from it.
    func testOnlyTheUserLeavesTheOpenCard() {
        var queue = ReviewQueue()
        let all = [proposal, ticketMessage, chiefMessage, ask]
        reconcile(&queue, all)
        XCTAssertNil(queue.shown, "The app opens on the summary")
        queue.startPass(.new, in: all); reconcile(&queue, all)
        XCTAssertEqual(queue.shown?.id, proposal.id)
        let older = ReviewItem(reviewItemType: "message", title: "Older", waitingSince: 0, conversationId: "older", ownerKind: "chief", ownerId: "chief")
        reconcile(&queue, [older] + all)
        XCTAssertEqual(queue.shown?.id, proposal.id)
        reconcile(&queue, [ticketMessage, chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        XCTAssertEqual(queue.notice, ReviewNotice(item: proposal, ending: .gone))
        reconcile(&queue, [])
        XCTAssertEqual(queue.shown?.id, proposal.id, "Also as the last card")
        reconcile(&queue, all)
        XCTAssertNil(queue.notice, "The card waits again")
        reconcile(&queue, [ticketMessage, chiefMessage, ask])
        queue.skip(proposal); reconcile(&queue, [ticketMessage, chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, ticketMessage.id)
        reconcile(&queue, [chiefMessage, ask])
        XCTAssertEqual(queue.notice?.item.id, ticketMessage.id, "A message read elsewhere stays too")
        reconcile(&queue, [ticketMessage, chiefMessage, ask])
        queue.resolve(ticketMessage)
        reconcile(&queue, [chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, ticketMessage.id)
        queue.finishExit(ticketMessage); reconcile(&queue, [chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        // A card handled here must stay hidden while nothing else hides it, so it never comes
        // back before then.
        queue.resolve(chiefMessage); queue.finishExit(chiefMessage); reconcile(&queue, [chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, ask.id)
        queue.resolve(ask); queue.finishExit(ask); reconcile(&queue, [chiefMessage, ask])
        XCTAssertNil(queue.shown, "After the last card, the summary")
        XCTAssertEqual(queue.counts(queue.cards([chiefMessage, ask], refusals: [])), ReviewSummary(newCount: 0, skippedCount: 0))
        reconcile(&queue, [ask])
        XCTAssertEqual(queue.handled, [ask.id: .card])
        XCTAssertEqual(queue.cards([chiefMessage, ask], refusals: []).map(\.id), [chiefMessage.id])
    }

    func testAnExplicitReviewSelectionShowsTheSummary() {
        var queue = ReviewQueue()
        let all = [proposal, chiefMessage]
        queue.startPass(.new, in: all); reconcile(&queue, all)
        reconcile(&queue, [chiefMessage])
        queue.showSummary(); reconcile(&queue, [chiefMessage])
        XCTAssertNil(queue.shown)
        XCTAssertNil(queue.notice)
    }

    func testFinishingNewWorkKeepsAnEarlierSkipInView() {
        var mixed = ReviewQueue()
        var prior = ticketMessage
        prior.serverSkipped = true
        let pages = [prior, proposal, chiefMessage]
        mixed.startPass(.new, in: pages)
        reconcile(&mixed, pages)
        XCTAssertEqual(mixed.page, [prior, proposal])
        XCTAssertEqual(mixed.waitingOnPage(except: proposal.id), prior)
        mixed.resolve(proposal)
        mixed.finishExit(proposal)
        reconcile(&mixed, pages)
        XCTAssertEqual(mixed.page, [prior], "An earlier skip cannot end the open page")
        XCTAssertEqual(mixed.revealAfterRemoval(visible: []), prior.id)
        XCTAssertNil(mixed.revealAfterRemoval(visible: [prior.id]))
        var completed = mixed
        completed.resolve(prior)
        completed.finishExit(prior)
        reconcile(&completed, [prior, chiefMessage])
        XCTAssertEqual(completed.page, [chiefMessage])
        mixed.startPass(.skipped, in: [prior, chiefMessage])
        reconcile(&mixed, [prior, chiefMessage])
        XCTAssertEqual(mixed.page, [prior])
    }

    /// Risk: server-marked skips, unsent skips, summary counts, and the two passes disagree.
    func testSkipSummaryStatesAndPasses() {
        var queue = ReviewQueue()
        let all = [proposal, ticketMessage, chiefMessage]
        queue.startPass(.new, in: all); reconcile(&queue, all)
        func skip(_ item: ReviewItem) {
            queue.pendingSkips = queue.pendingSkips.skipping(item, at: 1, whole: true)
            queue.skip(item); reconcile(&queue, all)
        }
        skip(proposal)
        XCTAssertEqual(queue.shown?.id, ticketMessage.id)
        skip(ticketMessage)
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        skip(chiefMessage)
        XCTAssertNil(queue.shown)

        let skippedOnly = queue.counts(all)
        XCTAssertEqual([skippedOnly.headline, skippedOnly.detail], ["2 skipped.", "Nothing new."])
        XCTAssertEqual(skippedOnly.passes, [.skipped])
        var changed = chiefMessage; changed.latestOwnerMessageSequence = 5
        let afterChange = [proposal, ticketMessage, changed]
        XCTAssertEqual(queue.counts(afterChange).newCount, 1)
        XCTAssertFalse(queue.waiting(afterChange).contains(changed))
        let both = queue.counts(afterChange)
        XCTAssertEqual([both.headline, both.detail], ["2 to review.", "1 new, 1 skipped."])
        XCTAssertEqual(both.passes, [.new, .skipped])
        XCTAssertEqual(both.otherPass(from: .new)?.title, "Review skipped (1)")
        XCTAssertEqual(both.otherPass(from: .skipped)?.title, "Review new")
        let fresh = ReviewQueue().counts([proposal, ask])
        XCTAssertEqual([fresh.headline, fresh.detail], ["2 new.", "Ready to review."])
        XCTAssertEqual(fresh.passes, [.new]); XCTAssertNil(fresh.otherPass(from: .new))
        let clear = ReviewQueue().counts([])
        XCTAssertEqual(clear.headline, "All clear."); XCTAssertEqual(clear.detail, "Nothing to review."); XCTAssertTrue(clear.passes.isEmpty)

        let replaced = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 2, serverSkipped: false)
        let skippedMsg = ReviewItem(reviewItemType: "message", title: "A", waitingSince: 2, conversationId: "a-conversation", ownerKind: "ticket", ownerId: "a", serverSkipped: true)
        let skippedChief = ReviewItem(reviewItemType: "message", title: "Chief", waitingSince: 3, conversationId: "chief", ownerKind: "chief", ownerId: "chief", serverSkipped: true)
        let newer = ReviewItem(reviewItemType: "proposal", ticketId: "b", field: "plan", title: "B", waitingSince: 5, proposalID: 1, serverSkipped: false)
        queue.pendingSkips = ReviewSkipList()
        let window = [replaced, skippedMsg, skippedChief, newer]
        XCTAssertEqual(queue.counts(window), ReviewSummary(newCount: 2, skippedCount: 1))
        queue.startPass(.new, in: window)
        reconcile(&queue, window)
        XCTAssertEqual(queue.shown?.id, replaced.id)
        XCTAssertEqual(queue.waiting(window).map(\.id), [replaced.id, skippedMsg.id, newer.id])
        queue.startPass(.skipped, in: window); reconcile(&queue, window)
        XCTAssertEqual(queue.waiting(window).map(\.id), [skippedChief.id])
        XCTAssertEqual(queue.shown?.id, skippedChief.id)
    }

    /// Risk: a card that comes back takes the screen from the card being read, disappears when
    /// its proposal left the window, or comes forward again and again.
    func testRefusalComesBackAsTheNextCardOnce() {
        var queue = ReviewQueue()
        let gone = ReviewItem(reviewItemType: "proposal", ticketId: "z", field: "plan", title: "Z", waitingSince: 9, proposalID: 3)
        queue.startPass(.new, in: [chiefMessage, ask]); reconcile(&queue, [chiefMessage, ask])
        let refusal = ReviewRefusal(item: gone, note: "Not sent. The reviewer changed.", refusalID: "op-1")
        reconcile(&queue, [chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, chiefMessage.id, "The open card stays")
        queue.skip(chiefMessage); reconcile(&queue, [chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, gone.id, "The refused card is next")
        queue.skip(gone); reconcile(&queue, [chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, ask.id, "Each refusal is next once")
        queue.resolve(ask)
        let late = ReviewRefusal(item: gone, note: "Not sent. Changed.", refusalID: "op-3")
        reconcile(&queue, [chiefMessage], refusals: [late])
        XCTAssertEqual(queue.shown?.id, ask.id)
        queue.finishExit(ask); reconcile(&queue, [chiefMessage], refusals: [late])
        XCTAssertEqual(queue.shown?.id, gone.id)
        reconcile(&queue, [chiefMessage], refusals: [late])
        XCTAssertEqual(queue.shown?.id, gone.id, "It stays until the owner acts")
        var skippedPass = ReviewQueue()
        var skippedAsk = ask; skippedAsk.serverSkipped = true
        skippedPass.startPass(.skipped, in: [chiefMessage, skippedAsk]); reconcile(&skippedPass, [chiefMessage, skippedAsk])
        XCTAssertEqual(skippedPass.shown?.id, ask.id)
        reconcile(&skippedPass, [chiefMessage, skippedAsk], refusals: [refusal])
        skippedPass.skip(skippedAsk); reconcile(&skippedPass, [chiefMessage, skippedAsk], refusals: [refusal])
        XCTAssertEqual(skippedPass.shown?.id, gone.id)
        var away = ReviewQueue()
        reconcile(&away, [chiefMessage], refusals: [refusal])
        XCTAssertNil(away.shown)
        XCTAssertEqual(away.counts(away.cards([chiefMessage], refusals: [refusal])).newCount, 2)
    }

    /// Risk: a decision comes back while the open card ends, and the User never meets the refusal.
    func testRefusalOnTheReturnIsNextWhenTheOpenCardIsGone() {
        var queue = ReviewQueue()
        queue.startPass(.new, in: [proposal, chiefMessage]); reconcile(&queue, [proposal, chiefMessage])
        let refusal = ReviewRefusal(item: ask, note: "Not sent", refusalID: "op-1")
        reconcile(&queue, [proposal, chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        reconcile(&queue, [chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        queue.skip(proposal); reconcile(&queue, [chiefMessage, ask], refusals: [refusal])
        XCTAssertEqual(queue.shown?.id, ask.id, "The refusal follows the card left open")
    }

    /// Risk: a handled card comes back before saved work or the window hides it, such as an
    /// answered ask flashing back.
    func testHandledCardsStayHiddenUntilSavedWorkOrTheWindowCatchesUp() {
        var queue = ReviewQueue()
        queue.startPass(.new, in: [ask, chiefMessage])
        let refusal = ReviewRefusal(item: chiefMessage, note: "Refused", refusalID: "read@1")
        queue.reconcile([ask, chiefMessage], refusals: [refusal], moved: { _ in nil })
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        queue.resolve(chiefMessage); queue.finishExit(chiefMessage)
        queue.reconcile([ask, chiefMessage], refusals: [refusal], moved: { _ in nil })
        XCTAssertEqual(queue.shown?.id, ask.id, "A refusal already seen cannot bring back a card handled since")
        XCTAssertFalse(queue.cards([ask, chiefMessage], refusals: [refusal]).contains { $0.id == chiefMessage.id })
        let again = ReviewRefusal(item: chiefMessage, note: "Refused again", refusalID: "read@2")
        queue.reconcile([ask, chiefMessage], refusals: [again], moved: { _ in nil })
        XCTAssertEqual(queue.cards([ask, chiefMessage], refusals: [again]).map(\.id), [chiefMessage.id, ask.id])
        XCTAssertEqual(queue.shown?.id, ask.id)
        queue.resolve(ask); queue.finishExit(ask)
        queue.reconcile([chiefMessage], refusals: [again], moved: { _ in nil }, window: [ask, chiefMessage])
        queue.reconcile([ask, chiefMessage], refusals: [again], moved: { _ in nil })
        XCTAssertFalse(queue.cards([ask, chiefMessage], refusals: [again]).contains { $0.id == ask.id }, "Hidden until the window drops it")
        queue.reconcile([chiefMessage], refusals: [again], moved: { _ in nil })
        XCTAssertTrue(queue.handled.isEmpty)
    }

    /// Risk: the Worker files again, the new card slides in under the finger, and the next tap
    /// approves a proposal that the User did not read.
    func testANewVersionWaitsForThePress() {
        var queue = ReviewQueue()
        queue.startPass(.new, in: [proposal]); reconcile(&queue, [proposal])
        let handedBack = ReviewItem(reviewItemType: "proposal", ticketId: proposal.ticketId, field: proposal.field, title: proposal.title,
                                    waitingSince: proposal.waitingSince, proposalID: 2)
        let next = ReviewItem(reviewItemType: "proposal", ticketId: proposal.ticketId, field: proposal.field, title: proposal.title,
                              waitingSince: proposal.waitingSince + 60, proposalID: 99)
        reconcile(&queue, [next], holding: true)
        XCTAssertEqual(queue.shown?.id, proposal.id)
        XCTAssertNil(queue.notice, "An open sheet holds its card")
        reconcile(&queue, [chiefMessage, handedBack])
        XCTAssertEqual(queue.notice, ReviewNotice(item: proposal, ending: .newVersion(handedBack)))
        XCTAssertEqual(queue.notice?.isNewFiling, false, "The Worker filed nothing")
        reconcile(&queue, [chiefMessage, next])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        XCTAssertEqual(queue.notice?.newVersion, next, "The newest one")
        XCTAssertEqual(queue.notice?.isNewFiling, true)
        queue.openNewVersion(proposal); reconcile(&queue, [chiefMessage, next])
        XCTAssertEqual(queue.shown?.id, next.id)
        XCTAssertNil(queue.notice)
    }

    /// Risk: a proposal that moved to another reviewer vanishes with no word, or its notice
    /// lingers after it was decided.
    func testReviewerMoveKeepsTheProposalAsANotice() {
        var queue = ReviewQueue()
        let chief = Principal(kind: "chief", id: "chief")
        let wren = Principal(kind: "manager", id: "m_wren")
        queue.startPass(.new, in: [proposal, chiefMessage]); reconcile(&queue, [proposal, chiefMessage])
        reconcile(&queue, [chiefMessage], moved: [proposal.id: MovedReviewer(name: "Chief of Staff", principal: chief)])
        XCTAssertEqual(queue.shown?.id, proposal.id)
        XCTAssertEqual(queue.notice, ReviewNotice(item: proposal, ending: .moved(MovedReviewer(name: "Chief of Staff", principal: chief))))
        XCTAssertEqual(queue.counts(queue.cards([chiefMessage], refusals: [])).newCount, 1, "The notice is not counted")
        reconcile(&queue, [chiefMessage], moved: [proposal.id: MovedReviewer(name: "Wren", principal: wren)])
        XCTAssertEqual(queue.notice?.movedTo?.name, "Wren")
        XCTAssertEqual(queue.notice?.principal, wren)
        queue.skip(proposal); reconcile(&queue, [chiefMessage], moved: [proposal.id: MovedReviewer(name: "Wren", principal: wren)])
        XCTAssertNil(queue.notice)
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        // The queue can drop the card before the live view says why. The card stays for that
        // answer.
        for moved in [[proposal.id: MovedReviewer(name: "Wren", principal: wren)], [:]] {
            var early = ReviewQueue()
            early.startPass(.new, in: [proposal, chiefMessage]); reconcile(&early, [proposal, chiefMessage])
            reconcile(&early, [chiefMessage], unsettled: true)
            XCTAssertEqual(early.shown?.id, proposal.id)
            XCTAssertNil(early.notice)
            reconcile(&early, [chiefMessage], moved: moved)
            XCTAssertEqual(early.notice?.item.id, proposal.id)
            XCTAssertEqual(early.notice?.movedTo?.name, moved[proposal.id]?.name)
        }
        var saved = ReviewQueue()
        saved.startPass(.new, in: [proposal, chiefMessage]); reconcile(&saved, [proposal, chiefMessage])
        reconcile(&saved, [chiefMessage], window: [proposal, chiefMessage], unsettled: true)
        XCTAssertEqual(saved.shown?.id, chiefMessage.id, "A decision saved on this phone leaves at once")
        var late = ReviewQueue()
        late.startPass(.new, in: [proposal, chiefMessage]); reconcile(&late, [proposal, chiefMessage])
        late.reconcile([chiefMessage], refusals: [], moved: { _ in nil }, actedHere: { _ in true })
        XCTAssertEqual(late.shown?.id, chiefMessage.id, "Also when the queue drops it first")
    }

    /// Risk: a refusal card built from the wrong saved attempt, such as an older refused row
    /// forcing a handled card back.
    @MainActor func testRefusalsComeFromEachCardsLatestAttempt() throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = LocalStore(url: directory.appendingPathComponent("review.store"))
        let outbox = Outbox(store: store)
        let gone = TicketProposal(field: "plan", body: "Gone", proposedBy: "worker", createdAt: 9, proposalID: 3)
        let retried = TicketProposal(field: "plan", body: "Again", proposedBy: "worker", createdAt: 1, proposalID: 1)
        try outbox.save(PendingWork(id: "refused", created: .now, kind: .approval, state: .failed, note: "Not sent · moved", ticketID: "z", proposal: gone), server: "a")
        try outbox.save(PendingWork(id: "first", created: .now, kind: .approval, state: .failed, note: "Not sent", ticketID: "a", proposal: retried), server: "a")
        try outbox.save(PendingWork(id: "second", created: .now, kind: .approval, ticketID: "a", proposal: retried), server: "a")
        let refusals = ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [proposal], title: { $0.ticketID == "z" ? "Moved Ticket" : nil }, waits: { _ in true })
        XCTAssertEqual(refusals.map(\.item.id), ["z:plan:9.0:proposal:3"])
        XCTAssertEqual(refusals.first?.item.title, "Moved Ticket")
        XCTAssertEqual(refusals.first?.note, "Not sent. Moved")
        XCTAssertTrue(ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [], title: { _ in nil }, waits: { _ in false }).isEmpty)
        XCTAssertTrue(ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [], title: { _ in nil }).isEmpty)

        let reply = ConversationSend(conversationId: "chief", content: [.init(text: "Refused reply")], senderMessageId: "reply", sentAtUnixMilliseconds: 1, ownerReadThroughSequence: 3)
        var refusedReply = PendingWork(id: "reply", created: .now, kind: .message, state: .failed, note: "Not sent. Refused", owner: .chief, message: reply)
        refusedReply.completed = Date(timeIntervalSince1970: 100)
        try outbox.save(refusedReply, server: "a")
        let withReply = ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [chiefMessage, proposal], title: { _ in nil })
        XCTAssertEqual(withReply.first?.item.id, chiefMessage.id)
        XCTAssertEqual(withReply.first?.note, "Not sent. Refused")
        var later = chiefMessage; later.ownerReadThroughSequence = 3
        XCTAssertFalse(ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [later], title: { _ in nil }).contains { $0.item.isMessage })
        refusedReply.completed = Date(timeIntervalSince1970: 200)
        try outbox.save(refusedReply, server: "a")
        let again = ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [chiefMessage], title: { _ in nil })
        XCTAssertNotEqual(again.first?.refusalID, withReply.first?.refusalID)
        try store.outgoing.enqueueMarkRead(server: "a", owner: .chief, conversationID: "chief", through: 4)
        XCTAssertFalse(ReviewSavedWork.refusals(outbox.reviewSummaries("a"), live: [chiefMessage], title: { _ in nil }).contains { $0.item.isMessage })
    }

    /// The save must not wait for the Reviewer sheet to close, or the queue freezes; either order
    /// must leave the card exactly once.
    func testSavedDecisionLeavesWhetherTheSheetClosesBeforeOrAfterTheSave() {
        var exit = ReviewCardExit()
        XCTAssertFalse(exit.saved(sheetOpen: true), "An open sheet holds the card until it closes")
        XCTAssertTrue(exit.dismissed())
        XCTAssertFalse(exit.dismissed(), "One close leaves once")
        var raced = ReviewCardExit()
        XCTAssertFalse(raced.dismissed())
        XCTAssertTrue(raced.saved(sheetOpen: false))
        XCTAssertFalse(raced.dismissed())
    }

    /// Risk: a Review selection during an exit leaves a held card or a late callback changes the
    /// summary.
    func testSummarySelectionAbandonsTheExitAndIgnoresLateCallbacks() {
        var queue = ReviewQueue()
        let all = [proposal, ticketMessage, chiefMessage]
        queue.startPass(.new, in: all); reconcile(&queue, all)
        queue.skip(proposal); reconcile(&queue, all)
        queue.resolve(ticketMessage); reconcile(&queue, all)
        let skipped = queue.skipped
        queue.showSummary()
        queue.finishExit(ticketMessage)
        queue.resolve(ticketMessage)
        queue.skip(ticketMessage)
        reconcile(&queue, all)
        XCTAssertNil(queue.shown)
        XCTAssertNil(queue.leaving)
        XCTAssertNil(queue.pinned)
        XCTAssertEqual(queue.handled, [ticketMessage.id: .card])
        XCTAssertEqual(queue.skipped, skipped)
        queue.showSummary(); reconcile(&queue, all)
        XCTAssertNil(queue.shown, "A repeated selection stays on the summary")
    }

    /// Risk: a queue that did not arrive counts as an empty one, and the open card says that it ended.
    @MainActor func testAMissingQueueSaysNothingAboutTheOpenCard() {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let session = ReviewSession()
        func update(_ review: ReviewResponse?, unavailable: Bool = false) {
            session.update(review: review, unavailable: unavailable, store: store, savedWork: ReviewSavedWork(), connected: true)
        }
        update(ReviewResponse(items: [proposal, ticketMessage, chiefMessage, ask]))
        session.startPass(.new)
        XCTAssertEqual(session.upcoming(3).map(\.id), [proposal.id, ticketMessage.id, chiefMessage.id, ask.id],
                       "A second card on the open page must not displace either offline read")
        update(nil)
        update(ReviewResponse(items: []), unavailable: true)
        XCTAssertEqual(session.shown?.id, proposal.id)
        XCTAssertNil(session.notice)
        update(ReviewResponse(items: [chiefMessage]))
        XCTAssertEqual(session.notice?.item.id, proposal.id)
        XCTAssertNil(session.noticeLine, "Nothing false while the home is asked")
        XCTAssertEqual(session.upcoming(3).map(\.id), [proposal.id, ticketMessage.id, chiefMessage.id])
    }

    /// Risk: a half-typed reply goes away with a message that was read on another device.
    @MainActor func testAnEndedCardLeavesItsHalfReplyInTheMessageBox() {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!), server = LocalStore.server(store.baseURL)
        let manager = "words-\(UUID().uuidString)", owner = ConversationOwner.manager(manager), id = "words-\(UUID().uuidString)"
        let message = ReviewItem(reviewItemType: "message", title: "Manager", waitingSince: 1, conversationId: id, ownerKind: "manager",
                                 ownerId: manager)
        let session = ReviewSession(), savedWork = ReviewSavedWork()
        func update(_ items: [ReviewItem]) {
            session.update(review: ReviewResponse(items: items), store: store, savedWork: savedWork, connected: true)
        }
        update([message, chiefMessage]); session.startPass(.new)
        let composer = session.messageDecisions.decision(for: ReviewBox(items: [message], arrived: true), savedWork: savedWork).composer
        composer.restore(owner: owner, api: store.client, draftID: "review-message:" + id)
        composer.draft = "Half a reply"
        update([chiefMessage])
        XCTAssertEqual(composer.draft, "Half a reply", "The ended card still shows it")
        session.skip(message, store: store)
        XCTAssertEqual(session.shown?.id, chiefMessage.id)
        XCTAssertEqual(LocalStore.shared.draft(server: server, id: "conversation:" + owner.savedName), "Half a reply")
        XCTAssertEqual(LocalStore.shared.draft(server: server, id: "review-message:" + id) ?? "", "")
    }

    /// Risk: one photo that moved to the message box takes every later photo of the same reply with
    /// it, and the reply goes out without the photo.
    @MainActor func testOnlyThePhotoInPreparationMovesToTheMessageBox() async throws {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!), server = LocalStore.server(store.baseURL)
        let manager = "photo-\(UUID().uuidString)", owner = ConversationOwner.manager(manager), id = "photo-\(UUID().uuidString)"
        let message = ReviewItem(reviewItemType: "message", title: "Manager", waitingSince: 1, conversationId: id, ownerKind: "manager",
                                 ownerId: manager)
        let session = ReviewSession(), savedWork = ReviewSavedWork()
        func update(_ items: [ReviewItem]) {
            session.update(review: ReviewResponse(items: items), store: store, savedWork: savedWork, connected: true)
        }
        func openReply() -> ComposerDraft {
            let composer = session.messageDecisions.decision(for: ReviewBox(items: [message], arrived: true), savedWork: savedWork).composer
            composer.restore(owner: owner, api: store.client, draftID: "review-message:" + id)
            return composer
        }
        let bytes = try ConversationTests.jpegPhoto(size: 16)
        func pick(_ name: String, into composer: ComposerDraft) async -> (photo: Task<Bool, Never>, finish: () -> Void) {
            let (gate, open) = AsyncStream<Void>.makeStream()
            let (started, start) = AsyncStream<Void>.makeStream()
            let photo = Task { await composer.attachPhoto(fileName: name, type: .jpeg) { start.yield(); for await _ in gate { break }; return bytes } }
            for await _ in started { break }
            return (photo, { open.yield() })
        }
        update([message, chiefMessage]); session.startPass(.new)
        let first = await pick("First.jpg", into: openReply())
        update([chiefMessage])
        session.skip(message, store: store)

        update([message, chiefMessage])
        let reply = openReply(), box = ComposerDraft()
        box.restore(owner: owner, api: store.client)
        XCTAssertFalse(reply.preparingPhoto)
        XCTAssertTrue(box.preparingPhoto, "The message box waits for the photo that moved")
        reply.draft = "Words"
        let second = await pick("Second.jpg", into: reply)
        XCTAssertTrue(reply.preparingPhoto, "The reply waits for its photo")
        do { _ = try await reply.preparedContent(); XCTFail("The reply does not leave without its photo") }
        catch { XCTAssertTrue(error is CancellationError) }

        first.finish(); second.finish()
        let firstKept = await first.photo.value, secondKept = await second.photo.value
        XCTAssertTrue(firstKept); XCTAssertTrue(secondKept)
        XCTAssertEqual(reply.attachments.map(\.fileName), ["Second.jpg"])
        XCTAssertEqual(box.attachments.map(\.fileName), ["First.jpg"])
        for (composer, draftID) in [(reply, "review-message:" + id), (box, "conversation:" + owner.savedName)] {
            let saved = try XCTUnwrap(LocalStore.shared.record(server: server, kind: "attachments", id: draftID))
            XCTAssertEqual(try JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload), composer.attachments)
            for file in composer.attachments.compactMap(\.savedFile) { try? FileManager.default.removeItem(at: file.fileURL) }
        }
    }

    /// The same card can open again before its old exit callback runs, and identity alone cannot
    /// distinguish the new presentation from the abandoned one.
    @MainActor func testSummarySelectionInvalidatesTheReopenedCardPresentation() {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let review = ReviewResponse(items: [proposal, chiefMessage])
        let session = ReviewSession()
        session.update(review: review, store: store, savedWork: ReviewSavedWork(), connected: false)
        session.startPass(.new)
        let oldPresentation = session.exits
        XCTAssertTrue(session.presents(proposal, at: oldPresentation))
        session.showSummary()
        session.startPass(.new)
        XCTAssertEqual(session.shown?.id, proposal.id)
        XCTAssertFalse(session.presents(proposal, at: oldPresentation))
        XCTAssertTrue(session.presents(proposal, at: session.exits))
    }

    /// Risk: one saved reply moves the queue on twice, so a late exit call can bring back the
    /// card or end the next one's exit.
    func testASavedReplySeenByTwoSurfacesLeavesOnce() {
        var queue = ReviewQueue()
        queue.startPass(.new, in: [ticketMessage, chiefMessage, ask])
        reconcile(&queue, [ticketMessage, chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, ticketMessage.id)
        queue.resolve(ticketMessage)
        queue.resolve(ticketMessage); queue.finishExit(ticketMessage)
        reconcile(&queue, [chiefMessage, ask])
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        queue.resolve(chiefMessage)
        queue.resolve(ticketMessage); queue.finishExit(ticketMessage)
        reconcile(&queue, [ask])
        XCTAssertEqual(queue.leaving?.id, chiefMessage.id, "A late finish leaves the next card's exit alone")
        XCTAssertEqual(queue.shown?.id, chiefMessage.id)
        queue.finishExit(chiefMessage); reconcile(&queue, [ask])
        XCTAssertEqual(queue.shown?.id, ask.id)
    }

    /// Risk: two asks of one second share a name, so the answer to the first hides the second.
    func testAnAnswerHidesOnlyItsOwnAsk() {
        let asks = ["cc1", "cc2"].map { card in
            var item = ask
            item.skipMark = ReviewSkipWireMarks(asks: [card: item.waitingSince])
            return item
        }
        var queue = ReviewQueue()
        queue.startPass(.new, in: asks)
        reconcile(&queue, [asks[0]])
        queue.resolve(asks[0]); queue.finishExit(asks[0])
        reconcile(&queue, [asks[1]])
        XCTAssertEqual(queue.shown?.skipMark, asks[1].skipMark)
    }

    /// Risk: an ask with no recorded time shares its identity with the next ask in its
    /// conversation, hiding a follow-up behind an answered one.
    func testAnAskWithNoTimeIsNotHeldPastItsAnswer() {
        let timeless = ReviewItem(reviewItemType: "ask", title: "Manager", waitingSince: ReviewItem.unknownAskTime,
                                  conversationId: "manager", ownerKind: "manager", ownerId: "m")
        var queue = ReviewQueue()
        queue.startPass(.new, in: [timeless])
        queue.reconcile([timeless], refusals: [], moved: { _ in nil })
        queue.resolve(timeless); queue.finishExit(timeless)
        queue.reconcile([], refusals: [], moved: { _ in nil }, window: [timeless])
        queue.reconcile([timeless], refusals: [], moved: { _ in nil })
        XCTAssertTrue(queue.cards([timeless], refusals: []).contains { $0.id == timeless.id }, "The follow-up ask shows")
    }
}
