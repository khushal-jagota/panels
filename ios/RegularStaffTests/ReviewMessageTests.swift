import Foundation
import XCTest
@testable import RegularStaff

@MainActor final class ReviewMessageTests: XCTestCase {
    /// A warm card must save before its refresh returns, and the newer run must
    /// survive its exit even before the outbox gets a delivery result.
    func testFirstTapSavesDisplayedReplyWhileRefreshAndDeliveryWait() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let server = LocalStore.server(api.baseURL)
        let store = AppStore(baseURL: api.baseURL)
        let savedWork = ReviewSavedWork()
        let session = ReviewSession()
        var shown = item()
        shown.latestOwnerMessageSequence = 66
        session.update(review: .init(items: [shown]), store: store, savedWork: savedWork, connected: false)
        session.startPass(.new)
        let decision = session.messageDecisions.decision(for: ReviewBox(items: [shown], arrived: true), savedWork: savedWork)
        await decision.load(item: shown, api: api)
        XCTAssertEqual(decision.through, 66)
        decision.present(through: decision.through)
        decision.composer.draft = "First tap"

        let heldRead = ReviewRequestGate("refresh")
        let heldSend = ReviewRequestGate("delivery")
        stub.hold(read: heldRead, send: heldSend)
        defer { heldRead.release.signal(); heldSend.release.signal() }
        let refresh = Task { await decision.load(item: shown, api: api, shownAt: .now) }
        await fulfillment(of: [heldRead.started], timeout: 3)
        let firstTapSaved = expectation(description: "the first tap saves before the fetch returns")
        let firstTap = Task {
            let saved = await decision.send()?.value ?? false
            firstTapSaved.fulfill()
            return saved
        }
        await fulfillment(of: [firstTapSaved], timeout: 3)
        let saved = await firstTap.value
        XCTAssertTrue(saved)
        let repeated = await decision.send()?.value ?? false
        XCTAssertFalse(repeated)
        let work = Outbox.shared.entries(server, conversationID: "c")
        XCTAssertEqual(work.count, 1)
        XCTAssertEqual(work.first?.message?.ownerReadThroughSequence, 66)
        XCTAssertEqual(decision.through, 66)
        await fulfillment(of: [heldSend.started], timeout: 3)

