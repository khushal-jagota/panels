import XCTest
import os
@testable import Panels

/// Archive, restore and delete of a Manager against an in-process server. The rules are in
/// docs/managers.md, and the words are those of web/src/components/ManagerRetirementDialog.svelte.
@MainActor final class ManagerRetirementTests: XCTestCase {
    private var home: ManagerHome { ManagerHomeProtocol.home }
    private var api: APIClient!

    override func setUp() async throws {
        ManagerHomeProtocol.home.state.withLock { $0 = ManagerHome.State() }
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ManagerHomeProtocol.self]
        api = APIClient(baseURL: URL(string: "https://managers.invalid")!, session: URLSession(configuration: configuration))
    }
    private func model(_ action: ManagerRetirement) -> ManagerRetirementModel {
        ManagerRetirementModel(action, managerID: "garden", client: api, pause: {})
    }

    func testChangedTicketsShowTheNewNumbersAndOnlyANewPressSendsTheNewCode() async throws {
        let model = model(.delete)
        await model.open()
        XCTAssertEqual(model.facts?.total, 3)
        XCTAssertEqual(model.facts?.others.map(\.id), ["orchard"], "Not itself, and no settled Manager")
        model.deletesTickets = true
        XCTAssertEqual(model.confirmTitle, "Delete Manager and 3 Tickets")

        home.state.withLock { $0.open = 3; $0.code = "code-2" }
        await model.submit()
        XCTAssertEqual(model.phase, .question)
        XCTAssertEqual(model.refusal, ManagerHome.changed)
        XCTAssertEqual(model.confirmTitle, "Delete Manager and 4 Tickets")
        XCTAssertEqual(home.writes, ["DELETE /api/managers/garden?delete_tickets=true&confirmation=code-1"])

        async let first: Void = model.submit()
        async let second: Void = model.submit()
        _ = await (first, second)
        XCTAssertEqual(model.phase, .finished(.init(deleted: true, ticketIDs: ["t1"])))
        XCTAssertEqual(home.writes.count, 2, "Two quick presses send one request")
        XCTAssertEqual(home.writes.last, "DELETE /api/managers/garden?delete_tickets=true&confirmation=code-2")
    }

    func testALostDeleteIsOnlyReadUntilTheManagerIsGone() async throws {
        for answer in [ManagerHome.Answer.dropped, .proxy] {
            home.state.withLock { $0 = ManagerHome.State(); $0.answer = answer }
            let model = model(.delete)
            await model.open()
            await model.submit()
            XCTAssertEqual(model.phase, .unknown, "A Manager that is still there does not prove a failure")
            XCTAssertNil(model.refusal)
            await model.checkAgain()
            XCTAssertEqual(model.phase, .unknown)
            await model.submit()
            home.state.withLock { $0.offline = true }
            await model.checkAgain()
            XCTAssertEqual(model.phase, .unknown, "No answer is no proof")
            home.state.withLock { $0.offline = false; $0.exists = false }
            await model.checkAgain()
            XCTAssertEqual(model.phase, .finished(.init(deleted: true)), "Its Tickets moved, so their pages stay")
            XCTAssertEqual(home.writes, ["DELETE /api/managers/garden?tickets_to=chief"], "One press, one delete")
        }
    }

    func testALostDeleteOfTheTicketsAlsoClosesTheirPages() async throws {
        home.state.withLock { $0.answer = .droppedButDone; $0.ticketsGo = true }
        let model = model(.delete)
        await model.open()
        model.deletesTickets = true
        await model.submit()
        XCTAssertEqual(model.phase, .finished(.init(deleted: true, ticketIDs: ["t1", "t2", "t3"])))
    }

    func testAManagerThatWentBeforeTheQuestionLeavesWhenTheSheetCloses() async throws {
        home.state.withLock { $0.exists = false }
        var outcomes: [ManagerRetirementModel.Outcome] = []
        let model = ManagerRetirementModel(.delete, managerID: "garden", client: api, finish: { outcomes.append($0) })
        await model.open()
        XCTAssertEqual(model.phase, .gone)
        XCTAssertEqual(outcomes, [], "The sheet stays, with its text")
        model.left()
        XCTAssertEqual(outcomes, [.init(deleted: true)])
    }

    func testAnErrorShowsOnlyAfterTheManagerWasReadAgain() async throws {
        // The answer is an error, but the Manager went. Another device can have deleted it.
        home.state.withLock { $0.answer = .refusedButDone }
        var model = model(.delete)
        await model.open()
        await model.submit()
        XCTAssertEqual(model.phase, .finished(.init(deleted: true)))

        // A delete that still runs ends while the new question waits for its numbers.
        home.state.withLock { $0 = ManagerHome.State(); $0.goesDuringPreview = true }
        model = self.model(.delete)
        await model.open()
        XCTAssertEqual(model.phase, .gone)

        // The error arrives, and then the connection drops before the read.
        home.state.withLock { $0 = ManagerHome.State(); $0.answer = .refusedThenOffline }
        model = self.model(.delete)
        await model.open()
        await model.submit()
        XCTAssertEqual(model.phase, .unknown)
        XCTAssertNil(model.refusal)
    }

    func testArchiveSendsItsHolderAndFinishesOnAReadAfterALostAnswer() async throws {
        home.state.withLock { $0.answer = .droppedButDone }
        let model = model(.archive)
        await model.open()
        model.move(to: "orchard")
        await model.submit()
        XCTAssertEqual(model.phase, .finished(.init(deleted: false)))
        XCTAssertEqual(home.writes, [#"POST /api/managers/garden/archive {"tickets_to":"orchard"}"#])
    }

    func testRestoreFailsOnlyWhenTheManagerIsStillArchived() async throws {
        home.state.withLock { $0.archived = true; $0.answer = .refused }
        let refused = await api.restoreManager("garden")
        XCTAssertEqual(refused, ManagerHome.no)
        home.state.withLock { $0.answer = .droppedButDone }
        let restored = await api.restoreManager("garden")
        XCTAssertNil(restored)
        XCTAssertEqual(home.writes, ["POST /api/managers/garden/restore", "POST /api/managers/garden/restore"])
    }

    func testWordsFollowTheWebForOneManyAndNone() {
        func facts(_ open: Int, _ done: Int, blocks: [String] = []) -> ManagerRetirementFacts {
            .init(title: "Garden [beds](https://x.invalid)", archived: false, open: open, done: done, others: [], blocks: blocks, confirmation: nil)
        }
        typealias Words = ManagerRetirementWords
        XCTAssertEqual(Words.question(.delete, facts(0, 0)), "Delete “Garden beds”?")
        XCTAssertEqual(Words.explanation(.archive, facts(1, 0)), "It stops and leaves the sidebar. Its chat, page and files stay. You can restore it from Settings.")
        XCTAssertEqual(Words.explanation(.archive, facts(1, 1)), "It stops and leaves the sidebar. Its chat, page, files and 1 done Ticket stay. You can restore it from Settings.")
        XCTAssertEqual([facts(2, 1), facts(1, 0), facts(0, 2)].map(Words.count), ["It has 2 open and 1 done Tickets.", "It has 1 open Ticket.", "It has 2 done Tickets."])
        XCTAssertEqual(Words.unblocks(facts(1, 0, blocks: ["A", "B", "C", "D", "E"])),
                       "This removes a block on “A”, “B”, “C” and 2 more. Work can start if all other checks pass.")
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "Europe/London")!
        let day = Date(timeIntervalSince1970: 1_783_180_800) // 4 July 2026, 17:00 in London
        func archived(_ now: Date, _ done: Int) -> String {
            Words.archived(day.timeIntervalSince1970, done: done, now: now, calendar: calendar, locale: Locale(identifier: "en_GB"))
        }
        XCTAssertEqual(archived(day, 1), "Archived 4 July · 1 done Ticket")
        XCTAssertEqual(archived(day.addingTimeInterval(300 * 86400), 0), "Archived 4 July 2026")
    }

    func testPagesOfADeletedManagerAndItsTicketsLeaveEveryPath() {
        let deleted = DeletedManager(id: "garden", ticketIDs: ["t1"])
        let file = ArtifactOwner(kind: .manager, id: "garden")
        XCTAssertEqual(AppRoute.path([.ticket("other"), .orchestrator("garden"), .ticket("other")], without: deleted), [.ticket("other")])
        XCTAssertEqual(AppRoute.path([.ticket("t1")], without: deleted), [])
        XCTAssertEqual(AppRoute.path([.usage, .artifact(owner: file, path: "a", title: "A", dock: .conversation(.chief))], without: deleted), [.usage])
        XCTAssertEqual(AppRoute.path([.settingsPage(.archived), .orchestrator("orchard")], without: deleted), [.settingsPage(.archived), .orchestrator("orchard")])
    }
}

