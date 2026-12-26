import XCTest
import os
import UniformTypeIdentifiers
@testable import Panels

final class TicketTests: XCTestCase {
    /// Risk: the Reviewer key and a passed step name the wrong person.
    func testReviewWordsNameWhoReviewsAndWhoDecided() {
        let people = [Principal(kind: "owner", id: "owner"), Principal(kind: "manager", id: "m_wren"), Principal(kind: "chief", id: "chief"), nil]
        XCTAssertEqual(people.map(ReviewWords.waiting), ["Your review", "Manager review", "The Boss’s review", "No review"])
        func passed(_ method: String, by principal: Principal?, label: String? = nil) -> String {
            ReviewWords.passed(FieldApproval(method: method, principal: principal, displayLabel: "Approved by User"), label: label)
        }
        XCTAssertEqual(passed("approved", by: people[0], label: "You approved"), "You approved")
        XCTAssertEqual(passed("approved", by: people[0]), "Approved by User", "An older home sends only its own words")
        XCTAssertEqual([passed("failed", by: nil), passed("auto_accept", by: nil), passed("approved", by: nil)], ["Failed", "Not reviewed", "Reviewed"])
    }

    private func fixtureData() throws -> Data {
        #if SWIFT_PACKAGE
        let url = try XCTUnwrap(Bundle.module.url(forResource: "ticket-full", withExtension: "json", subdirectory: "Fixtures"))
        #else
        let url = try XCTUnwrap(Bundle(for: Self.self).url(forResource: "ticket-full", withExtension: "json"))
        #endif
        return try Data(contentsOf: url)
    }
    private func ticket() throws -> TicketDetail {
        try APIClient.decoder().decode(TicketDetail.self, from: fixtureData())
    }

    func testManifestControlsCompletionAndApprovalFloor() throws {
        let manifest = TicketWorkerType(workerType: "product_design", label: "Product design", stages: [
            .init(id: "needs_brief", label: "Kickoff", gatingField: "brief", isTerminal: false, ownershipMode: "worker"),
            .init(id: "needs_wireframe", label: "Draw it", gatingField: "wireframe", isTerminal: false, ownershipMode: "worker"),
            .init(id: "done", label: "Finished", gatingField: nil, isTerminal: true, ownershipMode: nil)
        ], fields: [.init(id: "brief", label: "Kickoff"), .init(id: "wireframe", label: "Drawing")],
            ceilingRange: ["needs_brief", "needs_wireframe", "done"])
        let presentation = TicketPresentation(ticket: try ticket(), manifest: manifest)
        XCTAssertTrue(presentation.isComplete("brief"))
        XCTAssertFalse(presentation.isComplete("wireframe"))
        XCTAssertEqual(presentation.currentField, "wireframe")
        XCTAssertEqual(presentation.currentStage?.label, "Draw it")
        let discard = try XCTUnwrap(TicketResources.detail("broken").discardOnFailure)
        XCTAssertTrue(discard(APIError(status: 0, message: "Broken task: Worker type is missing")))
        XCTAssertTrue(discard(APIError(status: 0, message: "Broken Worker: Worker type is missing")))
        XCTAssertTrue(discard(APIError(status: 0, message: "Broken Ticket: Worker type is missing")))
    }

    func testFiledProposalHasDecisionsOnlyWhileThatTextWaits() throws {
        let ticket = try ticket()
        let proposal = try XCTUnwrap(ticket.pendingProposal)
        func line(_ text: String, at time: Double) -> FiledProposal { .init(ticketID: ticket.id, fieldLabel: "Drawing", text: text, filedAt: time) }
        XCTAssertEqual(line(proposal.body, at: proposal.createdAt).waiting(in: ticket), proposal)
        XCTAssertNil(line(proposal.body, at: proposal.createdAt - 1).waiting(in: ticket), "The same text was filed before")
        XCTAssertNil(line("Replaced", at: proposal.createdAt).waiting(in: ticket))
        XCTAssertNil(line(proposal.body, at: proposal.createdAt).waiting(in: nil))
        let linked = line("[Plan](/files/tickets/t_a/artifacts/plan.html)", at: 1)
        XCTAssertTrue(linked.became("[Plan](/files/tickets/t_a/kept/2/plan.html)"))
        XCTAssertFalse(linked.became("[Plan](/files/tickets/t_a/artifacts/other.html)"))
    }

