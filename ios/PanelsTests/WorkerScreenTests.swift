import XCTest
@testable import Panels

final class WorkerScreenTests: XCTestCase {
    func testWorkerErrorNamesTheDeciderAndWarnsOnlyForUncertainDelivery() throws {
        let feedback = try APIClient.decoder().decode([TicketDetail.DecisionFeedback].self, from: Data(#"""
        [{"status":"refused","decision":"approve","field_label":"Brief","decided_by":{"kind":"chief","id":"chief"},"decided_by_label":"Chief"}]
        """#.utf8))
        let stopped = WorkerErrorPresentation(reason: "could not start (backend_did_not_start)", feedback: feedback, machine: "Home")
        XCTAssertEqual(stopped.line, "The Worker could not start.")
        XCTAssertEqual(stopped.explanation, "Home did not start the Worker. The Boss's approval of Brief did not reach it.")
        XCTAssertFalse(stopped.uncertain)
        let lost = WorkerErrorPresentation(reason: "delivery uncertain", feedback: feedback, machine: "Home")
        XCTAssertEqual(lost.line, "The Boss's approval of Brief may not have reached the Worker.")
        XCTAssertTrue(lost.uncertain)
        let limit = "Codex is at its usage limit. It resets on 26 December at 14:00 UTC."
        XCTAssertEqual(WorkerErrorPresentation(reason: "the turn failed: " + limit, feedback: [], machine: "Home").explanation,
                       limit + " Restart the Worker after the limit resets. Another Codex model does not help, but another backend can, in a new conversation.")
        let turn = ConversationItemPresentation.turnFailure(limit)
        XCTAssertEqual(turn.reason + ".", limit)
        XCTAssertFalse(turn.offersAnotherModel)
        XCTAssertNotNil(turn.next)
        let named = limit.replacingOccurrences(of: "Codex is", with: "Codex account \"Work 2\" is")
        XCTAssertEqual(ConversationItemPresentation.turnFailure(named).reason + ".", named)
        let signedOut = "The account \"Work\" is not signed in on Mac 1."
        XCTAssertEqual(WorkerErrorPresentation(reason: "could not start (account_not_signed_in): " + signedOut, feedback: [], machine: "Mac 1").explanation,
                       signedOut)
        let forModel = ConversationItemPresentation.turnFailure("Claude is at its usage limit for this model.")
        XCTAssertEqual(forModel.reason, "Claude is at its usage limit for this model")
        XCTAssertTrue(forModel.offersAnotherModel)
        XCTAssertNil(forModel.next)
    }

    /// Risk: a failed command hides its log, or a reason in a form the app does not know.
    func testCommandErrorShowsTheLogAndLinksItsFile() {
        let path = "/files/tickets/t_1/artifacts/command-runs/2/"
        let logged = CommandErrorPresentation(reason: "the command exited with status 3. Its log ends:\nsum.test.js: expected 3, got 4\n3 checks fail\nLog: \(path)log.txt")
        XCTAssertEqual(logged.line, "The command failed.")
        XCTAssertEqual(logged.explanation, "The command exited with status 3.")
        XCTAssertEqual(logged.ends, "sum.test.js: expected 3, got 4\n3 checks fail")
        XCTAssertEqual(logged.file, .init(label: "Log", href: path + "log.txt"))
        let bare = CommandErrorPresentation(reason: "the command ran past its time limit. Run record: \(path)run.json")
        XCTAssertEqual(bare.explanation, "The command ran past its time limit.")
        XCTAssertNil(bare.ends)
        XCTAssertEqual(bare.file, .init(label: "Run record", href: path + "run.json"))
        let other = CommandErrorPresentation(reason: "the machine went away. It said:\nno space left")
        XCTAssertEqual(other.explanation, "The machine went away. It said:\nno space left.")
        XCTAssertNil(other.file)
    }

    /// The server names phases, not steps. A wrong step would tell the User to fix the wrong thing.
    func testMoveMarksTheStepThatFailedAndTheStepThatWaitsAtTheDestination() throws {
        func progress(_ item: String, finished: String) throws -> WorkMoveProgress {
            let body = Data(#"{"operations":[{"operation_id":"old","machine_id":"m1","everything":false,"started_at_ms":1,"finished_at_ms":2,"items":[{"conversation_id":null,"owner":{"kind":"chief"},"title":"","phase":"complete","phases":[],"result":{"moved":true,"error":null}}]},{"operation_id":"new","machine_id":"m2","everything":false,"started_at_ms":1000,"finished_at_ms":\#(finished),"items":[{"owner":{"kind":"chief"},"title":"",\#(item)}]}]}"#.utf8)
            let moves = try APIClient.decoder().decode(WorkMoveOperations.self, from: body).operations
            let progress = try XCTUnwrap(WorkMoveProgress(moves, owner: WorkMoveOwner(Principal(kind: "chief", id: "chief"))))
            XCTAssertEqual(progress.operation.operationId, "new")
            return progress
        }
        let failed = try progress(#""conversation_id":"c1","phase":"failed","phases":[{"phase":"queued","started_at_ms":1000,"finished_at_ms":1200},{"phase":"stopping","started_at_ms":1200,"finished_at_ms":2200},{"phase":"verifying","started_at_ms":2200,"finished_at_ms":6000},{"phase":"failed","started_at_ms":6000,"finished_at_ms":6000}],"result":{"moved":false,"error":"The branch is not pushed."}"#, finished: "6000")
        XCTAssertEqual(failed.steps(now: 9000).map(\.state), [.done, .failed, .skipped, .skipped, .skipped])
        XCTAssertEqual(failed.steps(now: 9000).map(\.ms), [1200, 3800, nil, nil, nil])
        XCTAssertTrue(failed.canRetry)
        XCTAssertFalse(failed.active)

        let waiting = try progress(#""conversation_id":"c1","phase":"queued","phases":[{"phase":"queued","started_at_ms":1000,"finished_at_ms":1200},{"phase":"recovering","started_at_ms":1200,"finished_at_ms":2200},{"phase":"queued","started_at_ms":2200,"finished_at_ms":null}],"result":null"#, finished: "null")
        XCTAssertEqual(waiting.steps(now: 20_000).map(\.state), [.done, .done, .done, .done, .active])
        XCTAssertEqual(waiting.steps(now: 20_000).map(\.slow), [false, false, false, false, true])
        XCTAssertEqual(waiting.steps(now: nil).map(\.ms), [200, nil, nil, 1000, nil], "No running time before the home confirms the move")
        XCTAssertTrue(waiting.active)
    }

    private func worker(_ changes: [String: Any] = [:]) throws -> ManagerTicket {
#if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "manager", withExtension: "json", subdirectory: "Fixtures"))
#else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "manager", withExtension: "json"))
#endif
        let root = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        let tickets = try XCTUnwrap(root["tickets"] as? [[String: Any]])
        var row = try XCTUnwrap(tickets.first)
        row.merge(changes) { _, new in new }
        return try APIClient.decoder().decode(ManagerTicket.self, from: JSONSerialization.data(withJSONObject: row))
    }

    func testPageSectionsAndAttentionPriorityMatchWeb() throws {
        XCTAssertEqual(try worker(["machine_id": "mac-exact"]).machineId, "mac-exact", "Manager rows preserve the machine ID for the shared label")
        let named: [(String, WorkerGroup)] = [
            ("awaiting_approval", .approval), ("awaiting_answer", .answer), ("assigned", .yours),
            ("errored", .errored), ("status_awaiting_approval", .agentApproval), ("agent", .agent),
            ("empty", .empty), ("blocked", .blocked), ("backlog", .backlogged), ("done", .done)
        ]
        XCTAssertEqual(WorkerGroup.allCases, named.map { $0.1 })
        for (group, expected) in named {
            XCTAssertEqual(WorkerGroup.classify(try worker(["group": group, "awaiting_approval": true])), expected, group)
        }
    }

    // Risk: the iPhone says Agent owned while the sidebar says Awaiting an agent's approval.
    func testAgentProposalDuringATurnReadsAsAwaitingTheAgent() throws {
        let parked = try worker(["group": "status_awaiting_approval", "ticket_status": "awaiting_approval", "agent_state": "working",
                                 "awaiting_agent_approval": true])
        XCTAssertEqual(WorkerGroup.classify(parked), .agentApproval)
    }

    func testRowMarkResolvesCompetingSignalsWithoutChangingTheGroup() throws {
        var row = try worker(["group": "assigned", "locale": "vps", "awaiting_approval": true,
                              "conversation_signal": ["working": true, "message_for_owner": true]])
        func mark() -> TicketRowMark? { TicketRowMark.visible(for: row, health: nil) }
        XCTAssertEqual(mark(), .message)
        row.conversationSignal = ConversationSignal(activity: .working, messageForOwner: false)
        XCTAssertEqual(mark(), .review)
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, decided: true), .paired, "A decision saved here asks for nothing")
        row.awaitingApproval = false
        XCTAssertEqual(mark(), .paired)
        row.group = "status_awaiting_approval"
        row.awaitingAgentApproval = true
        XCTAssertEqual(mark(), .working)
        row.locale = "external"
        XCTAssertNil(mark())
        row.conversationSignal = nil
        XCTAssertEqual(mark(), .agentReview)
        row.awaitingAgentApproval = false
        row.agentState = "setting_up"
        XCTAssertNil(mark())
        row.locale = "vps"
        XCTAssertEqual(mark(), .settingUp)
        row.agentState = "running_command"
        XCTAssertEqual(mark(), .runningCommand)
        XCTAssertEqual(mark()?.spokenLabel, "Running command")
        row.agentState = "a_state_from_a_newer_home"
        XCTAssertNil(mark())
        row.agentState = "running_command"
        row.group = "done"
        XCTAssertNil(mark())

        row.group = "awaiting_answer"
        XCTAssertEqual(mark(), .answer)
        XCTAssertEqual(mark()?.spokenLabel, UserAttentionLabel.answer)
        let permissionDisplay = ViewTicketValue.StageDisplay(label: UserAttentionLabel.permission, mark: "current-waiting")
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, stageDisplay: permissionDisplay), .permission)
        XCTAssertEqual(TicketRowMark.visible(for: row, health: nil, stageDisplay: permissionDisplay)?.spokenLabel, UserAttentionLabel.permission)
        XCTAssertEqual(WorkerGroup.agent.title, "Worker owned")
    }

    func testWaitingWordsShowNewestOpenAskOrGeneralInputLabel() {
        let rest = ConversationStatus.Rest(latestHappened: nil, latestOwnerMessageSequence: nil, latestTool: nil,
                                           permissionTitleExcerpt: nil, planProgress: .init(currentTextExcerpt: nil))
        let olderQuestion = ConversationStatus.RequestIdentity(kind: "user_input", requestId: "q1", rowKey: "r1", sourceSequence: 10)
        let newerPermission = ConversationStatus.RequestIdentity(kind: "permission", requestId: "p1", rowKey: "r2", sourceSequence: 12)
        let newerQuestion = ConversationStatus.RequestIdentity(kind: "user_input", requestId: "q2", rowKey: "r3", sourceSequence: 15)

        let permissionNewest = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest,
                                                  pendingPermission: newerPermission, pendingUserInput: olderQuestion, activity: .waitingForYou)
        XCTAssertEqual(permissionNewest.waitingWords, UserAttentionLabel.permission)

        let questionNewest = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest,
                                                pendingPermission: newerPermission, pendingUserInput: newerQuestion, activity: .waitingForYou)
        XCTAssertEqual(questionNewest.waitingWords, UserAttentionLabel.answer)

        let neither = ConversationStatus(authority: "current", turnRunning: true, liveOutput: nil, rest: rest, activity: .waitingForYou)
        XCTAssertEqual(neither.waitingWords, UserAttentionLabel.input)
    }

    func testWorkerOrderUsesActivityBeforeTitleAndPreservesSignal() throws {
        let older = try worker(["id": "older", "title": "A", "activity_at": 1])
        let newer = try worker(["id": "newer", "title": "Z", "activity_at": 2, "conversation_signal": ["working": true, "message_for_owner": true]])
        XCTAssertEqual(WorkerGroup.ordered([older, newer]).map(\.id), ["newer", "older"])
        XCTAssertTrue(try XCTUnwrap(newer.conversationSignal).messageForOwner)
        XCTAssertEqual(newer.conversationSignal?.activity, .working)
        let waiting = try worker(["conversation_signal": ["working": true, "message_for_owner": false], "conversation_activity": "waiting_for_you"])
        XCTAssertEqual(waiting.conversationSignal?.activity, .waitingForYou)
        XCTAssertEqual(waiting.conversationSignal?.working, true)
    }

    func testRecapWaitEndsAfterTenMinutesAndRequiresARequest() throws {
        let content = try APIClient.decoder().decode(ManagerDocumentContent.self,
            from: Data(#"{"recap":"","goal":"","recap_requested_at":100}"#.utf8))
        let now = Date(timeIntervalSince1970: 699)
        XCTAssertEqual(RecapWait.label(requestedAt: content.recapRequestedAt, now: now), "Writing a new recap")
        XCTAssertNil(RecapWait.label(requestedAt: content.recapRequestedAt, now: now.addingTimeInterval(1)))
        XCTAssertNil(RecapWait.label(requestedAt: nil, now: now))
    }

    func testRecapRequestContractAndNonDeliveryAreNotSuccess() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        let accepted = try await api.requestRecap(target: Principal(kind: "chief", id: "chief"))
        XCTAssertTrue(accepted.accepted)
        XCTAssertNil(accepted.recapNote)
        let refused = try await api.requestRecap(target: Principal(kind: "manager", id: "refused"))
        XCTAssertFalse(refused.accepted)
        XCTAssertEqual(refused.recapNote, "Not delivered. The backend did not start")
        let uncertain = try await api.requestRecap(target: Principal(kind: "manager", id: "uncertain"))
        XCTAssertFalse(uncertain.accepted)
        XCTAssertNil(uncertain.recapNote, "An uncertain delivery shows no connection note")
    }

    func testApprovedPageActionsUseExistingWriteContracts() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [CurrentHomeStub.self, WorkerScreenMockProtocol.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://panels.invalid")!, session: session)
        try await api.setManagerSettled("manager", settled: true)
    }

}

private final class WorkerScreenMockProtocol: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    private func bodyObject() throws -> [String: Any] {
        let body: Data
        if let value = request.httpBody { body = value }
        else if let stream = request.httpBodyStream {
            stream.open(); defer { stream.close() }
            var collected = Data(); var bytes = [UInt8](repeating: 0, count: 1024)
            while stream.hasBytesAvailable {
                let count = stream.read(&bytes, maxLength: bytes.count)
                guard count >= 0 else { throw URLError(.cannotDecodeRawData) }
                if count == 0 { break }
                collected.append(contentsOf: bytes.prefix(count))
            }
            body = collected
        } else { throw URLError(.badServerResponse) }
        return try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
    }
    override func startLoading() {
        do {
            guard let url = request.url, url.host == "panels.invalid" else { throw URLError(.badURL) }
            let data: Data
            if url.path == "/api/recap-requests" {
                guard request.httpMethod == "POST", request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                let object = try bodyObject()
                let target = try XCTUnwrap(object["target"] as? [String: String])
                guard Set(object.keys) == ["target"], Set(target.keys) == ["kind", "id"] else { throw URLError(.badServerResponse) }
                switch (target["kind"], target["id"]) {
                case ("chief", "chief"): data = Data(#"{"fate":"queued","queue_position":1}"#.utf8)
                case ("manager", "refused"): data = Data(#"{"fate":"refused","refusal_reason":"backend_did_not_start"}"#.utf8)
                case ("manager", "uncertain"): data = Data(#"{"fate":"uncertain"}"#.utf8)
                default: throw URLError(.badServerResponse)
                }
            } else if url.path.hasPrefix("/api/managers/") {
                let object = try XCTUnwrap(try bodyObject() as? [String: AnyHashable])
                let valid: Bool
                switch (url.path, request.httpMethod) {
                case ("/api/managers/manager/settled", "PATCH"): valid = object == ["settled": true]
                default: valid = false
                }
                guard valid, request.value(forHTTPHeaderField: "Content-Type") == "application/json" else { throw URLError(.badServerResponse) }
                data = Data("{}".utf8)
            } else { throw URLError(.badURL) }
            let response = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!
            client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: data)
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
}
