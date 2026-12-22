import Foundation
import XCTest
@testable import Panels

@MainActor final class ReviewSavedWorkTests: XCTestCase {
    private func temporaryStore() throws -> (LocalStore, URL) {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        return (LocalStore(url: directory.appendingPathComponent("review.store")), directory)
    }
    private func cards(_ count: Int) -> [ReviewItem] {
        (0..<count).map { index in
            ReviewItem(reviewItemType: "proposal", ticketId: "ticket-\(index)", field: "brief", title: "Ticket", waitingSince: 1, proposalID: 2)
        }
    }
    /// The queue reads saved work once per refresh, not once per card, and an unchanged
    /// outbox is not read again.
    func testQueueReadsSavedWorkOnceAndNotAgainWhileUnchanged() throws {
        let (store, directory) = try temporaryStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: store)
        for index in 0..<100 {
            let message = ConversationSend(conversationId: "history", content: [.init(text: "Retained outgoing message \(index)")], senderMessageId: "receipt-\(index)", sentAtUnixMilliseconds: Int64(index))
            try outbox.save(PendingWork(id: "receipt-\(index)", created: Date(timeIntervalSince1970: Double(index)), kind: .message, state: .sent, message: message), server: "a")
        }
        var reads = 0
        let read: (String) -> [OutgoingStore.Summary] = { server in reads += 1; return outbox.reviewSummaries(server) }
        let snapshot = ReviewSavedWork(outbox: outbox, read: read)
        snapshot.refresh("a")
        XCTAssertEqual(reads, 1)
        let queue = cards(30)
        reads = 0
        XCTAssertEqual(ReviewSavedWork.cards(queue, decisions: snapshot.decisions("a")).count, queue.count)
        for _ in 0..<20 {
            snapshot.refresh("a")
            _ = ReviewSavedWork.cards(queue, decisions: snapshot.decisions("a"))
        }
        XCTAssertEqual(reads, 0)
    }
    func testSnapshotInvalidatesOnlyForChangedOutgoingWorkAndKeepsServersSeparate() async throws {
        let (store, directory) = try temporaryStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: store)
        var reads = 0
        let snapshot = ReviewSavedWork(outbox: outbox) { server in reads += 1; return outbox.reviewSummaries(server) }
        let proposal = TicketProposal(field: "brief", body: "Read this", proposedBy: "worker", createdAt: 1, proposalID: 2)
        var work = PendingWork(id: "decision", created: .now, kind: .approval, ticketID: "ticket-0", proposal: proposal)
        try outbox.save(work, server: "a")
        snapshot.refresh("a")
        XCTAssertEqual(reads, 1)
        XCTAssertTrue(ReviewSavedWork.cards(cards(1), decisions: snapshot.decisions("a")).isEmpty)
        let original = cards(1)[0]
        let replacement = ReviewItem(reviewItemType: "proposal", ticketId: original.ticketId, field: original.field,
            title: original.title, waitingSince: original.waitingSince, proposalID: 3)
        let unknown = ReviewItem(reviewItemType: "proposal", ticketId: original.ticketId, field: original.field,
            title: original.title, waitingSince: original.waitingSince)
        XCTAssertNotEqual(original.id, replacement.id, "Same-second replacement has its own identity")
        XCTAssertEqual(ReviewSavedWork.cards([replacement], decisions: snapshot.decisions("a")).first?.id, replacement.id)
        XCTAssertEqual(ReviewSavedWork.cards([unknown], decisions: snapshot.decisions("a")).count, 1)
        XCTAssertEqual(ReviewSavedWork.pendingDecisionTickets(in: cards(1), decisions: snapshot.decisions("a")), [original.ticketId])
        XCTAssertTrue(ReviewSavedWork.pendingDecisionTickets(in: [replacement], decisions: snapshot.decisions("a")).isEmpty)
        XCTAssertTrue(ReviewSavedWork.pendingDecisionTickets(in: [unknown], decisions: snapshot.decisions("a")).isEmpty)
        XCTAssertTrue(ReviewSavedWork.pendingDecisionTickets(in: [], decisions: snapshot.decisions("a")).isEmpty)
        XCTAssertTrue(snapshot.decisions("b").isEmpty)
        let revision = store.outgoingRevision("a")
        try outbox.save(work, server: "a")
        store.saveDraft("Typed", server: "a", id: "draft")
        try store.remove(server: "a", kind: "draft", id: "draft")
        try await store.cacheResponse(server: "a", id: "cache", data: Data([1]))
        try store.remove(server: "a", kind: "outbox", id: "absent")
        try outbox.save(work, server: "b")
        XCTAssertEqual(store.outgoingRevision("a"), revision)
        snapshot.refresh("a")
        XCTAssertEqual(reads, 1)
        work.state = .failed
        try outbox.save(work, server: "a")
        snapshot.refresh("a")
        XCTAssertEqual(reads, 2)
        XCTAssertEqual(ReviewSavedWork.cards(cards(1), decisions: snapshot.decisions("a")).count, 1)
        snapshot.refresh("b")
        XCTAssertEqual(reads, 3)
        XCTAssertEqual(snapshot.decisions("b").first?.state, "waiting")
        XCTAssertTrue(snapshot.decisions("a").isEmpty)
        snapshot.refresh("a")
        XCTAssertEqual(reads, 4)
        XCTAssertEqual(snapshot.decisions("a").first?.state, "failed")
        try store.remove(server: "a", kind: "outbox", id: work.id)
        snapshot.refresh("a")
        XCTAssertEqual(reads, 5)
        XCTAssertTrue(snapshot.decisions("a").isEmpty)
    }
    /// A saved mark read or reply hides its messages only while its read bound covers the
    /// server's newest owner message sequence. A newer message arriving before the outbox drains
    /// (or an unknown latest sequence) keeps the card visible, and a refusal brings it back.
    func testHandledMessagesLeaveReviewAtOnceUntilTheServerCatchesUp() throws {
        let (store, directory) = try temporaryStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: store)
        let snapshot = ReviewSavedWork(outbox: outbox)
        func card(readThrough: Int, latest: Int? = 9) -> [ReviewItem] {
            var item = ReviewItem(reviewItemType: "message", title: "Chief", waitingSince: 1, conversationId: "c", ownerKind: "chief", ownerId: "chief", ownerReadThroughSequence: readThrough)
            item.latestOwnerMessageSequence = latest
            return [item]
        }
        try store.outgoing.enqueueMarkRead(server: "a", owner: .chief, conversationID: "c", through: 9)
        snapshot.refresh("a")
        XCTAssertTrue(ReviewSavedWork.cards(card(readThrough: 4, latest: 9), decisions: snapshot.decisions("a")).isEmpty, "Hidden while the read waits and covers latest")
        XCTAssertEqual(ReviewSavedWork.cards(card(readThrough: 4, latest: 12), decisions: snapshot.decisions("a")).count, 1, "A newer unread message arriving before drain must stay visible")
        XCTAssertEqual(ReviewSavedWork.cards(card(readThrough: 4, latest: nil), decisions: snapshot.decisions("a")).count, 1, "An unknown latest sequence never hides behind a local read")
        XCTAssertEqual(ReviewSavedWork.cards(card(readThrough: 9, latest: 12), decisions: snapshot.decisions("a")).count, 1, "A newer message after the read shows again")
        let id = try XCTUnwrap(snapshot.decisions("a").first?.id)
        try store.outgoing.settle(server: "a", id: id, state: .failed, note: "Refused")
        snapshot.refresh("a")
        XCTAssertEqual(ReviewSavedWork.cards(card(readThrough: 4, latest: 9), decisions: snapshot.decisions("a")).count, 1, "A refusal brings it back")
        // A stale window can survive both delivery and a relaunch.
        let ask = [ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")]
        let answer = AskAnswer(conversationID: "c", request: .userInput(requestID: "r"), questions: [.init(id: "q", prompt: "Which?", answers: ["A"], labels: ["A"])])
        try outbox.save(PendingWork(id: "answer", created: .now, kind: .askAnswer, owner: .chief, askAnswer: answer), server: "a")
        let relaunched = ReviewSavedWork(outbox: outbox)
        relaunched.refresh("a")
        XCTAssertTrue(ReviewSavedWork.cards(ask, decisions: relaunched.decisions("a")).isEmpty)
        var another = ask
        another[0].pendingAsk = .init(isRunning: true, pendingPermissionAsk: nil, pendingUserInput: .init(requestId: "next", questions: []))
        XCTAssertEqual(ReviewSavedWork.cards(another, decisions: relaunched.decisions("a")).count, 1)
        var same = ask
        same[0].pendingAsk = .init(isRunning: true, pendingPermissionAsk: nil, pendingUserInput: .init(requestId: "r", questions: []))
        try store.outgoing.settle(server: "a", id: "answer", state: .failed, note: "Refused")
        snapshot.refresh("a")
        XCTAssertEqual(ReviewSavedWork.cards(same, decisions: snapshot.decisions("a")).count, 1)
        try store.outgoing.settle(server: "a", id: "answer", state: .sent)
        let restarted = ReviewSavedWork(outbox: Outbox(store: store))
        restarted.refresh("a")
        let sent = restarted.decisions("a")
        XCTAssertTrue(ReviewSavedWork.cards(same, decisions: sent).isEmpty, "The saved list still contains the answered request")
        XCTAssertEqual(ReviewSavedWork.cards(another, decisions: sent).count, 1)
        XCTAssertEqual(ReviewSavedWork.cards(ask, decisions: sent).count, 1, "A sent answer cannot identify an unknown request")
    }

    /// Risk: a waiting decision shows a spinner with no end, or words that no banner explains.
    /// The words come from the banner on screen, and a message that waits keeps the banner's own.
    func testWaitingDecisionWordsFollowTheBanner() throws {
        let (store, directory) = try temporaryStore()
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: store)
        let saved = Date(timeIntervalSince1970: 1_000)
        func save(_ id: String, _ kind: PendingWork.Kind) throws {
            let proposal = TicketProposal(field: "plan", body: "Plan", proposedBy: "worker", createdAt: 1, proposalID: 1)
            try outbox.save(PendingWork(id: id, created: saved, kind: kind, ticketID: id, proposal: proposal), server: "a")
        }
        func status(_ banner: ConnectionBannerState?, after seconds: Double, ends: Bool = false) throws -> SavedDecisionStatus? {
            try XCTUnwrap(store.outgoing.summary(server: "a", id: "approval")).decisionStatus(banner: banner, now: saved + seconds, ends: ends)
        }
        XCTAssertNil(outbox.waitingDecisions("a").goes(.network))
        try save("approval", .approval)
        try store.outgoing.enqueueMarkRead(server: "a", owner: .chief, conversationID: "chief", through: 1)
        let one = outbox.waitingDecisions("a")
        XCTAssertEqual(ConnectionWait(.offline).flatMap(one.goes), "Your approval goes when you’re back.")
        XCTAssertEqual(ConnectionWait(.homeUnreachable).flatMap(one.goes), "Your approval goes when it’s back.")
        XCTAssertEqual(ConnectionWait(.tailscaleOff).flatMap(one.goes), "Your approval goes when it’s back on.")
        XCTAssertEqual(one.saved(.tailscale), "Your approval is saved. It goes when it’s back on.")
        XCTAssertFalse(one.messagesWait, "A read mark is not a message")
        XCTAssertNil(ConnectionWait(.backOnline), "Nothing about decisions shows on return")

        // The Ticket page: quiet, then without a spinner, then with the banner's reason.
        XCTAssertNil(try status(nil, after: 1))
        XCTAssertEqual(try status(nil, after: 2), SavedDecisionStatus(title: "Approved", detail: "Sending…"))
        XCTAssertEqual(try status(.offline, after: 0), SavedDecisionStatus(title: "Approved", detail: "Goes when you’re back online"))
        XCTAssertEqual(try status(.homeUnreachable, after: 9)?.detail, "Goes when it’s back")
        XCTAssertEqual(try status(.tailscaleOff, after: 9)?.detail, "Goes when it’s back on")
        XCTAssertEqual(try status(.offline, after: 0, ends: true), SavedDecisionStatus(title: "Finished", detail: "Goes when you’re back online"))

        try save("note", .sendBack); try save("other", .approval)
        XCTAssertEqual(outbox.waitingDecisions("a").goes(.network), "3 decisions go when you’re back.")
        XCTAssertEqual(outbox.waitingDecisions("a").saved(.tailscale), "3 decisions are saved. They go when it’s back on.")
        let message = ConversationSend(conversationId: "chief", content: [.init(text: "Hello")], senderMessageId: "message", sentAtUnixMilliseconds: 1)
        try outbox.save(PendingWork(id: "message", created: saved, kind: .message, owner: .chief, message: message), server: "a")
        XCTAssertTrue(outbox.waitingDecisions("a").messagesWait)

        // Each state ends: sent has no line, and a refusal gives the note and buttons back.
        try store.outgoing.settle(server: "a", id: "approval", state: .sent)
        XCTAssertEqual(try status(nil, after: 60), SavedDecisionStatus(title: "Approved"))
        try store.outgoing.settle(server: "a", id: "note", state: .failed, note: "Not sent · sign in")
        XCTAssertNil(try XCTUnwrap(store.outgoing.summary(server: "a", id: "note")).decisionStatus(banner: nil, now: saved + 60, ends: false))
        XCTAssertEqual(outbox.waitingDecisions("a").goes(.network), "Your approval goes when you’re back.")
    }
}