        let bound = try XCTUnwrap(decision.acceptedReplyThrough)
        session.resolve(shown, coverage: .messages(through: bound))
        var newer = shown
        newer.latestOwnerMessageSequence = 67
        XCTAssertEqual(newer.id, shown.id)
        stub.newMessage = true
        session.update(review: .init(items: [newer]), store: store, savedWork: savedWork, connected: false)
        var unseen = newer; unseen.ownerReadThroughSequence = 66
        XCTAssertEqual(session.cards, [unseen])
        heldRead.release.signal()
        await refresh.value
        XCTAssertEqual(decision.through, 67)
        XCTAssertEqual(decision.acceptedReplyThrough, 66)
        decision.clearAcceptedDraft()
        session.finishExit(shown)
        XCTAssertEqual(session.shown, unseen)
        let reopened = session.messageDecisions.decision(for: ReviewBox(items: [newer], arrived: true), savedWork: savedWork)
        await reopened.load(item: unseen, api: api, shownAt: .now)
        XCTAssertEqual(reopened.messages.map(\.sequence), [67], "Only the message that the reply did not cover")
        XCTAssertFalse(reopened.accepted)
        XCTAssertEqual(reopened.composer.draft, "")
        heldSend.release.signal()
        try await waitForReply(decision, state: .sent, api: api)
        XCTAssertEqual(stub.bodies.filter { $0["sender_message_id"] != nil }.count, 1)
    }

    /// An artifact can reply to a run the card never showed; zero must survive into the request
    /// and keep its refusal eligible for Review.
    func testArtifactReplyUsesLastPresentationOrZeroAndKeepsRefusal() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let server = LocalStore.server(api.baseURL)
        let shown = ReviewMessageDecision()
        var card = item()
        card.latestOwnerMessageSequence = 66
        await shown.load(item: card, api: api)
        shown.present(through: 66)
        stub.newMessage = true
        card.latestOwnerMessageSequence = 67
        await shown.load(item: card, api: api, shownAt: .now)
        XCTAssertEqual(shown.through, 67)
        shown.composer.draft = "Reply from the artifact of a shown card"
        let shownSaved = await shown.send()?.value ?? false
        XCTAssertTrue(shownSaved)
        XCTAssertEqual(shown.acceptedReplyThrough, 66)
        try await waitForReply(shown, state: .sent, api: api)
        shown.composer.draft = "Next reply"
        shown.clearAcceptedDraft()
        XCTAssertEqual(shown.composer.draft, "Next reply", "A late card exit must preserve the next draft")

        let unseen = ReviewMessageDecision()
        await unseen.load(item: card, api: api)
        XCTAssertFalse(unseen.accepted, "A reply through 66 cannot close a card through 67")
        XCTAssertNil(unseen.presentedThrough)
        XCTAssertEqual(unseen.composer.draft, "Next reply")
        stub.refuse = true
        unseen.composer.draft = "Reply from an artifact"
        let saved = await unseen.send()?.value ?? false
        XCTAssertTrue(saved)
        XCTAssertEqual(unseen.acceptedReplyThrough, 0)
        try await waitForReply(unseen, state: .failed, api: api)
        let decisions = Outbox.shared.reviewSummaries(server)
        XCTAssertEqual(stub.bodies.compactMap { $0["owner_read_through_sequence"] as? Int }, [66, 0])
        XCTAssertEqual(ReviewSavedWork.cards([card], decisions: decisions), [card])
        XCTAssertEqual(ReviewSavedWork.refusals(decisions, live: [card], title: { _ in nil }).map(\.item), [card])
        unseen.clearAcceptedDraft()
        let restored = ReviewMessageDecision()
        await restored.load(item: card, api: api)
        XCTAssertEqual(restored.attempt?.state, .failed)
        XCTAssertEqual(restored.composer.draft, "Reply from an artifact")
        restored.composer.draft = ""
        let reopened = ReviewMessageDecision()
        await reopened.load(item: card, api: api)
        XCTAssertTrue(reopened.composer.draft.isEmpty, "A removed draft does not come back on reopen")
        reopened.composer.draft = "Corrected reply"
        reopened.present(through: 67)
        stub.refuse = false
        let retried = await reopened.send()?.value ?? false
        XCTAssertTrue(retried)
        try await waitForReply(reopened, state: .sent, api: api)
        XCTAssertEqual(stub.bodies.compactMap { $0["owner_read_through_sequence"] as? Int }, [66, 0, 0])
    }

    func testRetainedMessagePresentationReadsOnlyTheSelectedSnapshot() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let outbox = Outbox(store: LocalStore(url: directory.appendingPathComponent("review.store")))
        let server = LocalStore.server(api.baseURL)
        let message = ConversationSend(conversationId: "c", content: [.init(text: "Saved reply")], senderMessageId: "saved-reply", sentAtUnixMilliseconds: 1, ownerReadThroughSequence: 66)
        var work = PendingWork(id: "saved-reply", created: .now, kind: .message, state: .failed, owner: .chief, message: message)
        try outbox.save(work, server: server)
        var reads = 0
        var selected: [PendingWork] = []
        var revision: Int?
        let refresh: (String) -> Void = { server in
            let current = outbox.store.outgoingRevision(server)
            guard revision != current else { return }
            reads += 1; selected = outbox.entries(server, conversationID: "c"); revision = current
        }
        refresh(server)
        let decision = ReviewMessageDecision(savedWork: { _ in selected }, refreshSavedWork: refresh)
        await decision.load(item: item(), api: api)
        XCTAssertNil(decision.error)
        XCTAssertEqual(decision.attempt?.id, work.id)
        XCTAssertEqual(reads, 1)
        // These getters also run when SwiftUI retains the hidden Review subtree.
        for _ in 0..<100 {
            XCTAssertEqual(decision.attempt?.state, .failed)
            XCTAssertFalse(decision.accepted)
        }
        XCTAssertEqual(reads, 1)
        work.state = .sent
        try outbox.save(work, server: server)
        refresh(server); decision.refreshAttempt()
        XCTAssertEqual(reads, 2)
        XCTAssertTrue(decision.accepted)
    }
    func testAutomaticRecoveryRetainsSenderInsteadOfBecomingOwnerWords() throws {
        let body = try APIClient.decoder().decode(ConversationBody.self, from: Data(#"{"kind":"prompt","sender_label":"Panels deployment recovery","content":[{"piece":"text","text":"Inspect interrupted work"}]}"#.utf8))
        let model = ConversationModel()
        model.items = [ConversationItem(kind: "row", key: "recovery", senderMessageId: nil, turnKey: nil, sourceSequence: 5, body: .init(kind: "inline", value: body, reference: nil))]
        XCTAssertFalse(model.rows.first!.own)
        XCTAssertEqual(model.rows.first?.senderLabel, "Panels deployment recovery")
        XCTAssertEqual(model.latestMessage?.text, "Inspect interrupted work")
    }
    func testCompleteUnreadRunAndMarkReadFreezeTheDisplayedBoundary() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        XCTAssertNil(decision.error)
        XCTAssertEqual(decision.messages.count, 65)
        XCTAssertEqual(decision.messages.first?.sequence, 2)
        XCTAssertEqual(decision.messages.first?.pieces.last?.storedFileId, "file-1")
        XCTAssertEqual(decision.messages.last?.pieces.first?.text, "Message 66")
        XCTAssertEqual(decision.through, 66)
        ReviewMessageProtocol.state.newMessage = true
        decision.present(through: decision.through)
        let marked = await decision.markRead(through: decision.markReadThrough)
        XCTAssertTrue(marked, "Mark read is saved and counts at once")
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.last?["through_sequence"] as? Int, 66)
        // The view carries no sequence that moves when a message joins the run, so the read-ahead
        // looks current.
        let reads = ReviewMessageProtocol.state.unreadReads
        await decision.load(item: item(), api: api)
        XCTAssertEqual(decision.through, 66, "A read-ahead with unchanged view facts reads nothing")
        XCTAssertEqual(ReviewMessageProtocol.state.unreadReads, reads)
        await decision.load(item: item(), api: api, shownAt: .now)
        XCTAssertEqual(decision.through, 67, "The shown card reads the run again")
        XCTAssertEqual(ReviewMessageProtocol.state.unreadReads, reads + 1)
        decision.present(through: decision.through)
        let marked2 = await decision.markRead(through: decision.markReadThrough)
        XCTAssertTrue(marked2)
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.last?["through_sequence"] as? Int, 67)
    }
    func testMarkReadWaitsForRefreshAndKeepsTheTapBoundary() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        decision.present(through: decision.through)
        let gate = ReviewRequestGate("refresh")
        stub.hold(read: gate)
        defer { gate.release.signal() }
        stub.newMessage = true
        let refresh = Task { await decision.load(item: item(), api: api, shownAt: .now) }
        await fulfillment(of: [gate.started], timeout: 3)
        let through = decision.markReadThrough
        let early = expectation(description: "Mark read must wait for the held read")
        early.isInverted = true
        let mark = Task {
            let result = await decision.markRead(through: through)
            if decision.through == 66 { early.fulfill() }
            return result
        }
        await fulfillment(of: [early], timeout: 0.1)
        XCTAssertTrue(stub.bodies.isEmpty)
        gate.release.signal()
        await refresh.value
        XCTAssertEqual(decision.through, 67)
        let marked = await mark.value
        XCTAssertTrue(marked)
        let deadline = ContinuousClock.now + .seconds(3)
        while stub.bodies.isEmpty, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(stub.bodies.last?["through_sequence"] as? Int, 66)
    }

    func testServerReadMarkCannotErasePresentedMessages() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let open = ReviewMessageDecision()
        await open.load(item: item(), api: api)
        open.present(through: open.through)
        stub.readMark = 65
        stub.newMessage = true
        await open.load(item: item(), api: api, shownAt: .now)
        XCTAssertEqual(open.messages.map(\.sequence), Array(2...67))
        XCTAssertEqual(open.runs.map { $0.map(\.sequence) }, [Array(2...66), [67]], "The late message has a card of its own")
        XCTAssertEqual(open.skipThrough, 66)
        XCTAssertEqual(open.markReadThrough, 66)
        open.present(through: open.through)
        stub.readMark = 67
        await open.load(item: item(), api: api, shownAt: .now)
        XCTAssertEqual(open.messages.map(\.sequence), Array(2...67))
        XCTAssertEqual(open.skipThrough, 67)
        let reopened = ReviewMessageDecision()
        await reopened.load(item: item(), api: api, shownAt: .now)
        XCTAssertTrue(reopened.loaded)
        XCTAssertTrue(reopened.messages.isEmpty)
        XCTAssertNil(reopened.error)
        // The queue raises the mark while the home still holds the finished messages.
        stub.readMark = 1
        let next = ReviewMessageDecision()
        var finished = item(); finished.ownerReadThroughSequence = 66
        await next.load(item: finished, api: api, shownAt: .now)
        XCTAssertEqual(next.runs.map { $0.map(\.sequence) }, [[67]])
        XCTAssertTrue(next.isCurrent(for: finished))
    }

    func testUnreadFaultDisablesUnseenMarkReadAndKeepsSavedText() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        var queued = item()
        queued.latestOwnerMessageSequence = 70
        let decision = ReviewMessageDecision()
        stub.offline = true
        await decision.load(item: queued, api: api)
        XCTAssertEqual(decision.markReadThrough, 70)
        stub.offline = false
        for status in [404, 500] {
            stub.readStatus = status
            await decision.load(item: queued, api: api)
            XCTAssertNotNil(decision.error)
            XCTAssertFalse(decision.loaded)
            XCTAssertEqual(decision.markReadThrough, 0)
            XCTAssertEqual(decision.skipThrough, 0)
        }
        stub.readStatus = 200
        await decision.load(item: queued, api: api)
        XCTAssertNil(decision.error)
        await LocalStore.shared.flushCache()
        for status in [404, 500] {
            stub.readStatus = status
            let restored = ReviewMessageDecision()
            await restored.load(item: queued, api: api)
            XCTAssertNotNil(restored.error)
            XCTAssertEqual(restored.through, 66)
            restored.present(through: restored.through)
            XCTAssertEqual(restored.markReadThrough, 66)
        }
    }

    func testOfflineQueueKeepsMessagesSeparate() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let queue = Data(#"""
        {"available":true,"installation_id":"old","entries":[
          {"kind":"conversation","id":"c","address_id":"a","owner_kind":"chief","owner_id":"chief",
           "title":"Chief","waiting_since":1,"skipped":false,"skip_mark":{"messages":{"c":7},"asks":{}},
           "recap":"Saved","cards":[
             {"kind":"message","identity":"message:c:5","conversation_id":"c","waiting_since":1,"sequence":5,"skipped":false,"skip_mark":{"messages":{"c":5}}},
             {"kind":"message","identity":"message:c:7","conversation_id":"c","waiting_since":2,"sequence":7,"skipped":false,"skip_mark":{"messages":{"c":7}}}]}]}
        """#.utf8)
        let saved = try ReviewQueueResponse.decode(queue)
        let review = try XCTUnwrap(saved.reviewResponse(current: false))
        let card = try XCTUnwrap(review.items.first)
        let page = Data(#"""
        {"events":[{"sequence":5,"kind":"message_to_owner","payload":{"text":"Saved text"}},
                   {"sequence":6,"kind":"agent_message","payload":{"text":"Internal"}}]}
        """#.utf8)
        let key = try api.url("/api/conversation/conversations/c/events", query: [.init(name: "after", value: "0")])
        try LocalStore.shared.put(server: LocalStore.server(api.baseURL), kind: "cache", id: key.absoluteString, data: page)
        stub.offline = true
        let decision = ReviewMessageDecision()
        await decision.load(item: card, api: api)
        XCTAssertNil(decision.error)
        XCTAssertEqual(decision.messages.map(\.text), ["Saved text"])
        decision.present(through: decision.through)
        XCTAssertEqual(decision.markReadThrough, 5)
        XCTAssertEqual(decision.skipThrough, 5)

        let session = ReviewSession()
        let app = AppStore(baseURL: api.baseURL)
        let work = ReviewSavedWork()
        session.update(review: review, store: app, savedWork: work, connected: false)
        session.startPass(.new)
        XCTAssertEqual(session.page.map(\.messageSequence), [5, 7])
        let delivery = ReviewRequestGate("owner-read")
        stub.hold(send: delivery)
        defer { delivery.release.signal() }
        let resolved = expectation(description: "Mark read leaves the card")
        ReviewMessageActions().markRead(decision, onResolve: { coverage, _ in
            session.resolve(card, coverage: coverage)
            session.finishExit(card)
            resolved.fulfill()
        }, feedback: { XCTAssertTrue($0) })
        await fulfillment(of: [resolved, delivery.started], timeout: 3)
        let remaining = review.items[1]
        XCTAssertEqual(session.shown, remaining, "The message that this phone never read still waits")
        let server = LocalStore.server(api.baseURL)
        XCTAssertEqual(Outbox.shared.entries(server).first?.finishedSequence, 5)
        session.update(review: .init(items: [remaining]), store: app, savedWork: work, connected: true)
        XCTAssertEqual(session.cards, [remaining], "The applied mark changes nothing on the phone")
        delivery.release.signal()
        let deadline = ContinuousClock.now + .seconds(3)
        while stub.bodies.isEmpty, ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(10)) }
        XCTAssertEqual(stub.bodies.first?["through_sequence"] as? Int, 0)
        XCTAssertEqual(stub.bodies.first?["finished_sequences"] as? [Int], [5])
    }

    /// Risk: a waiting message gets a box of its own when the page opens or on the return, a reply leaves
    /// one of the messages open, or the words of a box that joins the others go away.
    func testWaitingMessagesShareOneBoxAndALateOneJoinsAtTheReturn() async throws {
        let api = makeAPI(), stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let store = AppStore(baseURL: api.baseURL), savedWork = ReviewSavedWork(), session = ReviewSession()
        let messages = message([5, 7, 9])
        func show(_ items: [ReviewItem]) async {
            session.update(review: ReviewResponse(items: items), store: store, savedWork: savedWork, connected: false)
            if session.queue.summary { session.startPass(.new); session.beginVisit() }
            session.confirmVisit(ReviewResponse(items: items))
            await read()
        }
        func read() async {
            session.present(session.page.map(\.id))
            await session.messageDecisions.load(session.boxes, savedWork: savedWork, api: api, shownAt: .now)
        }
        func sequences() -> [[Int?]] { session.boxes.map { $0.items.map(\.messageSequence) } }

        await show(Array(messages.prefix(2)))
        XCTAssertEqual(sequences(), [[5, 7]], "The page opens with one box")
        let one = try XCTUnwrap(session.messageDecisions.loaded(messages[0].id))
        XCTAssertTrue(one === session.messageDecisions.loaded(messages[1].id))
        XCTAssertEqual(one.messages.map(\.sequence), [5, 7])
        one.composer.draft = "Half a reply"

        await show(messages)
        XCTAssertEqual(sequences(), [[5, 7], [9]], "A message that arrives in view has its own box below")
        XCTAssertEqual(session.boxes.map(\.arrived), [false, true])
        let late = try XCTUnwrap(session.messageDecisions.loaded(messages[2].id))
        XCTAssertEqual(late.messages.map(\.sequence), [9])
        XCTAssertEqual(late.composer.draft, "")
        late.composer.draft = "And more"

        session.beginVisit()
        await read()
        XCTAssertEqual(sequences(), [[5, 7, 9]], "At the return it joins the others")
        XCTAssertTrue(one === session.messageDecisions.loaded(messages[2].id))
        XCTAssertEqual(one.messages.map(\.sequence), [5, 7, 9])
        XCTAssertEqual(one.composer.draft, "Half a reply\n\nAnd more")

        one.present(through: one.through)
        let sent = await one.send()?.value
        XCTAssertEqual(sent, true)
        let finished = session.finished(in: session.boxes[0])
        XCTAssertEqual(finished, messages)
        session.resolve(together: finished); session.finishExit(finished[0])
        XCTAssertTrue(session.page.isEmpty)
        XCTAssertEqual(ReviewSavedWork.cards(messages, decisions: Outbox.shared.reviewSummaries(LocalStore.server(api.baseURL))), [])
        try await waitForReply(one, state: .sent, api: api)
        let body = try XCTUnwrap(stub.bodies.first { $0["sender_message_id"] != nil })
        XCTAssertEqual(body["owner_finished_sequences"] as? [Int], [5, 7, 9])
        XCTAssertEqual(body["owner_read_through_sequence"] as? Int, 0)
    }

    /// Risk: a new message stays in its own box at the return because its reply or voice note is not done,
    /// or that reply or voice note goes away with the box.
    func testAReplyAndAVoiceNoteAtWorkArriveAfterTheirBoxJoins() async throws {
        let api = makeAPI(), stub = ReviewMessageProtocol.state, server = LocalStore.server(api.baseURL)
        stub.reset()
        defer { clean(api) }
        let store = AppStore(baseURL: api.baseURL), savedWork = ReviewSavedWork(), session = ReviewSession()
        let messages = message([5, 7, 9])
        func show(_ items: [ReviewItem]) {
            session.update(review: ReviewResponse(items: items), store: store, savedWork: savedWork, connected: false)
            if session.queue.summary { session.startPass(.new); session.beginVisit() }
            session.confirmVisit(ReviewResponse(items: items))
        }
        func read() async { await session.messageDecisions.load(session.boxes, savedWork: savedWork, api: api, shownAt: .now) }
        func sequences() -> [[Int?]] { session.boxes.map { $0.items.map(\.messageSequence) } }
        show([messages[0]]); await read()
        show(messages); await read()
        XCTAssertEqual(sequences(), [[5], [7], [9]])
        let one = try XCTUnwrap(session.messageDecisions.loaded(messages[0].id))
        let speaking = try XCTUnwrap(session.messageDecisions.loaded(messages[1].id))
        let sending = try XCTUnwrap(session.messageDecisions.loaded(messages[2].id)), sendingBox = session.boxes[2]
        one.composer.draft = "Half a reply"
        speaking.composer.draft = "Typed"
        try Outbox.shared.save(PendingWork(id: "joins-voice", created: .now, kind: .voice, state: .recording, audioFile: "joins.m4a",
                                           draftID: speaking.composer.draftKey), server: server)
        sending.composer.draft = "On its way"
        let sent = sending.send(onSave: { through in
            let finished = session.finished(in: sendingBox)
            XCTAssertEqual(finished, [messages[2]], "The reply finishes its own message alone")
            session.resolve(finished[0], coverage: .messages(through: through)); session.finishExit(finished[0])
            sending.clearAcceptedDraft()
        })
        XCTAssertTrue(sending.composer.sending)

        session.beginVisit()
        XCTAssertEqual(sequences(), [[5, 7, 9]], "The return joins every box")
        await read()
        let saved = await sent?.value
        XCTAssertEqual(saved, true)
        await read()
        XCTAssertFalse(one.movesDrafts)
        one.gather()
        XCTAssertEqual(sequences(), [[5, 7]])
        XCTAssertTrue(one === session.messageDecisions.loaded(messages[0].id), "The one box stays as it is")
        XCTAssertEqual(one.composer.draft, "Half a reply\n\nTyped", "The sent words do not come back")
        XCTAssertTrue(one.composer.hasPendingVoice)
        let words = try XCTUnwrap(LocalStore.shared.outgoing.finishVoice(server: server, id: "joins-voice", transcript: "and spoken"))
        XCTAssertEqual(words.draftID, one.composer.draftKey)
        XCTAssertEqual(words.text, "Half a reply\n\nTyped and spoken")
        XCTAssertFalse(one.composer.hasPendingVoice)
        try await waitForReply(sending, state: .sent, api: api)
        let body = try XCTUnwrap(stub.bodies.first { $0["sender_message_id"] != nil })
        XCTAssertEqual(body["owner_finished_sequences"] as? [Int], [9])
    }

    func testMarkReadOnTheOneBoxLeavesTheMessageThatArrivedInView() async throws {
        let api = makeAPI(), stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        let store = AppStore(baseURL: api.baseURL), savedWork = ReviewSavedWork(), session = ReviewSession()
        let messages = message([5, 7, 9])
        session.update(review: ReviewResponse(items: Array(messages.prefix(2))), store: store, savedWork: savedWork, connected: false)
        session.startPass(.new); session.beginVisit()
        session.confirmVisit(ReviewResponse(items: Array(messages.prefix(2))))
        session.update(review: ReviewResponse(items: messages), store: store, savedWork: savedWork, connected: false)
        await session.messageDecisions.load(session.boxes, savedWork: savedWork, api: api, shownAt: .now)
        let box = session.boxes[0], decision = try XCTUnwrap(session.messageDecisions.loaded(messages[0].id))
        decision.present(through: decision.through)
        let resolved = expectation(description: "Mark read leaves the box")
        ReviewMessageActions().markRead(decision, onResolve: { _, _ in
            let finished = session.finished(in: box)
            session.resolve(together: finished); session.finishExit(finished[0])
            resolved.fulfill()
        }, feedback: { XCTAssertTrue($0) })
        await fulfillment(of: [resolved], timeout: 3)
        XCTAssertEqual(session.page, [messages[2]])
        XCTAssertEqual(Set(Outbox.shared.entries(LocalStore.server(api.baseURL)).map(\.finishedSequence)), [5, 7])
    }

    func testNewerReplyFinishesOnlyAfterAcceptanceAndKeepsOlderDraft() async throws {
        let api = makeAPI()
        let stub = ReviewMessageProtocol.state
        stub.reset()
        defer { clean(api) }
        var first = item()
        first.cardIdentity = "message:c:2"
        first.latestOwnerMessageSequence = 2
        var last = item()
        last.hasOlderMessage = true
        last.cardIdentity = "message:c:66"
        last.latestOwnerMessageSequence = 66
        let decisions = ReviewMessageDecisions()
        await decisions.load([first, last].map { ReviewBox(items: [$0], arrived: true) }, savedWork: ReviewSavedWork(), api: api, shownAt: .now)
        XCTAssertEqual(stub.unreadReads, 1)
        let older = try XCTUnwrap(decisions.loaded(first.id))
        older.composer.draft = "Keep"
        older.composer.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")]
        let held = ReviewRequestGate("reply")
        stub.hold(send: held)
        defer { held.release.signal() }
        do {
            let newer = try XCTUnwrap(decisions.loaded(last.id))
            XCTAssertEqual(newer.messages.map(\.sequence), [66])
            XCTAssertTrue(newer.composer.attachments.isEmpty)
            XCTAssertEqual(newer.composer.draft, "")
            newer.present(through: 66)
            newer.composer.draft = "Send"
            let sent = await newer.send()?.value
            XCTAssertEqual(sent, true)
        }
        // Review is gone before the home accepts the reply.
        decisions.drop(last.id)
        await fulfillment(of: [held.started], timeout: 3)
        let server = LocalStore.server(api.baseURL)
        XCTAssertEqual(Outbox.shared.entries(server).map(\.kind), [.message])
        held.release.signal()
        let deadline = ContinuousClock.now + .seconds(4)
        while Outbox.shared.reviewSummaries(server).first?.state != "sent", ContinuousClock.now < deadline {
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(Outbox.shared.reviewSummaries(server).map(\.state), ["sent"])
        XCTAssertEqual(stub.bodies.count, 1)
        XCTAssertEqual(stub.bodies.first?["owner_read_through_sequence"] as? Int, 0)
        XCTAssertEqual(stub.bodies.first?["owner_finished_sequences"] as? [Int], [66])
        XCTAssertEqual(ReviewSavedWork.cards([first, last], decisions: Outbox.shared.reviewSummaries(server)), [first])
        let reopened = ReviewMessageDecision()
        await reopened.load(item: first, api: api)
        XCTAssertEqual(reopened.composer.draft, "Keep")
        XCTAssertEqual(reopened.composer.attachments.first?.fileName, "note.txt")
    }

    func testRefusedReplyKeepsDraftAttachmentAndRetryBoundaryAcrossRecreation() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.refuse = true
        ReviewMessageProtocol.state.postStatus = 422
        defer { clean(api) }
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        decision.present(through: decision.through)
        let scope = AnswersScope(server: LocalStore.server(api.baseURL), owner: .chief, reviewMessageID: item().id)
        defer { KeptAnswers.shared.forget(scope) }
        let choice = try XCTUnwrap(PageAnswers.Message(["title": "Poster", "form": 1, "hidden": [String](),
            "fields": [["Size", ["A2"]]], "initial": [[Any]]()]))
        KeptAnswers.shared.hear(choice, in: scope, page: "poster.html", name: "Poster")
        decision.composer.draft = "Keep this reply"
        #if SWIFT_PACKAGE
        let fixture = Bundle.module.url(forResource: "photo", withExtension: "heic", subdirectory: "Fixtures")
        #else
        let fixture = Bundle(for: Self.self).url(forResource: "photo", withExtension: "heic")
        #endif
        let heic = try Data(contentsOf: XCTUnwrap(fixture)).base64EncodedString()
        decision.composer.attachments = [.init(piece: "image", data: heic, mediaType: "image/heic", fileName: "note.heic")]
        let saved = await decision.send()?.value ?? false
        XCTAssertTrue(saved, "The reply counts at once")
        try await waitForReply(decision, state: .failed, api: api)
        XCTAssertEqual(decision.attempt?.state, .failed)
        XCTAssertEqual(decision.attempt?.note, "Not sent. Unsupported or invalid conversation image")
        XCTAssertEqual(decision.attempt?.message?.content.last?.mediaType, "image/jpeg")
        let preparedPhoto = decision.composer.attachments.first
        let originalID = try XCTUnwrap(decision.attemptID)
        ReviewMessageProtocol.state.newMessage = true
        let restored = ReviewMessageDecision()
        await restored.load(item: item(), api: api)
        XCTAssertEqual(restored.composer.draft, "Keep this reply")
        XCTAssertEqual(restored.replyAnswers.tiles.count, 1)
        XCTAssertEqual(restored.composer.attachments.first, preparedPhoto)
        restored.composer.draft = "Corrected reply"
        restored.composer.attachments = [.init(piece: "file", data: "ZGVm", mediaType: "text/plain", fileName: "corrected.txt")]
        let edited = ReviewMessageDecision()
        await edited.load(item: item(), api: api)
        XCTAssertEqual(edited.composer.draft, "Corrected reply")
        XCTAssertEqual(edited.composer.attachments.first?.fileName, "corrected.txt")
        ReviewMessageProtocol.state.refuse = false
        ReviewMessageProtocol.state.postStatus = 200
        ReviewMessageProtocol.state.newMessage = true
        let savedRetry = await restored.send()?.value ?? false
        XCTAssertTrue(savedRetry)
        try await waitForReply(restored, state: .sent, api: api)
        let retry = try XCTUnwrap(restored.attempt)
        XCTAssertNotEqual(retry.id, originalID)
        XCTAssertEqual(retry.message?.ownerReadThroughSequence, 66)
        XCTAssertEqual(retry.message?.content.first?.text, "Corrected reply\n\nAnswers in “Poster”:\n- Size: A2")
        XCTAssertEqual(retry.message?.content.last?.fileName, "corrected.txt")
        XCTAssertTrue(restored.accepted)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.last?["owner_read_through_sequence"] as? Int, 66)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.filter { $0["sender_message_id"] != nil }.count, 2)
    }
    func testLostReplyResendsWithItsOwnIdentityAndBoundary() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.loseResponse = true
        defer { clean(api) }
        var card = item()
        card.cardIdentity = "message:c:66"
        card.latestOwnerMessageSequence = 66
        let url = api.baseURL.appendingPathComponent("api/conversation/conversations/c/files/page_66_0")
        let link = try XCTUnwrap(ConversationFileLink(url, baseURL: api.baseURL, label: "Poster.html").flatMap(MessagePageLink.init))
        let scope = AnswersScope(server: LocalStore.server(api.baseURL), page: link)
        defer { KeptAnswers.shared.forget(scope) }
        let decision = ReviewMessageDecision()
        decision.pages.offer(link, active: true)
        let answer = try XCTUnwrap(PageAnswers.Message(["title": "Poster", "form": 1, "hidden": [String](),
            "fields": [["Size", ["A2"]]], "initial": [[Any]]()]))
        KeptAnswers.shared.hear(answer, in: scope, page: link.address, name: "")
        await decision.load(item: card, api: api)
        decision.present(through: decision.through)
        _ = await decision.send()?.value ?? false
        await Outbox.shared.drain(api: api)
        decision.refreshAttempt()
        XCTAssertEqual(decision.attempt?.state, .waiting, "A lost response is not shown")
        XCTAssertTrue(decision.accepted)
        let original = try XCTUnwrap(decision.attemptID)
        let restored = ReviewMessageDecision()
        await restored.load(item: card, api: api)
        XCTAssertEqual(restored.attemptID, original)
        await Outbox(store: .shared).drain(api: api)
        restored.refreshAttempt()
        XCTAssertEqual(restored.attempt?.state, .sent)
        let posts = ReviewMessageProtocol.state.bodies.filter { $0["sender_message_id"] != nil }
        XCTAssertEqual(posts.map { $0["sender_message_id"] as? String }, [original, original])
        XCTAssertEqual(ReviewMessageProtocol.state.heldCount, 1)
        for post in posts {
            XCTAssertEqual(post["owner_read_through_sequence"] as? Int, 0)
            XCTAssertEqual(post["owner_finished_sequences"] as? [Int], [66])
            XCTAssertEqual((post["answers_page"] as? NSDictionary)?["sequence"] as? Int, 66)
            XCTAssertNil(post["answers_pages"])
            XCTAssertEqual((post["content"] as? [[String: String]])?.first?["text"], "Answers in “Poster”:\n- Size: A2")
        }
    }
    /// Risk: Send again sends the words of the box under a new ID, so a reply that the home
    /// already saved lands twice. It must go again as it was, and the newer words must stay.
    func testUnconfirmedReplyGoesAgainAsItWasAndLeavesTheNewerWords() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let server = LocalStore.server(api.baseURL)
        let work = PendingWork(id: "held", created: .now.addingTimeInterval(-120), kind: .message, owner: .chief,
            message: ConversationSend(conversationId: "c", content: [.init(text: "Maybe it landed")], senderMessageId: "held",
                                      sentAtUnixMilliseconds: 1, ownerReadThroughSequence: 66))
        try LocalStore.shared.outgoing.enqueue(work, server: server)
        try LocalStore.shared.outgoing.beginAttempt(server: server, id: work.id)
        _ = try LocalStore.shared.outgoing.countUnsettledAttempt(server: server, id: work.id, bound: 1, note: "No reply")
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        decision.present(through: decision.through)
        XCTAssertEqual(decision.unconfirmed?.text, "Maybe it landed")
        XCTAssertEqual(decision.composer.draft, "", "The box stays empty")
        decision.composer.draft = "Newer words"
        await decision.sendAgain { _ in }
        try await waitForReply(decision, state: .sent, api: api)
        decision.clearAcceptedDraft()
        XCTAssertEqual(decision.composer.draft, "Newer words")
        let posts = ReviewMessageProtocol.state.bodies.filter { $0["sender_message_id"] != nil }
        XCTAssertEqual(posts.map { $0["sender_message_id"] as? String }, ["held"])
        XCTAssertEqual((posts.first?["content"] as? [[String: Any]])?.first?["text"] as? String, "Maybe it landed")
    }
    /// Risk: a reply whose video upload failed for good never left the phone, but Retry sends
    /// its first words in place of the words now in the reply.
    func testReplyWithAFailedUploadSendsItsEditedWords() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let server = LocalStore.server(api.baseURL)
        let work = PendingWork(id: "upload", created: .now, kind: .message, owner: .chief,
            message: ConversationSend(conversationId: "c", content: [.init(text: "First words")], senderMessageId: "upload",
                                      sentAtUnixMilliseconds: 1, ownerReadThroughSequence: 66))
        try LocalStore.shared.outgoing.enqueue(work, server: server)
        _ = try LocalStore.shared.outgoing.countUnsettledAttempt(server: server, id: work.id, bound: 1, note: Outbox.droppedUploadNote)
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        decision.present(through: decision.through)
        XCTAssertEqual(decision.attempt?.id, work.id)
        XCTAssertEqual(decision.composer.draft, "First words")
        decision.composer.draft = "Edited words"
        let sent = await decision.send()?.value ?? false
        XCTAssertTrue(sent)
        try await waitForReply(decision, state: .sent, api: api)
        let posts = ReviewMessageProtocol.state.bodies.filter { $0["sender_message_id"] != nil }
        XCTAssertEqual(posts.count, 1)
        XCTAssertEqual((posts.first?["content"] as? [[String: Any]])?.first?["text"] as? String, "Edited words")
        XCTAssertEqual(Outbox.shared.entries(server, conversationID: "c").count, 1)
    }
    func testUncertainPermissionRetryKeepsItsOriginalScopeAndOperation() async throws {
        let api = makeAPI()
        let server = LocalStore.server(api.baseURL)
        let storage = try LocalStore.shared.outgoing
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.offline = true
        defer { clean(api) }
        let once = ReviewAskState.PermissionOption(optionId: "once", label: "Allow once", optionKind: "allow_once")
        let always = ReviewAskState.PermissionOption(optionId: "always", label: "Always allow", optionKind: "allow_always")
        var item = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        item.pendingAsk = .init(isRunning: true, pendingPermissionAsk: .init(askId: "a", title: "Write?", detail: nil,
                                                                          options: [once, always]), pendingUserInput: nil)
        let answer = AskAnswer(conversationID: "c", request: .permission(askID: "a", optionID: "once"),
                               questions: [.init(id: "a", prompt: "Write?", answers: ["once"], labels: ["Allow once"])])
        try storage.enqueue(.init(id: "original", created: .now.addingTimeInterval(-120), kind: .askAnswer, owner: .chief, askAnswer: answer), server: server)
        try storage.beginAttempt(server: server, id: "original")
        _ = try storage.countUnsettledAttempt(server: server, id: "original", bound: 1, note: "No reply")
        let decision = ReviewAskDecision()
        await decision.load(item: item, api: api, viewFreshAt: .now)
        XCTAssertTrue(decision.unconfirmed)
        XCTAssertTrue(decision.hasSign(once))
        XCTAssertFalse(decision.hasSign(always))
        XCTAssertFalse(decision.answerPermission(always, askID: "a", api: api))
        ReviewMessageProtocol.state.offline = false
        await decision.sendAgain(api: api)
        let deadline = ContinuousClock.now + .seconds(5)
        while ReviewMessageProtocol.state.bodies.isEmpty, ContinuousClock.now < deadline {
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.first?["operation_id"] as? String, "original")
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.first?["option_id"] as? String, "once")
    }

    func testPermissionChoicesKeepTheOfferedScopesAndDenials() {
        let once = ReviewAskState.PermissionOption(optionId: "once", label: "Allow once", optionKind: "allow_once")
        let lasting = ReviewAskState.PermissionOption(optionId: "lasting", label: "Always allow", optionKind: "allow_always")
        let deny = ReviewAskState.PermissionOption(optionId: "deny", label: "Deny", optionKind: "reject_once")
        func order(_ offered: [ReviewAskState.PermissionOption]) -> [ReviewAskState.PermissionOption] {
            ReviewAskState.Permission(askId: "1:permission:sample", title: "Save?", detail: nil, options: offered).orderedOptions
        }
        XCTAssertEqual(order([deny, lasting, once]), [once, lasting, deny])
        XCTAssertEqual(order([deny, lasting]), [lasting, deny])
        XCTAssertEqual(order([deny]), [deny])
        XCTAssertTrue(order([]).isEmpty)
    }

    // Risk: the dock reads a status and no rows, and a question that only the dock saw is gone
    // when the chat opens offline.
    func testQuestionSeenOnlyInTheDockIsKeptWithoutRows() async throws {
        let api = makeAPI()
        defer { clean(api) }
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(
            #"{"page":{"items":[],"projection_version":4},"status":{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_user_input":{"kind":"user_input","request_id":"request-1","row_key":"row","source_sequence":4}}}"#.utf8))
        func open() -> ConversationModel {
            let chat = ConversationModel()
            chat.selectConversation("spoken")
            chat.restore(owner: .chief, api: api)
            return chat
        }
        let dock = open()
        _ = await dock.applyTail(.snapshot(snapshot), transcript: false, using: api)
        await dock.finishDisplayWrites()
        let page = open()
        XCTAssertEqual(page.pendingRequests, snapshot.status.requests)
        XCTAssertEqual(page.pendingRequests.count, 1)
        XCTAssertTrue(page.transcriptLoading, "No rows were loaded, and the chat does not say that it is empty")

        var closed = snapshot.status
        closed.pendingUserInput = nil
        _ = await dock.applyTail(.snapshot(.init(page: snapshot.page, status: closed)), transcript: false, using: api)
        await dock.finishDisplayWrites()
        XCTAssertTrue(open().pendingRequests.isEmpty)
    }

    func testFailedQuestionRetriesOnCurrentFrameAndReopensOfflineInANewModel() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.ask = true
        ReviewMessageProtocol.state.offline = true
        defer { clean(api) }
        let snapshot = try APIClient.decoder().decode(ConversationSnapshot.self, from: Data(
            #"{"page":{"items":[],"projection_version":4},"status":{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_user_input":{"kind":"user_input","request_id":"request-1","row_key":"row","source_sequence":4}}}"#.utf8))
        func open() -> ConversationModel {
            let chat = ConversationModel()
            chat.selectConversation("spoken")
            chat.restore(owner: .chief, api: api)
            return chat
        }
        let chat = open()
        chat.composer.draft = "Chat words"
        let generation = chat.beginTail()
        _ = await chat.applyTail(.snapshot(snapshot), using: api)
        let request = try XCTUnwrap(chat.pendingRequests.first)
        let decision = try XCTUnwrap(chat.askDecision)
        await decision.loadChat(request, id: "spoken", owner: .chief, api: api)
        XCTAssertNil(decision.error, "The banner gives the reason")
        XCTAssertTrue(decision.readLost)
        let failedRead = chat.askReadRevision
        ReviewMessageProtocol.state.offline = false
        _ = await chat.applyTail(.snapshot(snapshot), using: api)
        XCTAssertNotEqual(chat.askReadRevision, failedRead)
        await decision.loadChat(request, id: "spoken", owner: .chief, api: api)
        XCTAssertNil(decision.error)
        let editor = try XCTUnwrap(decision.editors["colour"])
        editor.draft = "Green"
        chat.endTail(generation: generation)
        await chat.finishDisplayWrites()

        ReviewMessageProtocol.state.offline = true
        let other = open()
        XCTAssertEqual(other.status?.authority, "stale")
        XCTAssertEqual(other.pendingRequests, [request])
        let restored = try XCTUnwrap(other.askDecision)
        await restored.loadChat(request, id: "spoken", owner: .chief, api: api)
        XCTAssertEqual(restored.userInput?.questions.first?.question, "Which colour?")
        XCTAssertEqual(restored.editors["colour"]?.draft, "Green")
        XCTAssertEqual(other.composer.draft, "Chat words")
        XCTAssertEqual(other.effectiveDeliveryMode, "queue")
        let wrong = ReviewAskDecision()
        await wrong.loadChat(.init(kind: request.kind, requestId: "other", rowKey: "row", sourceSequence: 9),
                             id: "spoken", owner: .chief, api: api)
        XCTAssertNil(wrong.userInput)
    }

    func testChatAnswersOnlyTheMatchingLiveQuestion() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.ask = true
        defer { clean(api) }
        let decision = ReviewAskDecision()
        func load(_ kind: String, _ request: String) async {
            await decision.loadChat(.init(kind: kind, requestId: request, rowKey: "row", sourceSequence: 4),
                                    id: "c", owner: .chief, api: api)
        }
        await load("permission", "request-1")
        XCTAssertFalse(decision.available)
        await load("user_input", "request-0")
        XCTAssertFalse(decision.available)
        await load("user_input", "request-1")
        let question = try XCTUnwrap(decision.userInput?.questions.first)
        XCTAssertTrue(decision.editors.isEmpty)
        decision.toggle("Green", in: question)
        XCTAssertFalse(decision.complete)
        decision.toggle("Blue", in: question)
        decision.toggle("Red", in: question)
        XCTAssertEqual(decision.answers(for: question), ["Red"])
        let expired = await decision.sendAnswer(api: api, current: { false })
        XCTAssertFalse(expired)
        XCTAssertTrue(ReviewMessageProtocol.state.bodies.isEmpty)
    }

    private static let pixel = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="
    func testEachQuestionKeepsItsOwnWordsChoicesAndFiles() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.offline = true
        defer { clean(api) }
        let style = ReviewAskState.Question(questionId: "pageStyle", header: nil, question: "Style?",
            options: [.init(label: "Light", description: nil)], multiSelect: false, allowOther: true)
        let colours = ReviewAskState.Question(questionId: "colours", header: nil, question: "Colours?",
            options: [.init(label: "Blue", description: nil)], multiSelect: true, allowOther: true)
        let file = ReviewAskState.Question(questionId: "file", header: nil, question: "Sample?",
            options: [], multiSelect: false, allowOther: true)
        var ask = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        ask.pendingAsk = .init(isRunning: true, pendingPermissionAsk: nil,
                               pendingUserInput: .init(requestId: "palette", questions: [style, colours, file]))
        let chat = ConversationModel()
        chat.restore(owner: .chief, api: api)
        chat.selectConversation("c")
        chat.composer.draft = "Unsent follow-up"
        chat.composer.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "route.txt")]
        let current = try APIClient.decoder().decode(ConversationStatus.self, from: Data(
            #"{"authority":"current","turn_running":true,"rest":{"plan_progress":{}},"pending_user_input":{"kind":"user_input","request_id":"palette","row_key":"input","source_sequence":2}}"#.utf8))
        chat.status = current
        let decision = try XCTUnwrap(chat.askDecision)
        await decision.load(item: ask, api: api, viewFreshAt: .now)
        let editor = try XCTUnwrap(decision.editors["pageStyle"])
        XCTAssertTrue(editor.draft.isEmpty)
        XCTAssertTrue(editor.attachments.isEmpty)
        decision.toggle("Light", in: style)
        decision.editors["pageStyle"]?.draft = " Dark "
        decision.wordsChanged(in: style)
        XCTAssertEqual(decision.selected["pageStyle"], [])
        decision.toggle("Blue", in: colours)
        decision.editors["colours"]?.draft = "Ochre"
        decision.wordsChanged(in: colours)
        decision.chatQuestionIndex = 1
        chat.endTail(generation: chat.beginTail())
        chat.restore(owner: .chief, api: api)
        XCTAssertEqual(chat.pendingRequests, current.requests)
        XCTAssertTrue(chat.askDecision === decision)
        chat.status = current
        XCTAssertEqual(chat.askDecision?.chatQuestionIndex, 1)
        XCTAssertEqual(chat.askDecision?.answers(for: colours), ["Blue", "Ochre"])
        chat.status?.pendingUserInput = nil
        XCTAssertNil(chat.askDecision)
        XCTAssertEqual(chat.composer.draft, "Unsent follow-up")
        XCTAssertFalse(decision.complete)
        decision.editors["file"]?.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "sample.txt"),
                                                 .init(piece: "image", data: Self.pixel, mediaType: "image/png", fileName: "photo.png")]
        XCTAssertTrue(decision.complete)
        let reopened = ReviewAskDecision()
        await reopened.load(item: ask, api: api, viewFreshAt: .now)
        XCTAssertEqual(reopened.answers(for: colours), ["Blue", "Ochre"])
        XCTAssertTrue(reopened.complete)
        chat.composer.reloadDraft()
        XCTAssertEqual(chat.composer.draft, "Unsent follow-up")
        XCTAssertEqual(chat.composer.attachments.first?.fileName, "route.txt")
        XCTAssertEqual(chat.resetWarning(), "This ends the current one. Your draft stays.")
        chat.selectConversation(nil)
        chat.composer.reloadDraft()
        XCTAssertEqual(chat.composer.draft, "Unsent follow-up")
        XCTAssertEqual(chat.composer.attachments.first?.data, "YWJj")
        let sent = await reopened.sendAnswer(api: api)
        XCTAssertTrue(sent)
        XCTAssertEqual(reopened.foldedAnswer(banner: .offline), "Dark, Blue, Ochre, sample.txt, photo.png. Goes when you’re back online.")
        let duplicate = await decision.sendAnswer(api: api)
        XCTAssertFalse(duplicate)
        let deadline = ContinuousClock.now + .seconds(5)
        while ReviewMessageProtocol.state.bodies.isEmpty, ContinuousClock.now < deadline {
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(20))
        }
        let body = try XCTUnwrap(ReviewMessageProtocol.state.bodies.first)
        let answers = try XCTUnwrap(body["answers"] as? [String: [String: Any]])
        XCTAssertEqual(body["request_id"] as? String, "palette")
        XCTAssertEqual(answers["pageStyle"]?["answers"] as? [String], ["Dark"])
        XCTAssertEqual(answers["colours"]?["answers"] as? [String], ["Blue", "Ochre"])
        XCTAssertNil(answers["colours"]?["attachments"])
        XCTAssertEqual(answers["file"]?["answers"] as? [String], [])
        XCTAssertEqual(answers["file"]?["attachments"] as? NSArray, [
            ["piece": "attachment_upload", "upload_id": "upload-1"],
            ["piece": "attachment_upload", "upload_id": "upload-2", "width": 1, "height": 1]] as [[String: Any]] as NSArray)
        XCTAssertEqual(ReviewMessageProtocol.state.uploads.fileNames, ["sample.txt", "photo.png"])
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.count, 1)
    }

    /// Risk: Decline shows where the agent cannot take it, or one tap deletes an answer.
    /// A file on a words-only question must not go out.
    func testDeclineNeedsItsMarkAndKnowsWhatItDeletes() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.offline = true
        defer { clean(api) }
        let colour = ReviewAskState.Question(questionId: "colour", header: nil, question: "Colour?",
            options: [.init(label: "Blue", description: nil)], multiSelect: true, allowOther: true, textOnly: true)
        func load(canDecline: Bool?) async -> ReviewAskDecision {
            var ask = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
            ask.pendingAsk = .init(isRunning: true, pendingPermissionAsk: nil,
                                   pendingUserInput: .init(requestId: "palette", questions: [colour], canDecline: canDecline))
            let decision = ReviewAskDecision()
            await decision.load(item: ask, api: api, viewFreshAt: .now)
            return decision
        }
        let unmarked = await load(canDecline: nil)
        XCTAssertFalse(unmarked.canDecline)
        XCTAssertFalse(unmarked.decline(try XCTUnwrap(unmarked.userInput), api: api))

        let decision = await load(canDecline: true)
        let input = try XCTUnwrap(decision.userInput)
        let editor = try XCTUnwrap(decision.editors["colour"])
        XCTAssertTrue(decision.declineReady)
        editor.draft = "  "
        XCTAssertFalse(decision.declineLosesAnswer)
        decision.toggle("Blue", in: colour)
        XCTAssertTrue(decision.declineLosesAnswer)
        decision.toggle("Blue", in: colour)
        XCTAssertFalse(decision.declineLosesAnswer)
        editor.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "sample.txt")]
        XCTAssertTrue(decision.declineLosesAnswer)
        editor.draft = "Ochre"
        XCTAssertFalse(decision.complete, "The question takes words only")
        editor.attachments = []
        XCTAssertTrue(decision.complete)
        XCTAssertTrue(decision.declineLosesAnswer)

        XCTAssertFalse(decision.decline(.init(requestId: "earlier", questions: [colour], canDecline: true), api: api))
        XCTAssertTrue(decision.decline(input, api: api))
        XCTAssertEqual(decision.foldedAnswer(banner: nil), "Declined. Answered.")
        XCTAssertFalse(decision.decline(input, api: api))
        let deadline = ContinuousClock.now + .seconds(5)
        while ReviewMessageProtocol.state.bodies.isEmpty, ContinuousClock.now < deadline {
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(20))
        }
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.count, 1)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.first.map { Set($0.keys) }, ["request_id", "operation_id"])
    }

    /// Risk: offline, a card whose detail this run never read shows a spinner forever, so Mark
    /// read and ask answers cannot be saved.
    func testOfflineCardsActOnTheirSavedCopy() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.ask = true
        defer { clean(api) }
        let ask = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        await ReviewMessageDecision().load(item: item(), api: api)
        await ReviewAskDecision().load(item: ask, api: api, viewFreshAt: Date())
        await LocalStore.shared.flushCache()
        ReviewMessageProtocol.state.offline = true
        let message = ReviewMessageDecision()
        await message.load(item: item(), api: api, shownAt: .now)
        XCTAssertNil(message.error)
        XCTAssertEqual(message.through, 66)
        message.present(through: message.through)
        let marked = await message.markRead(through: message.markReadThrough)
        XCTAssertTrue(marked)
        let answer = ReviewAskDecision()
        await answer.load(item: ask, api: api, viewFreshAt: Date())
        XCTAssertTrue(answer.available)
        let question = try XCTUnwrap(answer.userInput?.questions.first)
        answer.toggle("Blue", in: question)
        let sentAnswer = await answer.sendAnswer(api: api)
        XCTAssertTrue(sentAnswer)
        ReviewMessageProtocol.state.offline = false
        let deadline = ContinuousClock.now + .seconds(5)
        while ReviewMessageProtocol.state.bodies.count < 2, ContinuousClock.now < deadline {
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(20))
        }
        let bodies = ReviewMessageProtocol.state.bodies
        XCTAssertEqual(bodies.first { $0["through_sequence"] != nil }?["through_sequence"] as? Int, 66)
        let sent = try XCTUnwrap(bodies.first { $0["request_id"] != nil })
        XCTAssertEqual(sent["request_id"] as? String, "request-1")
        XCTAssertEqual(sent["answers"] as? [String: [String: [String]]], ["colour": ["answers": ["Blue"]]])
    }
    /// Risk: a bad certificate looks like no network, so the card shows saved messages and never
    /// says why no new one comes.
    func testABadCertificateSaysWhyAndKeepsTheSavedMessages() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        await ReviewMessageDecision().load(item: item(), api: api)
        await LocalStore.shared.flushCache()
        ReviewMessageProtocol.state.readFailure = .serverCertificateUntrusted
        let message = ReviewMessageDecision()
        await message.load(item: item(), api: api, shownAt: .now)
        XCTAssertEqual(message.error, URLError(.serverCertificateUntrusted).localizedDescription)
        XCTAssertTrue(message.loaded)
        XCTAssertEqual(message.through, 66)
        ReviewMessageProtocol.state.readFailure = nil
        await message.load(item: item(), api: api, shownAt: .now)
        XCTAssertNil(message.error)
    }
    /// Risk: offline, a card this phone never read has no saved copy, so it waits and cannot act.
    func testOfflineCardsNeverReadActOnTheSavedView() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        ReviewMessageProtocol.state.offline = true
        ReviewMessageProtocol.state.newMessage = true
        var unread = item(); unread.latestOwnerMessageSequence = 66
        let message = ReviewMessageDecision()
        await message.load(item: unread, api: api, shownAt: .now)
        XCTAssertNil(message.error)
        XCTAssertFalse(message.loaded)
        XCTAssertEqual(message.markReadThrough, 66)
        let marked = await message.markRead(through: message.markReadThrough)
        XCTAssertTrue(marked)
        var ask = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        ask.pendingAsk = ReviewAskState(isRunning: true, pendingPermissionAsk: .init(askId: "ask-1", title: "Run ls", detail: "ls", options: [
            .init(optionId: "allow", label: "Allow", optionKind: "allow_once"), .init(optionId: "reject", label: "Reject", optionKind: "reject_once")]), pendingUserInput: nil)
        let answer = ReviewAskDecision()
        await answer.load(item: ask, api: api, viewFreshAt: Date())
        XCTAssertTrue(answer.available)
        let unoffered = ReviewAskState.PermissionOption(optionId: "always", label: "Always allow", optionKind: "allow_always")
        XCTAssertFalse(answer.answerPermission(try XCTUnwrap(answer.permission?.options.first), askID: "another", api: api))
        XCTAssertFalse(answer.answerPermission(unoffered, askID: "ask-1", api: api))
        XCTAssertTrue(answer.answerPermission(try XCTUnwrap(answer.permission?.options.first), askID: "ask-1", api: api))
        ReviewMessageProtocol.state.offline = false
        let deadline = ContinuousClock.now + .seconds(5)
        while ReviewMessageProtocol.state.bodies.count < 2, ContinuousClock.now < deadline {
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(20))
        }
        let bodies = ReviewMessageProtocol.state.bodies
        XCTAssertEqual(bodies.filter { $0["through_sequence"] != nil }.map { $0["through_sequence"] as? Int }, [66])
        let sent = try XCTUnwrap(bodies.first { $0["ask_id"] != nil })
        XCTAssertEqual(sent["ask_id"] as? String, "ask-1")
        XCTAssertEqual(sent["option_id"] as? String, "allow")
        unread.latestOwnerMessageSequence = 70
        ReviewMessageProtocol.state.newMessage = false
        let read = ReviewMessageDecision()
        await read.load(item: unread, api: api, shownAt: .now)
        read.present(through: read.through)
        XCTAssertEqual(read.markReadThrough, 66)
    }
    /// Risk: a view's ask older than a read replaces it, so the card answers a dead ask.
    func testWindowAskStandsInOnlyForAnOlderRead() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.ask = true
        defer { clean(api) }
        func ask(raisedAt: Double) -> ReviewItem {
            var item = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: raisedAt, conversationId: "c", ownerKind: "chief", ownerId: "chief")
            item.pendingAsk = ReviewAskState(isRunning: true, pendingPermissionAsk: .init(askId: "ask-window", title: "Run ls", detail: nil, options: [
                .init(optionId: "allow", label: "Allow", optionKind: "allow_once")]), pendingUserInput: nil)
            return item
        }
        let stale = ask(raisedAt: Date().timeIntervalSince1970 - 3600)
        let live = ReviewAskDecision()
        await live.load(item: stale, api: api, viewFreshAt: Date())
        XCTAssertEqual(live.userInput?.requestId, "request-1")
        await LocalStore.shared.flushCache()
        ReviewMessageProtocol.state.offline = true
        await live.load(item: stale, api: api, viewFreshAt: Date())
        XCTAssertEqual(live.userInput?.requestId, "request-1")
        let saved = ReviewAskDecision()
        await saved.load(item: stale, api: api, viewFreshAt: Date())
        XCTAssertEqual(saved.userInput?.requestId, "request-1")
        let newer = ReviewAskDecision()
        await newer.load(item: ask(raisedAt: Date().timeIntervalSince1970 + 60), api: api, viewFreshAt: Date())
        XCTAssertEqual(newer.permission?.askId, "ask-window")
    }
    /// Risk: a view kept for hours offline still offers its ask after the turn moved on.
    func testWindowAskWaitsOnceTheViewIsAnHourOld() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        ReviewMessageProtocol.state.offline = true
        defer { clean(api) }
        var item = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        item.pendingAsk = ReviewAskState(isRunning: true, pendingPermissionAsk: .init(askId: "ask-window", title: "Run ls", detail: nil, options: [
            .init(optionId: "allow", label: "Allow", optionKind: "allow_once")]), pendingUserInput: nil)
        let now = Date()
        let old = ReviewAskDecision()
        await old.load(item: item, api: api, viewFreshAt: now.addingTimeInterval(-2 * 60 * 60), now: now)
        XCTAssertNil(old.permission)
        XCTAssertFalse(old.available)
        let recent = ReviewAskDecision()
        await recent.load(item: item, api: api, viewFreshAt: now.addingTimeInterval(-10 * 60), now: now)
        XCTAssertEqual(recent.permission?.askId, "ask-window")
        XCTAssertTrue(recent.available)
        await recent.load(item: item, api: api, viewFreshAt: now.addingTimeInterval(-10 * 60), now: now.addingTimeInterval(2 * 60 * 60))
        XCTAssertNil(recent.permission)
        XCTAssertFalse(recent.loaded)
        let shown = ReviewAskDecision()
        await shown.load(item: item, api: api, viewFreshAt: now, now: now)
        let allow = try XCTUnwrap(shown.permission?.options.first)
        XCTAssertFalse(shown.answerPermission(allow, askID: "ask-window", api: api, now: now.addingTimeInterval(2 * 60 * 60)))
        XCTAssertNil(shown.permission)
        XCTAssertFalse(shown.loaded)
        XCTAssertTrue(Outbox.shared.entries(LocalStore.server(api.baseURL), conversationID: "c").isEmpty, "Nothing was saved to send")
    }
    /// A key request waits outside the conversation read, so a card that treats a read with no
    /// ask as answered wrongly removes itself.
    func testReadWithNoAskLeavesTheCardWaiting() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        var item = ReviewItem(reviewItemType: "ask", title: "Chief", waitingSince: 5, conversationId: "c", ownerKind: "chief", ownerId: "chief")
        item.requestID = "request-2"
        let decision = ReviewAskDecision()
        await decision.load(item: item, api: api, viewFreshAt: Date())
        XCTAssertTrue(decision.foundNoAsk)
        XCTAssertFalse(decision.available)
        XCTAssertNil(decision.error)

        // A different question from the same conversation cannot supply this card.
        ReviewMessageProtocol.state.ask = true
        await decision.load(item: item, api: api, viewFreshAt: Date())
        XCTAssertTrue(decision.foundNoAsk)
        XCTAssertNil(decision.userInput)
        XCTAssertFalse(decision.available)
    }
    func testHistoricalConversationCannotSendAndKeepsExactID() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let decision = ReviewMessageDecision()
        await decision.load(item: item(current: false), api: api)
        XCTAssertTrue(decision.historical)
        XCTAssertEqual(decision.composer.voiceDraftID, "review-message:c")
        decision.composer.draft = "Keep historical draft"
        let sent = await decision.send()?.value ?? false
        XCTAssertFalse(sent)
        XCTAssertTrue(ReviewMessageProtocol.state.bodies.isEmpty)

        let probe = PhotoPreparationProbe()
        let active = ReviewMessageDecision(composer: ComposerDraft(imageWorkStarted: { probe.observe() }))
        await active.load(item: item(), api: api)
        active.composer.draft = "Keep the reply when this address changes"
        #if SWIFT_PACKAGE
        let fixture = Bundle.module.url(forResource: "photo", withExtension: "heic", subdirectory: "Fixtures")
        #else
        let fixture = Bundle(for: Self.self).url(forResource: "photo", withExtension: "heic")
        #endif
        active.composer.attachments = [.init(piece: "image", data: try Data(contentsOf: XCTUnwrap(fixture)).base64EncodedString(),
            mediaType: "image/heic", fileName: "Restored.heic")]
        let pending = try XCTUnwrap(active.send())
        await fulfillment(of: [probe.started], timeout: 3)
        defer { probe.release() }
        XCTAssertTrue(active.busy)
        XCTAssertTrue(active.composer.sending)
        XCTAssertNil(active.send(), "The first tap owns the shared action during preparation")
        active.updateAddressCurrent(false)
        probe.release()
        let acceptedAfterAddressChange = await pending.value
        XCTAssertFalse(acceptedAfterAddressChange)
        XCTAssertTrue(ReviewMessageProtocol.state.bodies.isEmpty)
        XCTAssertNil(active.attemptID)
        XCTAssertEqual(active.composer.draft, "Keep the reply when this address changes")
        XCTAssertEqual(active.composer.attachments.count, 1)
    }
    func testReplacementUpdatesAuthorityWithoutChangingDisplayedRunOrDraft() async throws {
        let api = makeAPI()
        ReviewMessageProtocol.state.reset()
        defer { clean(api) }
        let decision = ReviewMessageDecision()
        await decision.load(item: item(), api: api)
        decision.composer.draft = "Keep this old-conversation draft"
        decision.composer.attachments = [.init(piece: "file", data: "YWJj", mediaType: "text/plain", fileName: "note.txt")]
        let reads = ReviewMessageProtocol.state.unreadReads
        ReviewMessageProtocol.state.newMessage = true
        decision.updateAddressCurrent(false)
        XCTAssertTrue(decision.historical)
        XCTAssertTrue(decision.isCurrent(for: item(current: false)), "Replacement does not invalidate the displayed unread run")
        XCTAssertEqual(decision.messages.count, 65)
        XCTAssertEqual(decision.through, 66)
        XCTAssertEqual(ReviewMessageProtocol.state.unreadReads, reads)
        XCTAssertEqual(decision.composer.voiceDraftID, "review-message:c")
        XCTAssertEqual(decision.composer.draft, "Keep this old-conversation draft")
        XCTAssertEqual(decision.composer.attachments.first?.fileName, "note.txt")
        let sent = await decision.send()?.value ?? false
        XCTAssertFalse(sent)
        XCTAssertTrue(ReviewMessageProtocol.state.bodies.isEmpty)
        decision.present(through: decision.through)
        let marked = await decision.markRead(through: decision.markReadThrough)
        XCTAssertTrue(marked, "Mark read is saved and counts at once")
        await Outbox.shared.drain(api: api)
        XCTAssertEqual(ReviewMessageProtocol.state.bodies.last?["through_sequence"] as? Int, 66)
    }
    private func item(current: Bool = true) -> ReviewItem { .init(reviewItemType: "message", title: "Chief", waitingSince: 1, conversationId: "c", ownerKind: "chief", ownerId: "chief", ownerReadThroughSequence: 1, addressCurrent: current) }
    private func message(_ sequences: [Int]) -> [ReviewItem] {
        sequences.map { sequence in
            var message = item()
            message.cardIdentity = "message:c:\(sequence)"
            message.latestOwnerMessageSequence = sequence
            message.hasOlderMessage = sequence != sequences.first
            return message
        }
    }
    private func makeAPI() -> APIClient {
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [ReviewMessageProtocol.self]
        return APIClient(baseURL: URL(string: "https://review-\(UUID().uuidString.lowercased()).invalid")!, session: URLSession(configuration: config))
    }
    /// An explicit drain can return while the wake from enqueue already owns delivery.
    private func waitForReply(_ decision: ReviewMessageDecision, state: PendingWork.State, api: APIClient,
                              file: StaticString = #filePath, line: UInt = #line) async throws {
        let deadline = ContinuousClock.now + .seconds(3)
        while ContinuousClock.now < deadline {
            decision.refreshAttempt()
            if decision.attempt?.state == state { return }
            await Outbox.shared.drain(api: api)
            try await Task.sleep(for: .milliseconds(10))
        }
        XCTAssertEqual(decision.attempt?.state, state, file: file, line: line)
    }
    private func clean(_ api: APIClient) {
        let server = LocalStore.server(api.baseURL)
        for kind in ["outbox", "draft", "attachments", "cache"] {
            for record in (try? LocalStore.shared.records(server: server, kind: kind)) ?? [] {
                if let id = record.key.components(separatedBy: "\u{1f}").last { try? LocalStore.shared.remove(server: server, kind: kind, id: id) }
            }
        }
    }
}

final class ReviewMessageState: @unchecked Sendable {
    private let lock = NSLock()
    private var _bodies: [[String: Any]] = []
    private var stubUploads = StubUploads()
    var uploads: StubUploads { lock.withLock { stubUploads } }
    private var _refuse = false
    private var _newMessage = false
    private var _loseResponse = false
    private var _readMark = 1
    private var _readStatus = 200
    var readMark: Int { get { lock.withLock { _readMark } } set { lock.withLock { _readMark = newValue } } }
    var readStatus: Int { get { lock.withLock { _readStatus } } set { lock.withLock { _readStatus = newValue } } }
    private var _unreadReads = 0
    private var _postStatus = 200
    private var _garble = false
    private var _readFailure: URLError.Code?
    private var _ask = false
    private var heldRead: ReviewRequestGate?
    private var heldSend: ReviewRequestGate?
    func hold(read: ReviewRequestGate? = nil, send: ReviewRequestGate? = nil) {
        lock.withLock { heldRead = read; heldSend = send }
    }
    func takeGate(for request: URLRequest) -> ReviewRequestGate? {
        lock.withLock {
            if request.url?.path.hasSuffix("/unread-messages") == true {
                defer { heldRead = nil }
                return heldRead
            }
            if request.httpMethod == "POST" {
                defer { heldSend = nil }
                return heldSend
            }
            return nil
        }
    }
    var garble: Bool { get { lock.withLock { _garble } } set { lock.withLock { _garble = newValue } } }
    var offline: Bool { get { readFailure != nil } set { readFailure = newValue ? .notConnectedToInternet : nil } }
    var readFailure: URLError.Code? { get { lock.withLock { _readFailure } } set { lock.withLock { _readFailure = newValue } } }
    var ask: Bool { get { lock.withLock { _ask } } set { lock.withLock { _ask = newValue } } }
    var postStatus: Int { get { lock.withLock { _postStatus } } set { lock.withLock { _postStatus = newValue } } }
    func status(_ request: URLRequest) -> Int {
        lock.withLock {
            if request.url?.path.hasSuffix("/unread-messages") == true { return _readStatus }
            return request.url?.path.hasSuffix("/send") == true ? _postStatus : 200
        }
    }
    private var held: Set<String> = []
    var heldCount: Int { lock.withLock { held.count } }
    var loseResponse: Bool { get { lock.withLock { _loseResponse } } set { lock.withLock { _loseResponse = newValue } } }
    var bodies: [[String: Any]] { lock.withLock { _bodies } }
    var unreadReads: Int { lock.withLock { _unreadReads } }
    var refuse: Bool { get { lock.withLock { _refuse } } set { lock.withLock { _refuse = newValue } } }
    var newMessage: Bool { get { lock.withLock { _newMessage } } set { lock.withLock { _newMessage = newValue } } }
    func reset() { lock.withLock { _bodies = []; stubUploads = StubUploads(); _refuse = false; _newMessage = false; _loseResponse = false; _unreadReads = 0; _readMark = 1; _readStatus = 200; _postStatus = 200; held = []; _garble = false; _readFailure = nil; _ask = false; heldRead = nil; heldSend = nil } }
    func response(_ request: URLRequest) throws -> Data {
        try lock.withLock {
            let path = request.url!.path
            if let answer = try stubUploads.answer(request) { return answer }
            if let _readFailure, request.httpMethod != "POST" { throw URLError(_readFailure) }
            if request.httpMethod == "POST" {
                var data = request.httpBody ?? Data()
                if let stream = request.httpBodyStream {
                    stream.open(); defer { stream.close() }
                    var buffer = [UInt8](repeating: 0, count: 4096)
                    while stream.hasBytesAvailable { let n = stream.read(&buffer, maxLength: buffer.count); if n <= 0 { break }; data.append(buffer, count: n) }
                }
                let body = try JSONSerialization.jsonObject(with: data) as! [String: Any]
                _bodies.append(body)
                if _postStatus == 422 { return Data(#"{"detail":"unsupported or invalid conversation image"}"#.utf8) }
                if !_refuse, let id = body["sender_message_id"] as? String { held.insert(id) }
                if _loseResponse { _loseResponse = false; throw URLError(.networkConnectionLost) }
                if _garble, body["sender_message_id"] != nil { _garble = false; return Data("not json".utf8) }
                return Data((_refuse ? #"{"conversation_id":"c","fate":"refused"}"# : #"{"conversation_id":"c","fate":"queued","owner_read_through_sequence":66}"#).utf8)
            }
            if path.hasSuffix("/receipts") { return Data(#"{"receipts":[]}"#.utf8) }
            if path.hasSuffix("/unread-messages") {
                _unreadReads += 1
                guard request.url?.query == nil else { throw URLError(.badURL) }
                if _readStatus != 200 { return Data(#"{"detail":"Read failed"}"#.utf8) }
                var messages: [[String: Any]] = []
                for sequence in 1...(_newMessage ? 67 : 66) where sequence > _readMark {
                    if sequence == 2 {
                        messages.append(["sequence": sequence, "content": [["piece": "text", "text": "First"],
                            ["piece": "file", "stored_file_id": "file-1", "file_name": "note.txt"]]])
                    } else {
                        messages.append(["sequence": sequence, "text": "Message \(sequence)"])
                    }
                }
                return try JSONSerialization.data(withJSONObject: ["owner_read_through_sequence": _readMark, "messages": messages])
            }
            if _ask, path.hasSuffix("/conversations/c") || path.hasSuffix("/conversations/spoken") {
                return try JSONSerialization.data(withJSONObject: ["is_running": true, "pending_permission_ask": NSNull(), "pending_user_input": [
                    "request_id": "request-1", "questions": [["question_id": "colour", "header": "", "question": "Which colour?",
                    "options": [["label": "Blue", "description": "Calm"], ["label": "Red", "description": "Loud"]], "multi_select": false, "allow_other": path.hasSuffix("/spoken")]]]])
            }
            return try JSONSerialization.data(withJSONObject: ["backend_key": "codex", "is_running": false, "held_prompts": held.map { ["held_prompt_id": $0, "sender_message_id": $0, "text": "Queued once"] }, "owner_read_through_sequence": 1, "latest_sequence": 90])
        }
    }
}
final class ReviewRequestGate: Sendable {
    let started: XCTestExpectation
    let release = DispatchSemaphore(value: 0)
    init(_ name: String) { started = XCTestExpectation(description: "held \(name) started") }
}

final class ReviewMessageProtocol: URLProtocol, @unchecked Sendable {
    static let state = ReviewMessageState()
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.hasPrefix("review-") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if let gate = Self.state.takeGate(for: request) {
            gate.started.fulfill()
            DispatchQueue.global().async {
                _ = gate.release.wait(timeout: .now() + 10)
                self.respond()
            }
        } else { respond() }
    }
    private func respond() {
        do {
            let data = try Self.state.response(request)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: Self.state.status(request), httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data); client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}