private final class ManagerHome: Sendable {
    static let changed = "The Manager's Tickets changed, so nothing was deleted. Check the new numbers and try again."
    static let no = "The Manager could not be changed."
    enum Answer {
        case works, refused, refusedButDone, refusedThenOffline
        /// The connection ends without an answer.
        case dropped, droppedButDone
        /// Something in front of the home answers in its place.
        case proxy
    }
    struct State {
        var exists = true, archived = false, offline = false
        /// A delete from elsewhere ends while the preview waits for it.
        var goesDuringPreview = false
        /// The delete takes the Tickets with it. Otherwise they moved.
        var ticketsGo = false
        var open = 2, done = 1
        var code = "code-1"
        var answer = Answer.works
        var writes: [String] = []
    }
    let state = OSAllocatedUnfairLock(initialState: State())
    var writes: [String] { state.withLock { $0.writes } }

    func answer(_ method: String, _ url: URL, body: Data?) throws -> (Int, Any) {
        try state.withLockUnchecked { state in
            if state.offline { throw URLError(.notConnectedToInternet) }
            let parts = URLComponents(url: url, resolvingAgainstBaseURL: false)!
            let query = Dictionary(uniqueKeysWithValues: (parts.queryItems ?? []).map { ($0.name, $0.value ?? "") })
            func error(_ status: Int, _ code: String, _ message: String) -> (Int, Any) {
                (status, ["error": ["code": code, "message": message, "detail": [String: String]()]])
            }
            if method == "GET" {
                if url.path == "/api/managers", query["id"] == nil {
                    return (200, ["managers": [["id": "garden", "title": "Garden beds", "settled": false],
                                               ["id": "orchard", "title": "Orchard", "settled": false],
                                               ["id": "shed", "title": "Tool shed", "settled": true]]])
                }
                if url.path == "/api/tickets" {
                    return state.ticketsGo && !state.exists ? error(404, "not_found", "ticket not found") : (200, ["id": query["id"] ?? ""])
                }
                guard state.exists else { return error(404, "not_found", "manager not found") }
                if url.path == "/api/managers/garden/deletion" {
                    if state.goesDuringPreview { state.exists = false; return error(404, "not_found", "manager not found") }
                    return (200, ["title": "Garden beds", "open": state.open, "done": state.done, "blocks": [["id": "b", "title": "Paint"]], "confirmation": state.code] as [String: Any])
                }
                if url.path == "/api/managers/garden/workspace" { return (200, ["tickets": ["t1", "t2", "t3"].map { ["id": $0] }]) }
                guard query["id"] == "garden", query["detail"] == "full" else { throw URLError(.badURL) }
                return (200, ["id": "garden", "title": "Garden beds", "archived_at": state.archived ? 1.0 as Any : NSNull(),
                              "ticket_needs": ["working": state.open, "done": state.done]] as [String: Any])
            }
            let target = url.path + (parts.percentEncodedQuery.map { "?" + $0 } ?? "")
            state.writes.append([method, target, body.map { String(decoding: $0, as: UTF8.self) }].compactMap { $0 }.joined(separator: " "))
            if let code = query["confirmation"], code != state.code { return error(409, "revision_conflict", Self.changed) }
            func commit() { if method == "DELETE" { state.exists = false } else { state.archived = url.path.hasSuffix("/archive") } }
            switch state.answer {
            case .works: commit(); return (200, method == "DELETE" ? ["ok": true, "deleted_ticket_ids": ["t1"]] as [String: Any] : ["id": "garden"] as [String: Any])
            case .refused: return error(400, "validation", Self.no)
            case .refusedButDone: commit(); return error(500, "internal", Self.no)
            case .refusedThenOffline: state.offline = true; return error(400, "validation", Self.no)
            case .dropped: throw URLError(.networkConnectionLost)
            case .droppedButDone: commit(); throw URLError(.networkConnectionLost)
            case .proxy: return (502, ["message": "Bad gateway"])
            }
        }
    }
}

private final class ManagerHomeProtocol: URLProtocol, @unchecked Sendable {
    static let home = ManagerHome()
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        do {
            var body = request.httpBody
            if body == nil, let stream = request.httpBodyStream {
                stream.open(); defer { stream.close() }
                var bytes = [UInt8](repeating: 0, count: 1024)
                let count = stream.read(&bytes, maxLength: bytes.count)
                if count > 0 { body = Data(bytes.prefix(count)) }
            }
            let (status, object) = try Self.home.answer(request.httpMethod ?? "GET", request.url!, body: body)
            let data = try JSONSerialization.data(withJSONObject: object)
            client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
}