    func testWritesUseExistingEndpointsAndKeepReviewerOnlyChangeNarrow() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, TicketStubProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let client = APIClient(baseURL: URL(string: "https://ticket-stub.invalid")!, session: session)
        let ticket = try ticket()
        try await client.setTicketBacklogged(ticket, backlogged: true)
        try await client.setTicketBacklogged(ticket, backlogged: false)
        try await client.setReviewer(ticket, stage: ticket.stage, reviewer: ticket.manager)
        try await client.setReviewer(ticket, stage: "needs_implementation", reviewer: nil)
        let delivery = try await client.requestRecap(target: Principal(kind: "ticket", id: ticket.id))
        XCTAssertNil(delivery.recapNote)
    }

    func testDeletionNeedsFreshStopConsentAndOnlyReadsAfterLostReply() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, TicketStubProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let client = APIClient(baseURL: URL(string: "https://delete-stub.invalid")!, session: session)
        let id = try ticket().id
        TicketStubProtocol.deletionRequests.withLock { $0 = [] }
        let idle = TicketDeletionPreview(title: "Atlas", blocks: [], stopRequired: false, confirmation: "idle")
        guard case .confirm(let active, changed: true) = await client.deleteTicket(id, confirmed: idle),
              active.stopRequired else { return XCTFail("A new Worker needs fresh consent") }

        guard case .unknown = await client.deleteTicket(id, confirmed: active) else {
            return XCTFail("A different Ticket's 404 cannot confirm deletion")
        }
        guard case .deleted = await client.previewDeletion(id, reason: .check) else {
            return XCTFail("A matching not_found confirms deletion")
        }
        let path = "/api/tickets/\(id)"
        XCTAssertEqual(TicketStubProtocol.deletionRequests.withLock { $0 }, [
            "DELETE \(path)?confirmation=idle", "GET \(path)/deletion",
            "DELETE \(path)?confirmation=active&force=true", "GET \(path)/deletion", "GET \(path)/deletion"
        ])
    }

    /// Risk: a late Rerun restarts the Worker of the next stage, or a Worker restart changes its request.
    func testRerunNamesTheCommandAndShowsTheRefusalOfALatePress() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, TicketStubProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let worker = APIClient(baseURL: URL(string: "https://restart-stub.invalid")!, session: session)
        try await worker.restartWorker("t_1")
        let command = APIClient(baseURL: URL(string: "https://rerun-stub.invalid")!, session: session)
        do { try await command.restartWorker("t_1", rerun: true); XCTFail("The stage has no command any more") }
        catch { XCTAssertEqual(ServerActionFailure.message(error), "This Stage has no command to rerun") }
    }

    private func commandTicket(mode: String = "command", stage: String = "needs_wireframe", conversation: String? = nil,
                               reason: String? = nil) throws -> TicketDetail {
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: fixtureData()) as? [String: Any])
        object["stage"] = stage
        object["conversation_id"] = conversation
        object["worker_error_reason"] = reason
        object["workflow"] = ["label": "Checks", "fields": [["id": "wireframe", "label": "Checks"]], "stages": [
            ["id": "needs_wireframe", "label": "Checks", "gating_field": "wireframe", "is_terminal": false, "ownership_mode": mode],
            ["id": "next", "label": "Next", "is_terminal": false, "ownership_mode": "worker"]]]
        return try APIClient.decoder().decode(TicketDetail.self, from: JSONSerialization.data(withJSONObject: object))
    }

    /// Risk: a command stage with no conversation cannot be sent back, or a lost answer runs a command twice.
    func testCommandStageTakesASendBackAndKnowsItsOwnRerun() throws {
        XCTAssertTrue(try commandTicket().canSendBack)
        XCTAssertFalse(try commandTicket(mode: "worker").canSendBack)
        XCTAssertFalse(try commandTicket(stage: "next").canSendBack, "Only the current stage counts")
        XCTAssertTrue(try commandTicket(mode: "worker", conversation: "conv_1").canSendBack)
        XCTAssertFalse(try ticket().isCommandStage, "An older home sends no workflow")

        let failed = try commandTicket(reason: "run 1")
        XCTAssertFalse(try commandTicket(reason: "run 1").restarted(since: failed, rerun: true))
        XCTAssertTrue(try commandTicket(reason: "run 2").restarted(since: failed, rerun: true), "The rerun failed too")
        XCTAssertTrue(try commandTicket().restarted(since: failed, rerun: true))
        XCTAssertFalse(try commandTicket(reason: "run 2").restarted(since: failed, rerun: false), "A Worker restart is known by its conversation")
    }

    /// Risk: the saved copy of a Ticket loses that a command wrote its proposal.
    func testProposalKeepsItsCommandRun() throws {
        let proposal = try APIClient.decoder().decode(TicketProposal.self, from: Data(#"""
        {"field":"checks","body":"All pass","proposed_by":"command","created_at":1,"proposal_id":4,"command_run":{"run_record":"command-runs/2","checkout_changed":true}}
        """#.utf8))
        XCTAssertEqual(proposal.commandRun?.recordPath(ticketID: "t_1"), "/files/tickets/t_1/artifacts/command-runs/2/run.json")
        XCTAssertEqual(try JSONDecoder().decode(TicketProposal.self, from: JSONEncoder().encode(proposal)), proposal)
    }

    func testConsequencesRemainsAReviewBoundary() throws {
        let manifest = TicketWorkerType(workerType: nil, label: "Custom workflow", stages: [
            .init(id: "needs_wireframe", label: "Review design", gatingField: "design", isTerminal: false, ownershipMode: "worker"),
            .init(id: "land", label: "Land it", gatingField: "consequences", isTerminal: false, ownershipMode: "worker"),
            .init(id: "done", label: "Done", gatingField: nil, isTerminal: true, ownershipMode: nil)
        ], fields: [.init(id: "design", label: "Design"), .init(id: "consequences", label: "Consequences")],
            ceilingRange: ["needs_wireframe", "land", "done"], advance: ["needs_wireframe": "land", "land": "done"])
        let presentation = TicketPresentation(ticket: try ticket(), manifest: manifest)
        XCTAssertFalse(presentation.finalApproval)
        XCTAssertEqual(manifest.stages.map(\.id), ["needs_wireframe", "land", "done"])
        let review = ReviewWorkerManifest(workflow: manifest)
        XCTAssertTrue(review.approvalBoundaries.contains { $0.id == "land" })
        XCTAssertTrue(review.approvalBoundaries.contains { $0.id == "done" })
        XCTAssertTrue(review.selectionApprovesPending(ceiling: "done", waitingStage: "needs_wireframe"))
        XCTAssertTrue(review.isFinalApproval(at: "land"))
    }

    func testRetainedEditsUseNarrowBodies() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, TicketStubProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let client = APIClient(baseURL: URL(string: "https://edit-stub.invalid")!, session: session)
        let ticket = try ticket()
        try await client.setTicketWorkerConfiguration(ticket.id, backend: "codex", model: nil, effort: nil)
        try await client.editResult(ticket.id, field: "brief", value: "New brief", replacing: "First brief\n")
        try await client.editResult("t_parts", field: "brief", value: "=== a\n2", replacing: "=== a\n1", hasParts: true)
    }

    @MainActor func testTicketNoteRestoresForExactProposalAndFreezesVisibleSnapshot() async throws {
        let ticket = try ticket()
        let proposal = try XCTUnwrap(ticket.pendingProposal)
        let manifest = TicketWorkerType(workerType: "product_design", label: "Product design", stages: [], fields: [])
        let presentation = TicketPresentation(ticket: ticket, manifest: manifest)
        let api = APIClient(baseURL: URL(string: "https://ticket-note-\(UUID().uuidString).invalid")!)
        let server = LocalStore.server(api.baseURL)
        let draftID = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: proposal) + ":guidance"
        defer { for kind in ["draft", "attachments"] { try? LocalStore.shared.remove(server: server, kind: kind, id: draftID) } }
        let state = TicketDecisionState()
        state.load(presentation: presentation, proposal: proposal, api: api)
        state.noteAttachments.draft = "  Keep this note.\n\nWith context.  "
        let snapshot = state.capture(presentation: presentation, proposal: proposal, api: api)
        state.noteAttachments.draft = "A newer note"
        XCTAssertEqual(snapshot.guidance?.text, "  Keep this note.\n\nWith context.  ")
        XCTAssertEqual(snapshot.guidance?.proposalID, proposal.proposalID)
        let restored = TicketDecisionState()
        restored.load(presentation: presentation, proposal: proposal, api: api)
        XCTAssertEqual(restored.noteAttachments.draft, "A newer note")
        let attached = await restored.noteAttachments.attach(Data("Map".utf8), type: .plainText, fileName: "map.txt")
        XCTAssertTrue(attached)
        let handoff = TicketProposal(field: proposal.field, body: proposal.body, proposedBy: proposal.proposedBy,
                                     createdAt: proposal.createdAt, proposalID: proposal.proposalID + 1)
        let reopened = TicketDecisionState()
        reopened.load(presentation: presentation, proposal: handoff, api: api)
        let transferredKey = try XCTUnwrap(reopened.noteAttachments.voiceDraftID)
        defer { for kind in ["draft", "attachments"] { try? LocalStore.shared.remove(server: server, kind: kind, id: transferredKey) } }
        XCTAssertEqual(reopened.noteAttachments.draft, "A newer note")
        XCTAssertEqual(reopened.noteAttachments.attachments.map(\.fileName), ["map.txt"], "The note's files follow its words")
        XCTAssertEqual(reopened.capture(presentation: presentation, proposal: handoff, api: api).guidance?.proposalID, handoff.proposalID)
        XCTAssertFalse(reopened.matches(presentation: presentation, proposal: proposal, api: api))
        let replacement = TicketProposal(field: proposal.field, body: "Different", proposedBy: proposal.proposedBy,
                                         createdAt: proposal.createdAt, proposalID: handoff.proposalID + 1)
        reopened.load(presentation: presentation, proposal: replacement, api: api)
        XCTAssertEqual(reopened.noteAttachments.draft, "")
        XCTAssertTrue(reopened.noteAttachments.attachments.isEmpty)
        let other = APIClient(baseURL: URL(string: "https://other-note-stub.invalid")!)
        XCTAssertFalse(state.matches(presentation: presentation, proposal: proposal, api: other))
        XCTAssertNil(state.capture(presentation: presentation, proposal: proposal, api: other).guidance)
    }

    @MainActor func testTicketNoteStaysLockedAcrossRefreshAndCannotApproveAnOldSnapshot() async throws {
        let ticket = try ticket()
        let proposal = try XCTUnwrap(ticket.pendingProposal)
        let manifest = TicketWorkerType(workerType: "product_design", label: "Product design", stages: [], fields: [])
        let page = TicketPresentation(ticket: ticket, manifest: manifest)
        let api = APIClient(baseURL: URL(string: "https://ticket-change-\(UUID().uuidString).invalid")!)
        let server = LocalStore.server(api.baseURL)
        let state = TicketDecisionState()
        state.load(presentation: page, proposal: proposal, api: api)
        state.noteAttachments.draft = "Keep this note"
        let snapshot = state.capture(presentation: page, proposal: proposal, api: api)
        let id = try XCTUnwrap(snapshot.guidance?.draftID)
        defer { try? LocalStore.shared.remove(server: server, kind: "draft", id: id) }
        for reviewerChanged in [true, false] {
            state.load(presentation: page, proposal: proposal, api: api)
            do {
                try await state.approve(snapshot) {
                    state.refresh(ticketID: ticket.id, proposal: proposal)
                    XCTAssertEqual(state.busyAction, "approve", "An unrelated outbox change must not unlock the note")
                    if reviewerChanged {
                        var next = ticket
                        next.stageReviewers = [ticket.stage: Principal(kind: "manager", id: "new")]
                        state.current = next
                    } else {
                        let next = TicketProposal(field: proposal.field, body: "A new proposal", proposedBy: proposal.proposedBy,
                                                  createdAt: proposal.createdAt + 1, proposalID: proposal.proposalID + 1)
                        state.load(presentation: page, proposal: next, api: api)
                    }
                    return true
                }
                XCTFail("A change during preparation must stop the approval")
            } catch let error as APIError { XCTAssertEqual(error.message, "The proposal changed. Review it again.") }
            XCTAssertNil(state.busyAction)
            XCTAssertTrue(try LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: ticket.id).isEmpty)
            // A new version takes the note.
            XCTAssertEqual(state.noteAttachments.draft, "Keep this note")
        }
    }

    /// Risk: a Ticket-page approval drops the note's pictures and files, or leaves out the note's
    /// draft identity when the note has no words.
    @MainActor func testTicketApprovalCarriesNoteAttachmentsAndDraftIdentity() async throws {
        let ticket = try ticket()
        let proposal = try XCTUnwrap(ticket.pendingProposal)
        let manifest = TicketWorkerType(workerType: "product_design", label: "Product design", stages: [], fields: [])
        let presentation = TicketPresentation(ticket: ticket, manifest: manifest)
        let api = APIClient(baseURL: URL(string: "https://ticket-attach-stub.invalid")!)
        let server = LocalStore.server(api.baseURL)
        let draftID = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: proposal) + ":guidance"
        func clear() {
            for kind in ["draft", "attachments", "outbox"] {
                for entry in (try? LocalStore.shared.records(server: server, kind: kind)) ?? [] {
                    try? LocalStore.shared.remove(server: server, kind: kind, id: entry.key.components(separatedBy: "\u{1f}").last!)
                }
            }
        }
        clear(); defer { clear() }
        let state = TicketDecisionState()
        state.load(presentation: presentation, proposal: proposal, api: api)
        let attached = await state.noteAttachments.attach(Data("Notes for the worker".utf8), type: .plainText, fileName: "notes.txt")
        XCTAssertTrue(attached)
        try await state.approve(state.capture(presentation: presentation, proposal: proposal, api: api), isCurrent: { true })
        let work = try XCTUnwrap(Outbox.shared.entries(server).last)
        XCTAssertEqual(work.draftID, draftID, "The note's draft identity goes with its pictures and files")
        let command = try XCTUnwrap(work.decisionIntent)
        XCTAssertEqual(command.expectedStageReviewers, ticket.stageReviewers)
        XCTAssertNil(command.nextCeiling)
        XCTAssertNil(command.nextHolder)
        XCTAssertEqual(command.attachments?.map(\.fileName), ["notes.txt"])
        XCTAssertNil(command.message)
        XCTAssertTrue(state.pending)

        let revision = TicketProposal(field: proposal.field, body: "Revised", proposedBy: proposal.proposedBy,
                                      createdAt: proposal.createdAt + 1, proposalID: proposal.proposalID + 1)
        state.load(presentation: presentation, proposal: revision, api: api)
        let added = await state.noteAttachments.attach(Data("Map".utf8), type: .plainText, fileName: "map.txt")
        XCTAssertTrue(added)
        try await state.sendBack(state.capture(presentation: presentation, proposal: revision, api: api))
        let returned = try XCTUnwrap(Outbox.shared.entries(server).first { $0.kind == .sendBack })
        let back = try XCTUnwrap(returned.decisionIntent)
        XCTAssertEqual(back.attachments?.map(\.fileName), ["map.txt"])
        XCTAssertEqual(back.proposalID, revision.proposalID)
        XCTAssertEqual(returned.draftID, state.noteAttachments.voiceDraftID)
    }

    func testWriteFailureRemainsAnError() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, TicketStubProtocol.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let client = APIClient(baseURL: URL(string: "https://refusal-stub.invalid")!, session: session)
        do {
            try await client.setTicketBacklogged(try ticket(), backlogged: true)
            XCTFail("A stale record must not appear to be backlogged")
        } catch let error as APIError {
            XCTAssertEqual(error.status, 409)
            XCTAssertEqual(error.message, "Ticket changed. Refresh before trying again.")
        }
    }
}

private final class TicketStubProtocol: URLProtocol, @unchecked Sendable {
    static let deletionRequests = OSAllocatedUnfairLock(initialState: [String]())
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        do {
            let url = try XCTUnwrap(request.url)
            XCTAssertTrue(url.host?.hasSuffix("-stub.invalid") == true, "Tests must never reach Panels")
            var data = request.httpBody ?? Data()
            if data.isEmpty, let stream = request.httpBodyStream {
                stream.open()
                defer { stream.close() }
                var buffer = [UInt8](repeating: 0, count: 1024)
                while stream.hasBytesAvailable {
                    let count = stream.read(&buffer, maxLength: buffer.count)
                    if count <= 0 { break }
                    data.append(buffer, count: count)
                }
            }
            let body: [String: Any]
            if url.host == "delete-stub.invalid" {
                XCTAssertTrue(data.isEmpty)
                body = [:]
            } else {
                body = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
            }
            var response = "{}"
            var status = 200
            if url.host == "delete-stub.invalid" {
                let step = Self.deletionRequests.withLock { requests in
                    requests.append("\(request.httpMethod!) \(url.path)" + (url.query.map { "?" + $0 } ?? ""))
                    return requests.count
                }
                switch step {
                case 1:
                    status = 409
                    response = #"{"error":{"code":"already_running","message":"Worker started"}}"#
                case 2:
                    response = #"{"title":"Atlas","blocks":[],"stop_required":true,"confirmation":"active"}"#
                case 3: throw URLError(.networkConnectionLost)
                case 4, 5:
                    status = 404
                    let id = step == 4 ? "other" : "t_02zd37tz"
                    response = #"{"error":{"code":"not_found","message":"Ticket missing","detail":{"ticket_id":"\#(id)"}}}"#
                default: XCTFail("Unexpected request after deletion")
                }
            } else if url.host == "restart-stub.invalid" || url.host == "rerun-stub.invalid" {
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertEqual(url.path, "/api/tickets/t_1/restart-worker")
                if url.host == "restart-stub.invalid" { XCTAssertTrue(body.isEmpty) }
                else {
                    XCTAssertEqual(body as? [String: Bool], ["rerun_command": true])
                    status = 400
                    response = #"{"error":{"code":"validation","message":"This Stage has no command to rerun"}}"#
                }
            } else if url.host == "refusal-stub.invalid" {
                status = 409
                response = #"{"error":{"message":"Ticket changed. Refresh before trying again."}}"#
            } else if url.host == "edit-stub.invalid" {
                switch url.path {
                case "/api/tickets/t_02zd37tz":
                    XCTAssertEqual(request.httpMethod, "PATCH")
                    XCTAssertEqual(body as? [String: [String: String]], [
                        "field_values": ["brief": "New brief"], "replaced_field_values": ["brief": "First brief\n"]
                    ])
                case "/api/tickets/t_parts":
                    XCTAssertEqual(body as? [String: [String: String]], [
                        "filed_texts": ["brief": "=== a\n2"], "replaced_filed_texts": ["brief": "=== a\n1"]
                    ])
                case "/api/tickets/t_02zd37tz/employee-configuration":
                    XCTAssertEqual(request.httpMethod, "PUT")
                    XCTAssertEqual(body["employee_backend"] as? String, "codex")
                    XCTAssertTrue(body["employee_launch_model"] is NSNull)
                    XCTAssertTrue(body["employee_launch_reasoning_effort"] is NSNull)
                default: XCTFail("Unexpected mutation: \(url.path)")
                }
            } else if url.path.hasSuffix("/backlog") || url.path.hasSuffix("/resume") {
                XCTAssertEqual(request.httpMethod, "POST")
                XCTAssertTrue(["/api/tickets/t_02zd37tz/backlog", "/api/tickets/t_02zd37tz/resume"].contains(url.path))
                XCTAssertEqual(body.keys.sorted(), ["expected_record_sha256"])
                XCTAssertEqual(body["expected_record_sha256"] as? String, "998834d0844dabf07484e0b0fef88efa3c4534797237ba9fdd94aae65f52f16e")
            } else if url.path == "/api/recap-requests" {
                XCTAssertEqual(request.httpMethod, "POST")
                let target = try XCTUnwrap(body["target"] as? [String: String])
                XCTAssertEqual(target, ["kind": "ticket", "id": "t_02zd37tz"])
                response = #"{"fate":"uncertain"}"#
            } else {
                XCTAssertEqual(request.httpMethod, "PATCH")
                XCTAssertEqual(url.path, "/api/tickets/t_02zd37tz")
                let plan = try XCTUnwrap(body["expected_stage_reviewers"] as? [String: Any])
                XCTAssertTrue(plan["needs_implementation"] is NSNull)
                let patch = try XCTUnwrap(body["stage_reviewers"] as? [String: Any])
                XCTAssertEqual(patch.count, 1)
                if let holder = patch["needs_wireframe"] as? [String: String] {
                    XCTAssertEqual(holder, ["kind": "manager", "id": "si_rhx8xa9d"])
                } else {
                    XCTAssertTrue(patch["needs_implementation"] is NSNull)
                }
            }
            let http = try XCTUnwrap(HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil))
            client?.urlProtocol(self, didReceive: http, cacheStoragePolicy: .notAllowed)
            client?.urlProtocol(self, didLoad: Data(response.utf8))
            client?.urlProtocolDidFinishLoading(self)
        } catch { client?.urlProtocol(self, didFailWithError: error) }
    }
    override func stopLoading() {}
}
