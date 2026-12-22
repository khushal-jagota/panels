import Foundation
import XCTest
@testable import Panels

/// Unsent offline skips and server-driven passes on iOS.
/// Accepted skips are evaluated on the server (`GET /api/review/queue`); the phone only persists
/// unsent skips until `POST /api/review-skips` accepts them or names one that it cannot read.
final class ReviewSkipsTests: XCTestCase {
    private let proposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 1)
    private func message(_ conversation: String, owner: String = "a", since: Double = 2, latest: Int?, skipped: Bool = false) -> ReviewItem {
        var item = ReviewItem(reviewItemType: "message", title: "A", waitingSince: since, conversationId: conversation, ownerKind: "ticket", ownerId: owner, serverSkipped: skipped)
        item.latestOwnerMessageSequence = latest
        return item
    }
    private func ask(_ conversation: String, since: Double) -> ReviewItem {
        ReviewItem(reviewItemType: "ask", title: "M", waitingSince: since, conversationId: conversation, ownerKind: "manager", ownerId: "m")
    }
    private let ticketA = RecordKey(kind: "ticket", id: "a")

    /// Distinct risk: an unsent offline skip hides only the exact server-stamped mark it skipped,
    /// and stops hiding as soon as a newer proposal, message, or ask arrives.
    func testPendingSkipCoversOnlyCurrentMarkAndEndsOnNewerWork() {
        let read = message("a-c", latest: 5)
        var list = ReviewSkipList().skipping(proposal, at: 1, whole: false).skipping(read, at: 2, whole: true)
        XCTAssertTrue(list.isSkipped(proposal))
        XCTAssertTrue(list.isSkipped(read))
        let revised = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 2)
        XCTAssertFalse(list.isSkipped(revised))
        XCTAssertFalse(list.isSkipped(message("a-c", latest: 6)))
        XCTAssertFalse(list.isSkipped(message("a-other", latest: 1)))
        XCTAssertTrue(list.isSkipped(proposal))
        XCTAssertTrue(list.isSkipped(message("a-c", latest: 4)))
        list = list.skipping(message("a-n", latest: nil), at: 3, whole: true)
        XCTAssertTrue(list.isSkipped(message("a-n", latest: nil)))
        XCTAssertFalse(list.isSkipped(message("a-n", latest: 1)))
        let asked = ReviewSkipList().skipping(ask("m-c", since: 10), at: 1, whole: true)
        XCTAssertTrue(asked.isSkipped(ask("m-c", since: 10)))
        XCTAssertFalse(asked.isSkipped(ask("m-c", since: 11)))
        // Wire round-trip preserves underscore conversation keys and millisecond timestamps.
        let underscored = ReviewSkipList().skipping(message("conv_worker_1", latest: 7), at: 12, whole: true)
        let decoded = try? JSONDecoder().decode(ReviewSkipList.self, from: JSONEncoder().encode(underscored))
        XCTAssertEqual(decoded, underscored)
        // Cap retains the newest entries.
        var many = ReviewSkipList()
        for index in 0..<4 { many = many.skipping(message("c\(index)", owner: "t\(index)", latest: 1), at: Double(index), whole: true) }
        XCTAssertEqual(Set(many.limited(to: 2).keys.map(\.id)), ["t2", "t3"])
    }

    /// Distinct risk: an offline skip is lost across a relaunch, a server restart, a failed save or
    /// a failure that is not about it, or one unreadable skip is retried forever.
    @MainActor func testOfflineSkipsSurviveRelaunchTakeOverAndFailuresAndEndOnlyWhenNamed() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let local = LocalStore(url: directory.appendingPathComponent("skips.store"))
        let server = Saved()
        server.offline = true
        let send: ReviewSkipStore.Send = { try await server.accept($0) }

        func store(_ name: ReviewSkipStore.Name, server: String = "https://one") -> ReviewSkipStore {
            ReviewSkipStore.local(name, server: server, in: local, send: send)
        }
        func saved(_ name: ReviewSkipStore.Name) throws -> LocalRecord? {
            try local.record(server: "https://one", kind: name.kind, id: name.id)
        }
        let first = ReviewSkipStore.Name.installation("install-1"), second = ReviewSkipStore.Name.installation("install-2")
        let home = ReviewSkipStore.Name.scope("home")

        let skips = store(first)
        let chief = message("chief", owner: "x", latest: 1)
        skips.enqueue(proposal, at: 1, whole: false)
        skips.enqueue(chief, at: 2, whole: true)
        XCTAssertEqual(store(first).pendingList.keys, [ticketA, chief.historyKey], "Kept through a relaunch")
        XCTAssertTrue(store(.scope("home"), server: "https://two").pendingList.isEmpty, "Another address stays isolated")
        let offline = await skips.sendPending()
        XCTAssertFalse(offline)

        // The home restarts twice, and then it sends its lasting name.
        let revised = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 2)
        let restarted = store(second)
        XCTAssertTrue(restarted.pendingList.isEmpty, "Without a lasting name, a restart is another server")
        restarted.enqueue(revised, at: 3, whole: false)

        // The save under the lasting name fails first, so the old records stay.
        let encodedFirst = try XCTUnwrap(try saved(first)?.payload)
        var records: [ReviewSkipStore.Name: Data] = [first: encodedFirst]
        var full = true
        let unsaved = ReviewSkipStore(home, load: { records[$0] }, save: { name, data in
            if full, data != nil { return false }
            records[name] = data
            return true
        }, savedInstallations: { ["install-1"] }, send: send)
        XCTAssertEqual(unsaved.pendingList.keys, [ticketA, chief.historyKey])
        XCTAssertEqual(records, [first: encodedFirst])
        full = false
        unsaved.enqueue(revised, at: 3, whole: false)
        XCTAssertEqual(Set(records.keys), [home])

        // A record that cannot be read is not written over, and nothing is cleaned.
        records = [first: encodedFirst, home: encodedFirst]
        for unreadable in [home, first] {
            let blind = ReviewSkipStore(home, load: { name in
                if name == unreadable { throw CocoaError(.fileReadUnknown) }
                return records[name]
            }, save: { name, data in records[name] = data; return true }, savedInstallations: { ["install-1"] },
               forgetAbandoned: { _ in XCTFail("Cleaned after a failed read") }, send: send)
            XCTAssertEqual(blind.pendingList.isEmpty, unreadable == home)
            XCTAssertEqual(records, [first: encodedFirst, home: encodedFirst])
        }

        // Another home's lasting name on this address is not an old name.
        let other = ReviewSkipStore.Name.scope("other")
        try local.put(server: "https://one", kind: other.kind, id: other.id, data: encodedFirst)
        let named = store(home)
        XCTAssertEqual(named.pendingList.keys, [ticketA, chief.historyKey])
        XCTAssertTrue(named.pendingList.isSkipped(revised), "Two skips of one card become one")
        XCTAssertEqual(named.pendingList.entries[ticketA]?.at, 3)
        XCTAssertEqual(named.pendingList.entries[chief.historyKey]?.at, 2)
        XCTAssertNil(try saved(first))
        XCTAssertNil(try saved(second))
        XCTAssertNotNil(try saved(other))

        // An ended sign-in, a proxy's answer, and a number outside the batch keep every skip.
        server.offline = false
        let failures: [any Error] = [APIError(status: 401, message: "Sign in"), APIError(status: 400, message: "Server returned HTTP 400."),
                                     APIError(status: 404, message: "Not found"), ReviewSkipRefusal(index: 2), ReviewSkipRefusal(index: -1)]
        for failure in failures {
            server.failure = failure
            let failed = await named.sendPending()
            XCTAssertFalse(failed)
            XCTAssertEqual(store(home).pendingList.keys, [ticketA, chief.historyKey])
        }
        XCTAssertEqual(APIClient.reviewSkipRefusal(status: 400, data: Data(#"{"error":{"code":"validation","message":"invalid skip","detail":{"index":1}}}"#.utf8)), ReviewSkipRefusal(index: 1))
        XCTAssertNil(APIClient.reviewSkipRefusal(status: 400, data: Data(#"{"error":{"code":"validation","message":"invalid","detail":{}}}"#.utf8)))
        XCTAssertNil(APIClient.reviewSkipRefusal(status: 502, data: Data("<html></html>".utf8)))

        // The owner skips the named card again while the batch is out: nothing ends, and the sending stops.
        server.failure = nil
        server.unreadable = chief.historyKey
        server.whileOut = { named.enqueue(chief, at: 5, whole: true) }
        let renewed = await named.sendPending()
        XCTAssertFalse(renewed)
        XCTAssertEqual(named.pendingList.keys, [ticketA, chief.historyKey])

        // Now the named skip ends, the other goes, and a skip made while the batch is out follows.
        let reply = message("a-c", latest: 5)
        server.whileOut = { named.enqueue(reply, at: 6, whole: true) }
        let online = await named.sendPending()
        XCTAssertTrue(online)
        XCTAssertEqual(server.received.keys, [ticketA])
        XCTAssertTrue(server.received.isSkipped(revised))
        XCTAssertTrue(server.received.isSkipped(reply))
        XCTAssertTrue(named.pendingList.isEmpty)
        XCTAssertNil(try saved(home), "Cleared once accepted")
        XCTAssertTrue(store(home).pendingList.isEmpty)

        // The home gets its lasting name while a batch is out. The batch is accepted, or it fails.
        server.unreadable = nil
        for fails in [false, true] {
            records = [:]
            server.accepted = 0
            server.received = ReviewSkipList()
            full = true
            let moving = ReviewSkipStore(first, load: { records[$0] }, save: { name, data in
                if full, name == home, data != nil { return false }
                records[name] = data
                return true
            }, savedInstallations: { records.keys.filter { $0.kind == ReviewSkipStore.installationKind }.map(\.id) }, send: send)
            moving.enqueue(proposal, at: 1, whole: false)
            server.whileOut = {
                moving.open(home)
                full = false
                if fails { throw URLError(.timedOut) }
            }
            let moved = await moving.sendPending()
            XCTAssertTrue(moved)
            XCTAssertEqual(server.received.keys, [ticketA])
            XCTAssertEqual(server.accepted, 1, "Accepted once")
            XCTAssertTrue(moving.pendingList.isEmpty)
            XCTAssertEqual(records, [:], "The old record does not come back")
        }

        // The home steps back to a release without a lasting name, and then it returns.
        let stepping = store(home)
        stepping.enqueue(chief, at: 7, whole: true)
        stepping.open(second)
        XCTAssertTrue(stepping.pendingList.isEmpty)
        stepping.enqueue(proposal, at: 8, whole: false)
        XCTAssertEqual(try saved(home).map { try JSONDecoder().decode(ReviewSkipList.self, from: $0.payload).keys }, [chief.historyKey])
        stepping.open(home)
        server.received = ReviewSkipList()
        let returned = await stepping.sendPending()
        XCTAssertTrue(returned)
        XCTAssertEqual(server.received.keys, [ticketA, chief.historyKey])
        XCTAssertNil(try saved(home))
        XCTAssertNil(try saved(second))
    }

    @MainActor func testReturningToServerKeepsSkipMadeDuringEarlierSend() async throws {
        let address = URL(string: "https://review-\(UUID().uuidString.lowercased()).invalid")!
        let other = URL(string: "https://review-other.invalid")!
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [ReviewMessageProtocol.self]
        let app = AppStore(baseURL: address, session: URLSession(configuration: config))
        let server = LocalStore.server(address)
        let name = ReviewSkipStore.Name.scope("home")
        defer { try? LocalStore.shared.remove(server: server, kind: name.kind, id: name.id) }
        let stub = ReviewMessageProtocol.state
        stub.reset()
        let first = ReviewSkipStore.shared(app, name)
        first.enqueue(proposal, at: 1, whole: true)
        let delivery = ReviewRequestGate("skip")
        stub.hold(send: delivery)
        defer { delivery.release.signal() }
        let sending = Task { await first.sendPending() }
        await fulfillment(of: [delivery.started], timeout: 3)
        app.baseURL = other
        XCTAssertFalse(ReviewSkipStore.shared(app, name).pendingList.isSkipped(proposal))
        app.baseURL = address
        let later = message("other", owner: "b", latest: 7)
        ReviewSkipStore.shared(app, name).enqueue(later, at: 2, whole: true)
        // The first batch can finish, but the next must not go to the other server.
        app.baseURL = other
        delivery.release.signal()
        let sent = await sending.value
        XCTAssertTrue(sent)
        XCTAssertEqual(stub.bodies.count, 1)
        let restarted = AppStore(baseURL: address)
        let reopened = ReviewSkipStore.shared(restarted, name)
        XCTAssertFalse(reopened.pendingList.isSkipped(proposal))
        XCTAssertTrue(reopened.pendingList.isSkipped(later))
    }

    // MARK: Session integration with server-owned queue

    @MainActor private final class Saved {
        var records: [ReviewSkipStore.Name: Data] = [:]
        var received = ReviewSkipList()
        var offline = false
        var failure: (any Error)?
        var unreadable: RecordKey?
        var whileOut: (@MainActor () throws -> Void)?
        var accepted = 0
        func accept(_ sent: ReviewSkipList) async throws {
            if offline { throw URLError(.notConnectedToInternet) }
            if let failure { throw failure }
            if let run = whileOut { whileOut = nil; try run() }
            if let index = sent.keys.firstIndex(where: { $0 == unreadable }) { throw ReviewSkipRefusal(index: index) }
            accepted += 1
            received = received.merging(sent)
        }
    }

    @MainActor private func makeSession(_ saved: Saved) -> ReviewSession {
        ReviewSession(skipStores: { _, name in
            ReviewSkipStore(name, load: { saved.records[$0] }, save: { name, data in
                saved.records[name] = data
                return true
            }, savedInstallations: { saved.records.keys.filter { $0.kind == ReviewSkipStore.installationKind }.map(\.id) }, send: { try await saved.accept($0) })
        })
    }

    @MainActor private func review(_ items: [ReviewItem], installation: String = "install", scope: String? = nil) -> ReviewResponse {
        ReviewResponse(items: items, installationId: installation, scope: scope, current: true, entryTotal: Set(items.map(\.historyKey)).count)
    }

    /// Distinct risk: a message that arrives while its card is open is skipped unseen. The card
    /// shows the run it read, and the queue's mark already holds the newer message.
    @MainActor func testSkipCoversOnlyTheMessagesTheCardShowed() {
        let saved = Saved()
        saved.offline = true
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let session = makeSession(saved)
        let shown = message("a-c", latest: 3)
        session.update(review: review([shown]), store: app, savedWork: ReviewSavedWork(), session: 1, connected: true)
        session.startPass(.new)
        session.messageDecisions.decision(for: shown, savedWork: ReviewSavedWork()).present(through: 3)
        let arrived = message("a-c", latest: 4)
        session.update(review: review([arrived]), store: app, savedWork: ReviewSavedWork(), session: 1, connected: true)
        XCTAssertEqual(session.shown?.id, shown.id)

        session.skip(shown, store: app)
        let mark = session.queue.pendingSkips.entries[shown.historyKey]?.marks.messages["a-c"] ?? nil
        XCTAssertEqual(mark, 3)
        XCTAssertFalse(session.queue.pendingSkips.isSkipped(arrived))
    }

    /// Recovery from an unavailable queue must update the summary without starting a pass.
    @MainActor func testReviewSummaryStaysUntilAnExplicitPassStarts() {
        let saved = Saved()
        let skippedProposal = ReviewItem(reviewItemType: "proposal", ticketId: "a", field: "plan", title: "A", waitingSince: 1, proposalID: 1, serverSkipped: true)
        let chief = message("chief", owner: "x", since: 3, latest: 1, skipped: false)
        let session = makeSession(saved)
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)

        session.update(review: nil, unavailable: true, store: app, savedWork: ReviewSavedWork(), session: 1, connected: true)
        XCTAssertTrue(session.unavailable)
        XCTAssertFalse(session.loaded)
        XCTAssertNil(session.shown)

        session.update(review: review([skippedProposal, chief]), store: app, savedWork: ReviewSavedWork(), session: 1, connected: true)
        XCTAssertNil(session.shown)
        XCTAssertEqual(session.summary.passes, [.new, .skipped])
        session.startPass(.new)
        XCTAssertEqual(session.shown?.id, chief.id)

        session.showSummary()
        XCTAssertNil(session.shown)
        session.startPass(.skipped)
        XCTAssertEqual(session.shown?.id, skippedProposal.id)

        session.showSummary()
        session.update(review: review([]), store: app, savedWork: ReviewSavedWork(), session: 1, connected: true)
        XCTAssertNil(session.shown)
        XCTAssertEqual(session.summary.headline, "All clear.")
    }

    /// Distinct risk: an offline skip does not hide the card across a relaunch a server
    /// restart closes the pass, or another server gets the old one's pass state.
    @MainActor func testOfflineSkipSplitsPassesAcrossRelaunchAndOnlyAnotherServerResetsState() {
        let saved = Saved()
        saved.offline = true
        let chief = message("chief", owner: "x", since: 3, latest: 1)
        let items = [proposal, chief]
        let app = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)

        let first = makeSession(saved)
        first.update(review: review(items), store: app, savedWork: ReviewSavedWork(), session: 0, connected: false)
        first.startPass(.new)
        XCTAssertEqual(first.shown?.id, proposal.id)
        first.skip(proposal, store: app)
        XCTAssertEqual(first.shown?.id, chief.id)

        // Relaunch while still offline: unsent skip still splits new and skipped passes cleanly.
        let relaunched = makeSession(saved)
        relaunched.update(review: review(items), store: app, savedWork: ReviewSavedWork(), session: 0, connected: false)
        XCTAssertEqual(relaunched.summary, ReviewSummary(newCount: 1, skippedCount: 1))
        relaunched.startPass(.new)
        XCTAssertEqual(relaunched.shown?.id, chief.id)
        relaunched.startPass(.skipped)
        XCTAssertEqual(relaunched.shown?.id, proposal.id)

        // The home restarts and sends its lasting name, and then it restarts again. The pass stays open.
        for installation in ["install-2", "install-3"] {
            relaunched.update(review: review(items, installation: installation, scope: "home"), store: app, savedWork: ReviewSavedWork(), session: 0, connected: false)
            XCTAssertEqual(relaunched.shown?.id, proposal.id)
            XCTAssertEqual(relaunched.pass, .skipped)
            XCTAssertEqual(relaunched.summary, ReviewSummary(newCount: 1, skippedCount: 1))
        }

        // Another home answers, and later a home without a lasting name: Review starts over from its summary.
        for scope in ["other", nil] {
            relaunched.startPass(.new)
            relaunched.update(review: review(items, installation: "install-4", scope: scope), store: app, savedWork: ReviewSavedWork(), session: 0, connected: false)
            XCTAssertNil(relaunched.shown)
            XCTAssertTrue(relaunched.queue.summary)
            XCTAssertEqual(relaunched.pass, .new)
            XCTAssertEqual(relaunched.summary, ReviewSummary(newCount: 2, skippedCount: 0))
        }
    }
}
