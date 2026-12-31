import os
import XCTest
import UniformTypeIdentifiers
@testable import RegularStaff

@MainActor final class ReviewDecisionTests: XCTestCase {
    private func fixture(_ name: String) throws -> Data {
#if SWIFT_PACKAGE
        try Data(contentsOf: XCTUnwrap(Bundle.module.url(forResource: name, withExtension: "json", subdirectory: "Fixtures")))
#else
        try Data(contentsOf: XCTUnwrap(Bundle(for: Self.self).url(forResource: name, withExtension: "json")))
#endif
    }
    private func assertSharedDecisionBody(_ body: [String: Any], named name: String) throws {
        let requests = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("review-decision-requests")) as? [String: Any])
        let expected = try XCTUnwrap(requests[name] as? NSDictionary)
        XCTAssertEqual(body as NSDictionary, expected, "Actual native request must match the server contract fixture")
    }
    private func assertProtectedDecisionBody(_ body: [String: Any], named name: String,
                                             decision: String, field: String) throws {
        var legacyShape = body
        XCTAssertEqual(legacyShape.removeValue(forKey: "decision") as? String, decision)
        XCTAssertEqual(legacyShape.removeValue(forKey: "field") as? String, field)
        try assertSharedDecisionBody(legacyShape, named: name)
    }
    private var resources: ResourceOwner!

    private func setupDecision() async throws -> (ReviewDecision, APIClient, ReviewItem) {
        // The shared store remembers each moved note for the whole run.
        LocalStore.shared.carriedDrafts = [:]
        await LocalStore.shared.flushCache()
        for kind in ["cache", "draft", "attachments", "outbox"] {
            for entry in try LocalStore.shared.records(server: "https://review.invalid", kind: kind) {
                try LocalStore.shared.remove(server: "https://review.invalid", kind: kind, id: entry.key.components(separatedBy: "\u{1f}").last!)
            }
        }
        let ticket = try fixture("ticket-full")
        let detail = try APIClient.decoder().decode(TicketDetail.self, from: ticket)
        let proposal = try XCTUnwrap(detail.pendingProposal)
        ReviewStub.state.reset(ticket: ticket, manifest: Data("""
        {"worker_types":[{"worker_type":"\(detail.workerType ?? "")","label":"Preset","stages":[{"id":"\(detail.stage)","label":"Current","is_terminal":false},{"id":"needs_implementation","label":"Next gate","is_terminal":false},{"id":"done","label":"Done","is_terminal":true}],"advance":{"\(detail.stage)":"needs_implementation"},"fields":[{"id":"\(proposal.field)","label":"Proposal"}],"ceiling_range":["\(detail.stage)","needs_implementation","done"]}]}
        """.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewStub.self]
        let api = APIClient(baseURL: URL(string: "https://review.invalid")!, session: URLSession(configuration: configuration))
        let item = ReviewItem(reviewItemType: "proposal", ticketId: detail.id, field: proposal.field, title: detail.title, waitingSince: proposal.createdAt)
        let decision = ReviewDecision()
        resources = ResourceOwner(api: api)
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertTrue(decision.ready)
        return (decision, api, item)
    }

    /// The home sends each Ticket with its workflow, and the fixture has none. With no network, a
    /// card can be approved only when its saved Ticket holds one.
    private func ownWorkflow(stage: String, field: String) -> [String: Any] {
        ["worker_type": NSNull(), "label": "Own", "fields": [["id": field, "label": "Proposal"]],
         "stages": [["id": stage, "label": "Current", "is_terminal": false], ["id": "needs_implementation", "label": "Next", "is_terminal": false],
                    ["id": "done", "label": "Done", "is_terminal": true]],
         "advance": [stage: "needs_implementation", "needs_implementation": "done"],
         "ceiling_range": [stage, "needs_implementation", "done"]]
    }

    private func approve(_ decision: ReviewDecision, api: APIClient, ceiling: String, holder: Principal,
                         captured: ReviewDecision.Snapshot? = nil) async -> Bool {
        guard let approval = captured ?? decision.captureApproval(api: api, includeNote: false) else { return false }
        return await decision.approve(approval, api: api, ceiling: ceiling, holder: holder)
    }

    func testDroppedTicketReadShowsNoErrorAndKeepsTheCardReady() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.failNextTicketRead()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertNil(decision.error)
        XCTAssertTrue(decision.ready)
        let saved = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(saved)
        XCTAssertNil(decision.error)
    }

    /// Risk: the card takes a bad certificate for a lost connection. The banner stays away, so
    /// nothing says why the read does not work.
    func testABadCertificateSaysWhyOnTheTicketCard() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.failNextTicketRead(.serverCertificateUntrusted)
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertEqual(decision.error, URLError(.serverCertificateUntrusted).localizedDescription)
        XCTAssertTrue(decision.ready, "The loaded proposal stays")
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertNil(decision.error)

        let unread = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field,
                                title: item.title, waitingSince: item.waitingSince + 1)
        let empty = ReviewDecision()
        ReviewStub.state.failNextTicketRead(.serverCertificateUntrusted)
        await empty.load(item: unread, api: api, resources: resources)
        XCTAssertEqual(empty.error, URLError(.serverCertificateUntrusted).localizedDescription)
    }

    func testFailedFirstReadIsReportedOnlyOnceTheHomeAnswers() async throws {
        let (_, api, item) = try await setupDecision()
        let unread = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field,
                                title: item.title, waitingSince: item.waitingSince + 1)
        func emptyPhone(_ api: APIClient) -> ResourceOwner {
            ResourceOwner(api: api, cacheStore: LocalStore(url: FileManager.default.temporaryDirectory
                .appendingPathComponent(UUID().uuidString).appendingPathComponent("phone.store")))
        }
        let answering = ReviewDecision()
        ReviewStub.state.failNextTicketRead(.timedOut)
        await answering.load(item: unread, api: api, resources: emptyPhone(api))
        XCTAssertEqual(answering.failureNote(contact: nil), ReviewFailedRead.timeoutMessage)

        let connection = ServerConnection(server: api.baseURL)
        connection.begin()
        for code in [URLError.Code.timedOut, .networkConnectionLost] {
            let lost = ReviewDecision()
            ReviewStub.state.failNextTicketRead(code)
            let connected = APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection)
            await lost.load(item: unread, api: connected, resources: emptyPhone(connected))
            XCTAssertNil(lost.failureNote(contact: connection.contact), "Nothing answered yet, so the connection banner explains it")
            connection.answered(connection.attempt(server: api.baseURL))
            XCTAssertNotNil(lost.failureNote(contact: connection.contact), "The home answers again, so the card does not spin without end")
        }
    }

    /// Risk: one tap skips a later Reviewer in the plan, or the sheet opens with no planned review to mark.
    func testOneTapApprovalNeedsAPlanWithNoLaterReviewer() async throws {
        let (decision, _, _) = try await setupDecision()
        let manifest = try XCTUnwrap(decision.manifest)
        var ticket = try XCTUnwrap(decision.ticket)
        XCTAssertFalse(manifest.isFinalApproval(at: ticket.stage))
        XCTAssertTrue(manifest.approvesInOneTap(ticket))

        let plan = try XCTUnwrap(ticket.stageReviewers)
        ticket.stageReviewers = plan.merging(["needs_implementation": Principal(kind: "owner", id: "owner")]) { _, new in new }
        XCTAssertFalse(manifest.approvesInOneTap(ticket), "A later stage has a Reviewer")
        XCTAssertEqual(manifest.plannedReview(after: ticket)?.id, "needs_implementation")
        ticket.stageReviewers = plan.filter { $0.key == ticket.stage }
        XCTAssertTrue(manifest.approvesInOneTap(ticket), "The server refuses a plan that misses a stage")
        ticket.stageReviewers = nil
        XCTAssertFalse(manifest.approvesInOneTap(ticket), "The plan did not load")
    }

    /// The home `7f7ffcd08`, before review plans.
    private func setupOlderHome(next: String, field: String? = nil, last: Bool = false) async throws -> (ReviewDecision, APIClient, ReviewItem) {
        let (loaded, api, item) = try await setupDecision()
        let ticket = try XCTUnwrap(loaded.ticket)
        let after: [String: Any] = ["id": next, "label": "Next", "gating_field": field as Any? ?? NSNull(), "is_terminal": last]
        let stages: [[String: Any]] = [["id": ticket.stage, "label": "Current", "is_terminal": false], after] + (last ? [] : [["id": "done", "label": "Done", "is_terminal": true]])
        let manifest: [String: Any] = ["worker_type": ticket.workerType ?? "", "label": "Preset", "stages": stages,
            "advance": last ? [ticket.stage: next] : [ticket.stage: next, next: "done"],
            "fields": [["id": item.field, "label": "Proposal"]], "ceiling_range": [ticket.stage, next]]
        ReviewStub.state.useOlderHome(takesPlainApproval: last || field == "consequences",
                                      manifest: try JSONSerialization.data(withJSONObject: ["worker_types": [manifest]]))
        let decision = ReviewDecision(), exact = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
            waitingSince: item.waitingSince, proposalID: loaded.proposal?.proposalID)
        await decision.load(item: exact, api: api, resources: resources)
        return (decision, api, exact)
    }

    /// Risk: the press on Approve sends what the older home refuses, or the note and Send back go off with it.
    func testOlderHomeTurnsOffAnEarlyApprovalAndStillTakesTheNote() async throws {
        let (decision, api, _) = try await setupOlderHome(next: "needs_implementation", field: "implementation")
        XCTAssertEqual(decision.olderHome, "Update Regular Staff on your home first")
        XCTAssertEqual(decision.ticket?.reviewerOff, "Update Regular Staff on your home first")
        XCTAssertNil(decision.captureApproval(api: api))
        XCTAssertTrue(ReviewStub.state.protectedRequests.isEmpty)
        XCTAssertTrue(decision.ready, "Only the approval is off")
        let saved = await decision.sendBack(api: api, message: "Please split the screens")
        XCTAssertTrue(saved)
        await settle(api)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        XCTAssertEqual(Outbox.shared.entries("https://review.invalid").filter { $0.state == .failed }.count, 0)
    }

    /// Risk: the sentence blocks an approval that the older home takes, or its note stays behind.
    func testOlderHomeTakesTheLastApprovalAndTheOneBeforeConsequences() async throws {
        for (next, field, last) in [("done", nil, true), ("needs_consequences", "consequences", false)] as [(String, String?, Bool)] {
            let (decision, api, _) = try await setupOlderHome(next: next, field: field, last: last)
            XCTAssertNil(decision.olderHome)
            let ticket = try XCTUnwrap(decision.ticket)
            XCTAssertTrue(try XCTUnwrap(decision.manifest).approvesInOneTap(ticket), "There is nothing to choose")
            decision.reviewerPressed = true
            XCTAssertEqual(decision.olderHome, "Update Regular Staff on your home first", "The Reviewer button gives the reason")
            decision.revisionDraft = "Merge it today"
            let captured = try XCTUnwrap(decision.captureApproval(api: api))
            let saved = await decision.approve(captured, api: api)
            XCTAssertTrue(saved)
            await settle(api)
            let body = try XCTUnwrap(ReviewStub.state.protectedWrites.first?.httpBody)
            let command = try APIClient.decoder().decode(DecisionCommand.self, from: body)
            XCTAssertEqual(command.message, "Merge it today")
            XCTAssertNil(command.expectedStageReviewers, "The older home refuses a field that it does not know")
            XCTAssertEqual(Outbox.shared.entries("https://review.invalid").filter { $0.state == .failed }.count, 0)
        }
    }

    /// Risk: an approval that was saved before shows the server's words, or its line stays after
    /// the update of the home while the card is open.
    func testApprovalThatAnOlderHomeRefusedSaysSoUntilTheHomeIsUpdated() async throws {
        for carriesPlan in [false, true] {
            let (decision, api, item) = try await setupOlderHome(next: "needs_implementation", field: "implementation")
            let ticket = try XCTUnwrap(decision.ticket), proposal = try XCTUnwrap(decision.proposal), server = LocalStore.server(api.baseURL)
            decision.revisionDraft = "Keep the wide layout"
            let draftID = try XCTUnwrap(decision.revisionDraftID)
            // As build 35 saved it, or as this build saved it while the home was newer.
            let work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval, ticketID: ticket.id, proposal: proposal,
                approval: ReviewApproval(proposalID: proposal.proposalID, nextCeiling: nil, nextHolder: nil,
                    expectedStageReviewers: carriesPlan ? [ticket.stage: ticket.ceilingHolder] : nil),
                guidance: "Keep the wide layout", draftID: draftID, ticketTitle: ticket.title, proposalFieldLabel: "Proposal")
            let frozen = try await Outbox.shared.prepareDecision(work, server: server, noteCapturedAt: .now, attachmentsCapturedAt: .now)
            try await Outbox.shared.saveDecision(frozen, proposal: proposal, api: api) {}
            await settle(api)
            let saved = try XCTUnwrap(LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: ticket.id).last)
            XCTAssertTrue(saved.refused)
            let refusal = try XCTUnwrap(ReviewSavedWork.refusals([saved], live: [item], title: { _ in nil }).first?.decision)

            let card = ReviewDecision()
            card.restoreRefusedNote(api: api, item: item)
            await card.load(item: item, api: api, resources: resources)
            XCTAssertEqual(refusal.shown(on: card.ticket)?.title(ends: false), "Not approved")
            XCTAssertEqual(refusal.shown(on: card.ticket)?.text, "Update Regular Staff on your home first")
            XCTAssertNil(card.error)
            XCTAssertEqual(card.revisionDraft, "Keep the wide layout")

            ReviewStub.state.updateHome()
            await card.load(item: item, api: api, resources: resources)
            // These words can also come from a home with review plans, about a field of a later app.
            XCTAssertEqual(refusal.shown(on: card.ticket)?.text, carriesPlan ? "Regular Staff couldn’t save it." : nil)
            XCTAssertEqual(refusal.reason(ReturnedDecision.decided, on: card.ticket), "The proposal was already decided.", "The real reason stays")
            XCTAssertNil(card.olderHome)
            XCTAssertNil(card.error)
            XCTAssertEqual(card.revisionDraft, "Keep the wide layout")
            let again = await card.approve(try XCTUnwrap(card.captureApproval(api: api)), api: api)
            XCTAssertTrue(again)
            await settle(api)
            XCTAssertEqual(try LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: ticket.id).last?.state, "sent")
        }
    }

    /// Risk: a card that Review read ahead keeps Approve off after the home is updated, because
    /// its Ticket did not change.
    func testACardReadAheadFromAnOlderHomeIsReadAgain() async throws {
        let (decision, api, item) = try await setupOlderHome(next: "needs_implementation", field: "implementation")
        XCTAssertNotNil(decision.approvalOff)
        XCTAssertFalse(decision.isReadAhead)
        ReviewStub.state.updateHome()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertNil(decision.approvalOff)
        XCTAssertTrue(decision.isReadAhead)
    }

    /// Risk: a plan with no Reviewer in it reads as an older home, and Approve goes off on a home that takes it.
    func testAnEmptyReviewPlanIsNotAnOlderHome() async throws {
        let (decision, _, _) = try await setupDecision()
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("ticket-full")) as? [String: Any])
        object["stage_reviewers"] = [String: Any]()
        let ticket = try APIClient.decoder().decode(TicketDetail.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNil(ticket.reviewerOff)
        XCTAssertNil(try XCTUnwrap(decision.manifest).approvalOff(ticket))
        object["stage_reviewers"] = nil
        let older = try APIClient.decoder().decode(TicketDetail.self, from: JSONSerialization.data(withJSONObject: object))
        XCTAssertNotNil(try XCTUnwrap(decision.manifest).approvalOff(older))
    }

    /// Risk: a card that was read early reads its Ticket again when it opens, or keeps the plan from
    /// before a change.
    func testAnOpeningCardReadsNothingAndTakesAChangedPlan() async throws {
        let (decision, api, item) = try await setupDecision()
        let bodies = ReviewStub.state.sharedTicketReads, reads = ReviewStub.state.scopeTicketReads.count
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertEqual(ReviewStub.state.sharedTicketReads, bodies, "The version did not move, so only the version was asked")
        XCTAssertEqual(ReviewStub.state.scopeTicketReads.count, reads)

        let copy = resources.handle(TicketResources.detail(item.ticketId))
        let owner = Principal(kind: "owner", id: "owner"), stage = try XCTUnwrap(decision.ticket?.stage)
        let answer = ["kind": owner.kind, "id": owner.id]
        ReviewStub.state.change(["stage_reviewers": [stage: answer, "needs_implementation": answer]])
        copy.acquire(); defer { copy.release() }
        await copy.revalidate()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertEqual(decision.ticket?.stageReviewers, [stage: owner, "needs_implementation": owner])

        ReviewStub.state.failNextTicketRead()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertTrue(decision.ready)
    }

    func testReadOnlyApprovalIgnoresLegacyEditsAndCarriesExactProposalIDAndNextGate() async throws {
        let (original, api, item) = try await setupDecision()
        let proposalID = try XCTUnwrap(original.proposal?.proposalID)
        let identity = DecisionGuidance.draftIdentity(ticketID: item.ticketId, proposal: try XCTUnwrap(original.proposal))
        LocalStore.shared.saveDraft("An old proposal edit", server: "https://review.invalid", id: identity + ":edit")
        let decision = ReviewDecision()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertEqual(decision.approvalStages.map(\.id), decision.manifest?.stages.map(\.id) ?? [])
        XCTAssertEqual(decision.nextStage, "needs_implementation")
        let accepted = await approve(decision, api: api, ceiling: "done", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(accepted)
        await settle(api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        XCTAssertTrue(request.url!.path.contains("/decision-operations/"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
        XCTAssertEqual(body["proposal_id"] as? Int, proposalID)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(request.httpBody))
        XCTAssertEqual(command.decision, "approve")
        XCTAssertEqual(command.field, "wireframe")
        XCTAssertNil(body["edited_body"], "Read-only proposals never submit edited_body")
        XCTAssertEqual(command.nextCeiling, "done")
        XCTAssertEqual(command.nextHolder?.kind, "owner")
        XCTAssertEqual(command.nextHolder?.id, "owner")
        let saved = try XCTUnwrap(Outbox.shared.entries("https://review.invalid").last)
        XCTAssertEqual(saved.ticketTitle, decision.ticket?.title)
        XCTAssertEqual(saved.proposalFieldLabel, "Proposal")
        XCTAssertEqual(saved.protectedDecisionBody, request.httpBody)
        XCTAssertNil(saved.proposal); XCTAssertNil(saved.approval); XCTAssertNil(saved.guidance)
        // Previously saved operations omit both optional attribution fields.
        var legacy = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(saved)) as? [String: Any])
        legacy.removeValue(forKey: "ticketTitle"); legacy.removeValue(forKey: "proposalFieldLabel")
        let restored = try JSONDecoder().decode(PendingWork.self, from: JSONSerialization.data(withJSONObject: legacy))
        XCTAssertEqual(restored.ticketID, saved.ticketID)
        XCTAssertNil(restored.ticketTitle)
        let repeated = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertFalse(repeated)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)

    }

    func testReviewerChoicesFollowAssignmentEvenWhenTheCurrentReviewerIsStale() throws {
        let data = try fixture("ticket-full")
        let owner = Principal(kind: "owner", id: "owner")
        let chief = Principal(kind: "chief", id: "chief")
        let ticket = try APIClient.decoder().decode(TicketDetail.self, from: data)
        let manager = Principal(kind: "manager", id: try XCTUnwrap(ticket.managerId))
        XCTAssertEqual(ticket.holders, [owner, manager])
        XCTAssertEqual(ticket.reviewerRole(manager), "Manager")

        var record = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        record["manager"] = ["kind": "chief", "id": "chief"]
        record["manager_id"] = nil
        record["manager_title"] = nil
        record["ceiling_holder"] = ["kind": "manager", "id": manager.id]
        let moved = try APIClient.decoder().decode(TicketDetail.self, from: JSONSerialization.data(withJSONObject: record))
        XCTAssertEqual(moved.holders, [owner, chief])
        XCTAssertEqual(moved.reviewerRole, "Manager")
    }

    func testScopeChoiceAndReviewerOnlyChangeReadBackWithoutApprovingProposal() async throws {
        let (decision, api, _) = try await setupDecision()
        let ticket = try XCTUnwrap(decision.ticket)
        let proposal = try XCTUnwrap(decision.proposal)
        let policy = try APIClient.decoder().decode(ReviewWorkerManifest.self, from: Data("""
        {"stages":[{"id":"earlier","label":"Earlier"},{"id":"waiting","label":"Waiting"},{"id":"next","label":"Next"},{"id":"done","label":"Done"}],"advance":{"waiting":"next"},"fields":[],"ceiling_range":["earlier","waiting","next","done"]}
        """.utf8))
        XCTAssertFalse(policy.selectionApprovesPending(ceiling: "earlier", waitingStage: "waiting"))
        XCTAssertFalse(policy.selectionApprovesPending(ceiling: "waiting", waitingStage: "waiting"))
        XCTAssertTrue(policy.selectionApprovesPending(ceiling: "next", waitingStage: "waiting"))
        XCTAssertTrue(policy.selectionApprovesPending(ceiling: "done", waitingStage: "waiting"))
        XCTAssertEqual(policy.approvalStages(after: "waiting").map(\.id), ["next", "done"], "The approve sheet offers only stages that approve the waiting proposal")
        decision.revisionDraft = "Keep this proposal note"
        let readCount = ReviewStub.state.scopeTicketReads.count
        let firstRead = try await decision.scopeChange.save(api: api, ticket: ticket, holder: ticket.ceilingHolder)
        let current = try XCTUnwrap(firstRead)
        decision.acceptScopeRead(current)
        XCTAssertEqual(current.ceiling, ticket.stage)
        XCTAssertEqual(current.pendingProposal?.proposalID, proposal.proposalID)
        let captured = try XCTUnwrap(decision.captureApproval(api: api))
        let guidance = try XCTUnwrap(captured.guidance)
        XCTAssertEqual(ReviewStub.state.scopeTicketReads.count, readCount + 2, "One read before the write and one after it")
        let readRequest = try XCTUnwrap(ReviewStub.state.scopeTicketReads.last)
        XCTAssertEqual(readRequest.cachePolicy, .reloadIgnoringLocalCacheData)
        XCTAssertTrue(readRequest.url!.query!.contains("detail=full"))
        let scopeWrite = try XCTUnwrap(ReviewStub.state.writes.last)
        XCTAssertEqual(scopeWrite.httpMethod, "PATCH")
        let scopeBody = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(scopeWrite.httpBody)) as? [String: Any])
        XCTAssertEqual(Set(scopeBody.keys), Set(["stage_reviewers", "expected_stage_reviewers"]))

        let secondRead = try await decision.scopeChange.save(api: api, ticket: current, holder: ticket.manager)
        let reviewerOnly = try XCTUnwrap(secondRead)
        XCTAssertEqual(reviewerOnly.ceiling, current.ceiling)
        XCTAssertEqual(reviewerOnly.ceilingHolder, ticket.manager)
        let handedOff = try XCTUnwrap(reviewerOnly.pendingProposal)
        XCTAssertEqual(handedOff.proposalID, proposal.proposalID + 1)
        XCTAssertEqual(handedOff.body, proposal.body)
        decision.acceptScopeRead(reviewerOnly)
        let transferred = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: handedOff) + ":guidance"
        XCTAssertEqual(LocalStore.shared.draft(server: guidance.server, id: transferred), decision.revisionDraft)
        XCTAssertTrue(decision.changed)
        XCTAssertFalse(decision.ready)
        XCTAssertFalse(decision.resolved)
        let approved = await decision.approve(captured, api: api, ceiling: "needs_implementation", holder: ticket.ceilingHolder)
        XCTAssertFalse(approved)
        XCTAssertEqual(decision.revisionDraft, "Keep this proposal note")
        XCTAssertEqual(LocalStore.shared.draft(server: guidance.server, id: guidance.draftID), decision.revisionDraft)

        let reviewerWrite = try XCTUnwrap(ReviewStub.state.writes.last)
        let reviewerBody = try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(reviewerWrite.httpBody)) as? [String: Any])
        XCTAssertNil(reviewerBody["ceiling"])
        XCTAssertTrue(ReviewStub.state.protectedWrites.isEmpty)
        XCTAssertTrue(Outbox.shared.entries("https://review.invalid").isEmpty)

        // Risk: the write is saved, only the read after it is lost, and the sheet says "Not done".
        ReviewStub.state.failNextTicketRead(after: 1)
        let unread = try await decision.scopeChange.save(api: api, ticket: reviewerOnly, holder: ticket.ceilingHolder)
        XCTAssertNil(unread)
        XCTAssertEqual(ReviewStub.state.writes.count, 3)
    }

    /// Risk: an older home refuses the whole move because of a key it does not know, a note goes where
    /// the server refuses it, a move takes a proposal that the User did not read, or a lost move counts
    /// as saved and its note is cleared.
    func testReviewMovesWithItsNoteAndNeverWithAnUnreadProposal() async throws {
        let (decision, api, _) = try await setupDecision()
        let old = try XCTUnwrap(decision.ticket)
        let owner = Principal(kind: "owner", id: "owner")
        func lastBody() throws -> [String: Any] {
            let write = try XCTUnwrap(ReviewStub.state.writes.last)
            return try XCTUnwrap(JSONSerialization.jsonObject(with: XCTUnwrap(write.httpBody)) as? [String: Any])
        }
        XCTAssertEqual(old.reviewNote, .unsupported)
        _ = try await decision.scopeChange.save(api: api, ticket: old, holder: old.manager, note: "Do the totals match?")
        XCTAssertNil(try lastBody()["review_note"])

        ReviewStub.state.setReviewNote("Do the totals match?")
        let asked = try await api.ticket(old.id)
        XCTAssertEqual(asked.reviewNote, .text("Do the totals match?"))
        let back = try await decision.scopeChange.save(api: api, ticket: asked, holder: owner, note: "Not sent")
        XCTAssertNil(try lastBody()["review_note"])
        XCTAssertEqual(back?.currentReviewer, owner)

        ReviewStub.state.setReviewNote(nil)
        let ticket = try await api.ticket(old.id)
        XCTAssertEqual(ticket.reviewNote, .empty)
        let writes = ReviewStub.state.writes.count
        ReviewStub.state.failNextTicketRead(.timedOut)
        do { _ = try await decision.scopeChange.save(api: api, ticket: ticket, holder: ticket.manager, note: "Kept"); XCTFail("Nothing was read") }
        catch { XCTAssertEqual(ServerActionFailure.message(error), ServerActionFailure.notDone) }
        ReviewStub.state.replaceProposal()
        do { _ = try await decision.scopeChange.save(api: api, ticket: ticket, holder: ticket.manager, note: "Kept"); XCTFail("The proposal is new") }
        catch { XCTAssertEqual(error.localizedDescription, DecisionScopeChange.changedMessage) }
        XCTAssertEqual(ReviewStub.state.writes.count, writes)

        let read = try await api.ticket(old.id)
        _ = try await decision.scopeChange.save(api: api, ticket: read, holder: read.manager, note: " Check the export. ")
        XCTAssertEqual(try lastBody()["review_note"] as? String, "Check the export.")
        _ = try await decision.scopeChange.save(api: api, ticket: api.ticket(old.id), holder: owner)
        let mine = try await api.ticket(old.id)
        _ = try await decision.scopeChange.save(api: api, ticket: mine, holder: mine.manager, note: "  ")
        XCTAssertNil(try lastBody()["review_note"])

        var home = try await api.ticket(old.id)
        XCTAssertNotEqual(home.pendingProposal?.proposalID, mine.pendingProposal?.proposalID)
        XCTAssertTrue(DecisionScopeChange.moved(mine, to: mine.manager, in: home))
        ReviewStub.state.fileNextStage()
        home = try await api.ticket(old.id)
        XCTAssertEqual(home.currentReviewer, mine.manager)
        XCTAssertFalse(DecisionScopeChange.moved(mine, to: mine.manager, in: home))
    }

    /// Risk: a move and an approval of one proposal go out together.
    func testReviewerWaitsForASavedDecisionOfTheSameProposal() async throws {
        let (decision, api, _) = try await setupDecision()
        let ticket = try XCTUnwrap(decision.ticket), proposal = try XCTUnwrap(decision.proposal)
        let server = LocalStore.server(api.baseURL)
        func held(_ number: Int) -> Bool {
            DecisionGuidance.reviewerHeld(store: .shared, server: server, ticketID: ticket.id,
                proposal: TicketProposal(field: proposal.field, body: proposal.body, proposedBy: proposal.proposedBy,
                                         createdAt: proposal.createdAt, proposalID: number))
        }
        XCTAssertFalse(held(proposal.proposalID))
        try LocalStore.shared.outgoing.enqueue(PendingWork(id: "waits", created: .now, kind: .approval, ticketID: ticket.id,
            proposal: proposal), server: server)
        XCTAssertTrue(held(proposal.proposalID))
        XCTAssertFalse(held(proposal.proposalID + 1))
    }

    /// Risk: a reviewer change leaves the note's files under the old number, where no screen
    /// shows them. A file still in preparation at that moment must follow too. A note that a
    /// saved send already holds stays where it is.
    func testReviewerChangeCarriesFilesAndAFileStillInPreparation() async throws {
        let (decision, api, _) = try await setupDecision()
        let ticket = try XCTUnwrap(decision.ticket), proposal = try XCTUnwrap(decision.proposal)
        let server = LocalStore.server(api.baseURL)
        func handedOff(_ steps: Int) -> TicketProposal {
            TicketProposal(field: proposal.field, body: proposal.body, proposedBy: proposal.proposedBy,
                           createdAt: proposal.createdAt, proposalID: proposal.proposalID + steps)
        }
        func files(_ proposal: TicketProposal) throws -> [String?] {
            let id = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: proposal) + ":guidance"
            guard let saved = try LocalStore.shared.record(server: server, kind: "attachments", id: id) else { return [] }
            return try JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload).map(\.fileName)
        }
        let attached = await decision.noteAttachments.attach(Data("Map".utf8), type: .plainText, fileName: "map.txt")
        XCTAssertTrue(attached)
        let started = expectation(description: "The second file is in preparation"), release = DispatchSemaphore(value: 0)
        let late = Task {
            await decision.noteAttachments.attachFile(URL(fileURLWithPath: "/late.txt"), type: .plainText, fileSize: { _ in 4 }, copy: { _, copy in
                started.fulfill(); release.wait(); try Data("Late".utf8).write(to: copy)
            })
        }
        await fulfillment(of: [started], timeout: 5)
        XCTAssertEqual(DecisionGuidance.restoreNote(server: server, ticketID: ticket.id, proposal: handedOff(1)), "")
        XCTAssertEqual(try files(handedOff(1)), ["map.txt"])
        release.signal()
        let accepted = await late.value
        XCTAssertTrue(accepted)
        XCTAssertEqual(try files(handedOff(1)), ["map.txt", "late.txt"])

        let held = DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: handedOff(1)) + ":guidance"
        try LocalStore.shared.outgoing.enqueue(PendingWork(id: "held", created: .now, kind: .sendBack, ticketID: ticket.id,
            proposal: handedOff(1), draftID: held), server: server)
        _ = DecisionGuidance.restoreNote(server: server, ticketID: ticket.id, proposal: handedOff(2))
        XCTAssertEqual(try files(handedOff(2)), [])
    }

    /// Risk: the line of an ended card names a decision on another proposal.
    func testTheLineSaysWhoDecidedThisProposal() async throws {
        let (decision, _, item) = try await setupDecision()
        var ticket = try XCTUnwrap(decision.ticket)
        let card = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title, waitingSince: item.waitingSince, proposalID: 5)
        func line(_ verb: String, _ kind: String, _ label: String, id: Int = 5) -> String {
            ticket.decision = .init(decision: verb, proposalId: id, actor: Principal(kind: kind, id: kind), actorLabel: label)
            return ticket.howEnded(card)
        }
        XCTAssertEqual(line("approve", "owner", "You"), "You approved this on another device.")
        XCTAssertEqual(line("send_back", "chief", "The Boss"), "The Boss sent this back.")
        XCTAssertEqual(line("approve", "owner", "You", id: 7), ReviewNotice.notWaiting)
    }

    /// Risk: the Worker files again under a half-typed note, and the note stays with the old version.
    func testANewVersionTakesTheNoteAndAnEndedCardLeavesItInTheMessageBox() async throws {
        let (decision, api, _) = try await setupDecision()
        let body = try XCTUnwrap(decision.proposal)
        let ticketID = "refiled-\(UUID().uuidString)", server = LocalStore.server(api.baseURL), store = LocalStore.shared
        func filed(_ at: Double, _ number: Int) -> TicketProposal {
            TicketProposal(field: body.field, body: "Version \(number)", proposedBy: body.proposedBy, createdAt: at, proposalID: number)
        }
        func draftID(_ proposal: TicketProposal) -> String { DecisionGuidance.draftIdentity(ticketID: ticketID, proposal: proposal) + ":guidance" }
        func open(_ proposal: TicketProposal) -> String? {
            _ = DecisionGuidance.restoreNote(server: server, ticketID: ticketID, proposal: proposal)
            return store.draft(server: server, id: draftID(proposal))
        }
        let old = filed(100, 1), new = filed(200, 2)
        _ = open(old)
        store.saveDraft("Half a no", server: server, id: draftID(old))
        let map = ConversationSend.Piece(piece: "file", data: "TWFw", mediaType: "text/plain", fileName: "map.txt")
        try store.put(server: server, kind: "attachments", id: draftID(old), data: JSONEncoder().encode([map]))
        XCTAssertEqual(open(new), "Half a no")
        XCTAssertEqual(store.draft(server: server, id: draftID(old)) ?? "", "", "One note, in one place")
        XCTAssertEqual(open(new), "Half a no", "A second read keeps it")
        // An older version that opens late takes nothing back.
        XCTAssertEqual(open(old) ?? "", "")
        XCTAssertEqual(open(new), "Half a no")

        let note = ComposerDraft()
        note.restore(owner: .ticket(ticketID), api: api, draftID: draftID(new))
        let box = "conversation:" + ConversationOwner.ticket(ticketID).savedName
        store.saveDraft("Already here", server: server, id: box)
        note.moveToMessageBox(of: .ticket(ticketID))
        XCTAssertEqual(store.draft(server: server, id: box), "Already here\n\nHalf a no")
        let files = try XCTUnwrap(store.record(server: server, kind: "attachments", id: box))
        XCTAssertEqual(try JSONDecoder().decode([ConversationSend.Piece].self, from: files.payload).map(\.fileName), ["map.txt"])
        XCTAssertEqual(store.draft(server: server, id: draftID(new)) ?? "", "")
        XCTAssertTrue(note.attachments.isEmpty)
    }

    /// Risk: the reviewer changes while a photo or a video is in preparation. The photo is lost,
    /// or the decision goes out without the video, because the page forgets both.
    func testAPhotoAndAVideoInPreparationFollowTheirNoteToANewReviewer() async throws {
        let (decision, api, _) = try await setupDecision()
        let ticket = try XCTUnwrap(decision.ticket), proposal = try XCTUnwrap(decision.proposal)
        // The shared store remembers each move for the whole run, so this note has its own number.
        let next = TicketProposal(field: proposal.field, body: proposal.body, proposedBy: proposal.proposedBy,
                                  createdAt: proposal.createdAt, proposalID: proposal.proposalID + 10)
        let note = decision.noteAttachments
        let source = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".mov")
        try Data([1, 2, 3]).write(to: source)
        defer { try? FileManager.default.removeItem(at: source) }
        let bytes = try ConversationTests.jpegPhoto(size: 16)
        let (gate, open) = AsyncStream<Void>.makeStream()
        let started = expectation(description: "Both files are in preparation")
        started.expectedFulfillmentCount = 2
        let photo = Task { await note.attachPhoto(fileName: "Picture.jpg", type: .jpeg) { started.fulfill(); for await _ in gate { break }; return bytes } }
        let (videoGate, openVideo) = AsyncStream<Void>.makeStream()
        let video = Task { await note.attachVideo(fileName: "clip.mov", load: { started.fulfill(); for await _ in videoGate { break }; return source }) }
        await fulfillment(of: [started], timeout: 5)

        _ = DecisionGuidance.restoreNote(server: LocalStore.server(api.baseURL), ticketID: ticket.id, proposal: next)
        note.restore(owner: .ticket(ticket.id), api: api,
                     draftID: DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: next) + ":guidance")
        XCTAssertTrue(note.preparingPhoto, "The note still waits for its files")
        do { _ = try await note.preparedContent(); XCTFail("No decision leaves without a file that is in preparation") }
        catch { XCTAssertTrue(error is CancellationError) }
        open.yield(); openVideo.yield()
        let kept = await photo.value, keptVideo = await video.value
        XCTAssertTrue(kept)
        XCTAssertTrue(keptVideo)
        XCTAssertFalse(note.preparingPhoto)
        XCTAssertEqual(Set(note.attachments.map(\.fileName)), ["Picture.jpg", "clip.mov"])
        for file in note.attachments.compactMap(\.savedFile) { try? FileManager.default.removeItem(at: file.fileURL) }
    }

    /// Risk: one dictation leaves its finished row beside the note for a day. Read as work that
    /// holds the draft, it stops the note from following a reviewer change, and no later load
    /// tries again. A recording that still waits must stop the note only until it finishes.
    func testReviewerChangeCarriesADictatedNoteOnceItsRecordingIsFinished() async throws {
        let (decision, api, _) = try await setupDecision()
        let proposal = try XCTUnwrap(decision.proposal)
        // The shared store remembers each move for the whole run, so this note has its own Ticket.
        let ticketID = "dictated-\(UUID().uuidString)"
        let server = LocalStore.server(api.baseURL), outgoing = try LocalStore.shared.outgoing
        func handedOff(_ steps: Int) -> TicketProposal {
            TicketProposal(field: proposal.field, body: proposal.body, proposedBy: proposal.proposedBy,
                           createdAt: proposal.createdAt, proposalID: proposal.proposalID + steps)
        }
        func draftID(_ steps: Int) -> String { DecisionGuidance.draftIdentity(ticketID: ticketID, proposal: handedOff(steps)) + ":guidance" }
        func load(_ steps: Int) -> String { DecisionGuidance.restoreNote(server: server, ticketID: ticketID, proposal: handedOff(steps)) }
        func files(_ steps: Int) throws -> [String?] {
            guard let saved = try LocalStore.shared.record(server: server, kind: "attachments", id: draftID(steps)) else { return [] }
            return try JSONDecoder().decode([ConversationSend.Piece].self, from: saved.payload).map(\.fileName)
        }
        func record(_ id: String, _ steps: Int) throws {
            try outgoing.enqueue(PendingWork(id: id, created: .now, kind: .voice, audioFile: id + ".m4a", draftID: draftID(steps)), server: server)
        }
        let map = ConversationSend.Piece(piece: "file", data: "TWFw", mediaType: "text/plain", fileName: "map.txt")
        XCTAssertEqual(load(0), "")
        try LocalStore.shared.put(server: server, kind: "attachments", id: draftID(0), data: JSONEncoder().encode([map]))
        try record("finished", 0)
        try outgoing.finishVoice(server: server, id: "finished", transcript: "Dictated words")
        XCTAssertEqual(load(1), "Dictated words", "A finished recording does not hold the note")
        XCTAssertEqual(try files(1), ["map.txt"])

        try record("waiting", 1)
        XCTAssertEqual(load(2), "", "The note waits for its recording")
        XCTAssertEqual(try files(2), [])
        try outgoing.finishVoice(server: server, id: "waiting", transcript: "More words")
        XCTAssertEqual(load(2), "Dictated words More words", "A later load tries again")
        XCTAssertEqual(try files(2), ["map.txt"])

        try record("held", 2)
        XCTAssertEqual(load(3), "")
        LocalStore.shared.saveDraft("Newer words", server: server, id: draftID(3))
        XCTAssertEqual(load(4), "Newer words")
    }

    func testApprovalSendsOnlyTheDisplayedGuidanceSnapshotAndPreservesNewerDraft() async throws {
        let (decision, api, _) = try await setupDecision()
        let note = "  Keep the full note.\n\nInclude Unicode 🪶.  \n"
        decision.revisionDraft = note
        let captured = try XCTUnwrap(decision.captureApproval(api: api))
        let displayed = try XCTUnwrap(captured.guidance)
        XCTAssertEqual(displayed.text, note)
        let draftID = try XCTUnwrap(decision.revisionDraftID)
        decision.revisionDraft = "A newer draft after the tap"
        let accepted = await decision.approve(captured, api: api)
        XCTAssertTrue(accepted)
        await settle(api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(request.httpBody))
        XCTAssertNil(command.nextCeiling)
        XCTAssertNil(command.nextHolder)
        let plan = try XCTUnwrap(command.expectedStageReviewers)
        XCTAssertEqual(plan, captured.ticket.stageReviewers)
        XCTAssertTrue(plan.keys.contains("needs_implementation"))
        XCTAssertEqual(command.message, displayed.text, "Only the note at the tap enters the request")
        XCTAssertEqual(LocalStore.shared.draft(server: displayed.server, id: draftID), "A newer draft after the tap")
        XCTAssertTrue(ReviewStub.state.writes.isEmpty, "Approval notes never use a separate chat send")
    }

    /// Risk: answers from the HTML of a proposal do not go with the decision, or the sent note stays in the box.
    func testAnswersGoUnderTheNoteAndTheNoteStillClears() async throws {
        let (decision, api, item) = try await setupDecision()
        let server = LocalStore.server(api.baseURL)
        let message = try XCTUnwrap(PageAnswers.Message(["first": true, "form": 1, "hidden": ["Poster"], "title": "Settings\n\nDelete it", "initial": [["Layout", [String]()] as [Any], ["Name", [""]] as [Any], ["Poster", ["7"]] as [Any]],
            "fields": [["Layout", ["Cards"]] as [Any], ["Name", ["One\nTwo\u{202E}"]] as [Any], ["Poster", ["7"]] as [Any]]]))
        let scope = AnswersScope(server: server, ticketID: item.ticketId, proposal: try XCTUnwrap(decision.proposal))
        KeptAnswers.shared.hear(message, in: scope, page: "a", name: "a.html")
        // The other tests use the same proposal.
        defer { KeptAnswers.shared.hear(PageAnswers.Message(["form": 0, "hidden": [String](), "title": "", "initial": [[Any]](), "fields": [[Any]]()])!, in: scope, page: "a", name: "") }
        decision.revisionDraft = "Go on"
        let answers = KeptAnswers.shared.summary(scope)
        XCTAssertEqual(answers.sections, [.init(title: "Settings Delete it", answers: [
            .init(name: "Layout", words: "Cards"), .init(name: "Name", words: "One\nTwo[U+202E]")
        ])])
        let draftID = try XCTUnwrap(decision.revisionDraftID)
        let accepted = await decision.approve(try XCTUnwrap(decision.captureApproval(api: api)), api: api)
        XCTAssertTrue(accepted)
        await settle(api)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(ReviewStub.state.protectedWrites.first?.httpBody))
        XCTAssertEqual(command.message, "Go on\n\n" + answers.text)
        XCTAssertEqual(command.message, "Go on\n\nAnswers in “Settings Delete it”:\n- Layout: Cards\n- Name: One\n  Two\u{202E}")
        XCTAssertEqual(LocalStore.shared.draft(server: server, id: draftID), "")
    }

    func testPreviewAndDecisionFollowFoldedCardOrderDespiteLatePages() throws {
        var proposal = TicketProposal(field: "plan", body: "[First](/z?shown=named)\n\n![Second](/a)", proposedBy: "worker", createdAt: 1, proposalID: 1)
        XCTAssertEqual(proposal.answerPages, ["/z", "/a"])
        proposal.card = ProposalCard(structure: [.init(id: "a", kind: .html, label: "A"), .init(id: "z", kind: .html, label: "Z")],
            design: .object(["layout": .array([.object(["fold": .string("More"), "parts": .array([.string("z")])])])]),
            values: ["a": .object(["address": .string("/a")]), "z": .object(["address": .string("/z")])], editedAt: nil)
        let scope = AnswersScope(server: "example", ticketID: "order", proposal: proposal)
        defer { KeptAnswers.shared.forget(scope) }
        for (page, part) in [("/a", 1), ("/z", 10), ("/z", 2)] {
            let message = try XCTUnwrap(PageAnswers.Message(["form": 1, "hidden": [String](), "initial": [[Any]](),
                "part": part, "title": page, "fields": [["Size", [String(part)]] as [Any]]]))
            KeptAnswers.shared.hear(message, in: scope, page: page, name: "")
        }
        let answers = KeptAnswers.shared.summary(server: "example", ticketID: "order", proposal: proposal)
        XCTAssertEqual(answers.sections.flatMap(\.answers).map(\.words), ["2", "10", "1"])
        XCTAssertEqual(answers.text, "Answers in “/z”:\n- Size: 2\n\nAnswers in “/z”:\n- Size: 10\n\nAnswers in “/a”:\n- Size: 1")
    }

    func testAPressKeepsTheWordsFromItsStart() {
        let start = Date(timeIntervalSince1970: 0)
        var press = PressedWords()
        press.press(true, words: "A")
        XCTAssertTrue(press.take(shown: "A", now: "A"))
        press.press(true, words: "A")
        XCTAssertFalse(press.take(shown: "B", now: "B"))
        XCTAssertTrue(press.take(shown: "B", now: "B"))
        XCTAssertFalse(press.take(shown: "B", now: "C"))
        press.press(true, words: "A"); press.press(false, words: "B", at: start)
        XCTAssertFalse(press.take(shown: "B", now: "B", at: start))
        press.press(true, words: "A"); press.press(false, words: "A", at: start)
        XCTAssertTrue(press.take(shown: "B", now: "B", at: start.addingTimeInterval(5)))
    }

    func testApprovalReceiptKeepsANewerVersionWithTheSameWordsAndFiles() async throws {
        let (decision, api, _) = try await setupDecision()
        let note = "Keep these words"
        decision.revisionDraft = note
        let captured = try XCTUnwrap(decision.captureApproval(api: api))
        let draftID = try XCTUnwrap(captured.guidance?.draftID)
        let piece = ConversationSend.Piece(piece: "image", data: "AQID", mediaType: "image/jpeg")
        let files = try JSONEncoder().encode([piece])
        decision.revisionDraft = "An edit"
        decision.revisionDraft = note

        let server = captured.server
        let store = Outbox.shared.store
        try store.put(server: server, kind: "attachments", id: draftID, data: files)
        let proposal = captured.proposal
        var work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval,
            ticketID: captured.ticket.id, proposal: proposal,
            approval: ReviewApproval(proposalID: proposal.proposalID, nextCeiling: "needs_implementation",
                nextHolder: .init(kind: "owner", id: "owner"), expectedStageReviewers: captured.ticket.stageReviewers),
            guidance: note, draftID: draftID)
        work.decisionAttachments = [piece]
        let frozen = try await Outbox.shared.prepareDecision(work, server: server,
            noteCapturedAt: try XCTUnwrap(captured.guidance?.capturedAt), attachmentsCapturedAt: work.created)
        XCTAssertNil(frozen.decisionDraftUpdatedAt)
        XCTAssertNotNil(frozen.decisionAttachmentVersion?.updatedAt)
        try store.put(server: server, kind: "attachments", id: draftID, data: Data("[]".utf8))
        try store.put(server: server, kind: "attachments", id: draftID, data: files)
        try await Outbox.shared.saveDecision(frozen, proposal: proposal, api: api, didSave: {})
        await settle(api)
        let saved = try XCTUnwrap(Outbox.shared.work(server, id: work.id))
        XCTAssertEqual(saved.state, .sent)
        XCTAssertEqual(store.draft(server: server, id: draftID), note)
        XCTAssertEqual(try store.record(server: server, kind: "attachments", id: draftID)?.payload, files)
    }

    func testApprovalDoesNotInferANoteFromHiddenGuidance() async throws {
        let (decision, api, _) = try await setupDecision()
        decision.revisionDraft = "A saved note that no approval sheet displays"
        let draftID = try XCTUnwrap(decision.revisionDraftID)
        let accepted = await approve(decision, api: api, ceiling: "needs_implementation", holder: .init(kind: "owner", id: "owner"))
        XCTAssertTrue(accepted)
        await settle(api)
        let work = try XCTUnwrap(Outbox.shared.entries("https://review.invalid").last)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(work.protectedDecisionBody))
        XCTAssertNil(command.message)
        XCTAssertNil(work.draftID)
        XCTAssertEqual(LocalStore.shared.draft(server: "https://review.invalid", id: draftID), decision.revisionDraft)
    }

    func testApprovalGuidanceCannotCrossServerOrProposalIdentity() async throws {
        let (decision, api, item) = try await setupDecision()
        decision.revisionDraft = "Visible guidance"
        let captured = try XCTUnwrap(decision.captureApproval(api: api))
        let displayed = try XCTUnwrap(captured.guidance)
        let proposal = try XCTUnwrap(decision.proposal)
        XCTAssertNil(DecisionGuidance.capture(text: displayed.text, server: displayed.server, ticketID: displayed.ticketID,
            proposal: proposal, loadedServer: "https://other.invalid", loadedDraftID: displayed.draftID))
        XCTAssertNil(DecisionGuidance.capture(text: displayed.text, server: displayed.server, ticketID: displayed.ticketID,
            proposal: proposal, loadedServer: displayed.server, loadedDraftID: "an old proposal"))
        let other = APIClient(baseURL: URL(string: "https://other.invalid")!)
        let foreign = await approve(decision, api: other, ceiling: "needs_implementation", holder: .init(kind: "owner", id: "owner"), captured: captured)
        XCTAssertFalse(foreign)
        ReviewStub.state.bumpProposalID()
        await decision.load(item: item, api: api, resources: resources, discardDraft: true)
        let stale = await approve(decision, api: api, ceiling: "needs_implementation", holder: .init(kind: "owner", id: "owner"), captured: captured)
        XCTAssertFalse(stale)
        XCTAssertTrue(ReviewStub.state.protectedWrites.isEmpty)
        XCTAssertEqual(LocalStore.shared.draft(server: displayed.server, id: displayed.draftID), displayed.text)
    }

    func testChangedProposalKeepsDraftAndCannotBeSentBackOrApproved() async throws {
        let (decision, api, item) = try await setupDecision()
        decision.revisionDraft = "Keep my unsaved note"
        let exactOld = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field,
            title: item.title, waitingSince: item.waitingSince, proposalID: try XCTUnwrap(decision.proposal?.proposalID))
        ReviewStub.state.bumpProposalID()
        await decision.load(item: item, api: api, resources: resources)
        // The copies are saved in the background; prove the saved replacement, not a still-valid A copy.
        await LocalStore.shared.flushCache()
        let strictOld = ReviewDecision()
        await strictOld.load(item: exactOld, api: api, resources: ResourceOwner(api: api))
        XCTAssertTrue(strictOld.changed, "A same-second replacement cannot bind the old queue item")
        XCTAssertNil(strictOld.ticket, "Neither cached nor live replacement may populate the old item")
        XCTAssertTrue(decision.changed)
        XCTAssertEqual(decision.revisionDraft, "Keep my unsaved note")
        let returned = await decision.sendBack(api: api, message: "Revise it")
        let approved = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertFalse(returned); XCTAssertFalse(approved)
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)
        await decision.load(item: item, api: api, resources: resources, discardDraft: true)
        XCTAssertTrue(decision.ready)
        XCTAssertEqual(decision.revisionDraft, "")
        ReviewStub.state.bumpProposalID()
        let staleGesture = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(staleGesture)
        await settle(api)
        XCTAssertEqual(Outbox.shared.entries("https://review.invalid").last?.state, .failed)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)
    }

    /// Risk: Review refuses to send back a command's proposal when the Ticket has no conversation.
    func testSendBackOfACommandNeedsNoConversation() async throws {
        let (decision, api, item) = try await setupDecision()
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("ticket-full")) as? [String: Any])
        object["conversation_id"] = nil
        object["workflow"] = ["label": "Checks", "fields": [["id": "wireframe", "label": "Checks"]],
            "advance": ["needs_wireframe": "done"], "ceiling_range": ["needs_wireframe", "done"], "stages": [
                ["id": "needs_wireframe", "label": "Checks", "gating_field": "wireframe", "is_terminal": false, "ownership_mode": "command"],
                ["id": "done", "label": "Done", "is_terminal": true]]]
        ReviewStub.state.reset(ticket: try JSONSerialization.data(withJSONObject: object), manifest: Data("{}".utf8))
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertNil(decision.ticket?.conversationId)
        let saved = await decision.sendBack(api: api, message: "Check the totals too")
        XCTAssertTrue(saved)
        await settle(api)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
    }

    func testTwoOpenCardsSaveOnlyTheFirstDecisionInEitherOrder() async throws {
        for approveFirst in [true, false] {
            let (first, api, item) = try await setupDecision()
            let second = ReviewDecision()
            await second.load(item: item, api: api, resources: resources)
            XCTAssertTrue(second.ready)
            func decide(_ card: ReviewDecision, approve: Bool) async -> Bool {
                if approve {
                    return await self.approve(card, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
                }
                return await card.sendBack(api: api, message: "Please revise")
            }
            let saved = await decide(first, approve: approveFirst)
            let duplicate = await decide(second, approve: !approveFirst)
            XCTAssertTrue(saved)
            XCTAssertFalse(duplicate, "Approve first = \(approveFirst)")
            await settle(api)
            XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        }
    }

    func testSendBackPreservesGuidanceAndRefusalKeepsSavedDecision() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.failWrites = true
        decision.revisionDraft = "  Clarify the transition.\n "
        let saved = await decision.sendBack(api: api, message: decision.revisionDraft)
        XCTAssertTrue(saved)
        await settle(api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        XCTAssertTrue(request.url!.path.contains("/decision-operations/"))
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
        try assertProtectedDecisionBody(body, named: "send_back", decision: "send_back", field: "wireframe")
        let work = try XCTUnwrap(Outbox.shared.entries("https://review.invalid").last)
        XCTAssertEqual(work.state, .failed)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(work.protectedDecisionBody))
        XCTAssertEqual(command.message, "  Clarify the transition.\n ")
        XCTAssertNil(work.proposal); XCTAssertNil(work.approval); XCTAssertNil(work.guidance)
        XCTAssertEqual(work.ticketTitle, decision.ticket?.title)
        XCTAssertEqual(work.proposalFieldLabel, "Proposal")
        XCTAssertEqual(work.note, "Not sent. The visible proposal changed; read it again before sending it back")
        let proposal = try XCTUnwrap(decision.proposal)
        let server = LocalStore.server(api.baseURL)
        for (id, ticketID, field, proposalID, created, state) in [
            ("success", item.ticketId, proposal.field, proposal.proposalID, proposal.createdAt, PendingWork.State.sent),
            ("field", item.ticketId, "other-field", proposal.proposalID, proposal.createdAt, .failed),
            ("proposal id", item.ticketId, proposal.field, proposal.proposalID + 10, proposal.createdAt, .failed),
            ("time", item.ticketId, proposal.field, proposal.proposalID, proposal.createdAt + 100, .failed),
            ("ticket", "other-ticket", proposal.field, proposal.proposalID, proposal.createdAt, .failed),
        ] {
            let other = TicketProposal(field: field, body: "Other", proposedBy: "worker", createdAt: created, proposalID: proposalID)
            try Outbox.shared.save(PendingWork(id: id, created: .now, kind: .sendBack, state: state,
                note: "Unrelated \(id)", ticketID: ticketID, proposal: other), server: server)
        }
        try Outbox.shared.save(PendingWork(id: "foreign", created: .now, kind: .sendBack, state: .failed,
            note: "Other server", ticketID: item.ticketId, proposal: proposal), server: server + "-foreign")
        defer { try? LocalStore.shared.remove(server: server + "-foreign", kind: "outbox", id: "foreign") }
        let restored = ReviewDecision()
        await restored.load(item: item, api: api, resources: resources)
        XCTAssertEqual(restored.error, work.note)
        XCTAssertEqual(restored.revisionDraft, decision.revisionDraft)
        XCTAssertTrue(restored.ready)
        ReviewStub.state.bumpProposalID()
        let replacement = ReviewDecision()
        await replacement.load(item: item, api: api, resources: resources, discardDraft: true)
        XCTAssertNil(replacement.error, "A replacement proposal must not inherit an old decision error")
        XCTAssertEqual(replacement.revisionDraft, "")

    }

    /// Risk: a refused decision's card comes back without the note and pictures the owner wrote,
    /// as when the card is rebuilt from the refusal.
    func testSendBackAcceptsAFileAloneButRejectsAnEmptyRequest() async throws {
        let (decision, api, _) = try await setupDecision()
        let empty = await decision.sendBack(api: api, message: " ")
        XCTAssertFalse(empty)
        let attached = await decision.noteAttachments.attach(Data("Map".utf8), type: .plainText, fileName: "map.txt")
        XCTAssertTrue(attached)
        let saved = await decision.sendBack(api: api, message: "")
        XCTAssertTrue(saved)
        await settle(api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(request.httpBody))
        XCTAssertEqual(command.decision, "send_back")
        XCTAssertEqual(command.attachments?.map(\.uploadId), ["upload-1"])
        XCTAssertEqual(ReviewStub.state.uploads.fileNames, ["map.txt"])
    }

    func testRefusedDecisionBringsBackItsNoteAndAttachments() async throws {
        let (decision, api, item) = try await setupDecision()
        let proposal = try XCTUnwrap(decision.proposal)
        decision.revisionDraft = "Please split the screens"
        let attached = await decision.noteAttachments.attach(Data("Notes for the worker".utf8), type: .plainText, fileName: "notes.txt")
        XCTAssertTrue(attached)
        ReviewStub.state.failWrites = true
        let saved = await decision.sendBack(api: api, message: decision.revisionDraft)
        XCTAssertTrue(saved)
        await settle(api)
        let work = try XCTUnwrap(Outbox.shared.entries("https://review.invalid").last)
        XCTAssertEqual(work.state, .failed)
        let command = try APIClient.decoder().decode(DecisionCommand.self, from: XCTUnwrap(work.protectedDecisionBody))
        XCTAssertEqual(command.attachments?.map(\.uploadId), ["upload-1"], "The pictures and files travel in the frozen decision")
        let refused = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                                 waitingSince: proposal.createdAt, proposalID: proposal.proposalID)
        let restored = ReviewDecision()
        restored.restoreRefusedNote(api: api, item: refused)
        XCTAssertEqual(restored.revisionDraft, "Please split the screens")
        XCTAssertEqual(restored.noteAttachments.attachments.map(\.fileName), ["notes.txt"])
        XCTAssertEqual(restored.noteAttachments.attachments.first?.mediaType, "text/plain")
    }

    @MainActor private struct RefusedNote {
        let api: APIClient, item: ReviewItem, store: AppStore, session = ReviewSession(), savedWork = ReviewSavedWork()
        var server: String { LocalStore.server(api.baseURL) }
        func proposal(_ version: Int, handoff: Int = 0) -> TicketProposal {
            TicketProposal(field: item.field, body: "Version \(version)", proposedBy: "worker",
                           createdAt: item.waitingSince + Double(version), proposalID: max(1, version * 10 + handoff))
        }
        func card(_ version: Int, handoff: Int = 0) -> ReviewItem {
            let made = self.proposal(version, handoff: handoff)
            return ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                              waitingSince: made.createdAt, proposalID: made.proposalID)
        }
        func box(_ version: Int, handoff: Int = 0) -> String { card(version, handoff: handoff).version!.draftID }
        func write(_ text: String, _ version: Int) { LocalStore.shared.saveDraft(text, server: server, id: box(version)) }
        func note(_ version: Int, handoff: Int = 0) -> String? { LocalStore.shared.note(server: server, id: box(version, handoff: handoff))?.text }
        func open(_ version: Int, handoff: Int = 0) {
            _ = DecisionGuidance.restoreNote(server: server, ticketID: item.ticketId, proposal: proposal(version, handoff: handoff), takesRefused: true)
        }
        func readAhead(_ version: Int, handoff: Int = 0) -> String {
            DecisionGuidance.restoreNote(server: server, ticketID: item.ticketId, proposal: proposal(version, handoff: handoff))
        }
        func decide(_ id: String, _ version: Int, _ state: PendingWork.State = .waiting) throws {
            try Outbox.shared.save(PendingWork(id: id, created: .now, kind: .sendBack, ticketID: item.ticketId,
                proposal: proposal(version), guidance: note(version), draftID: box(version)), server: server)
            if state != .waiting { try LocalStore.shared.outgoing.settle(server: server, id: id, state: state, note: "Not sent. The visible proposal changed") }
        }
        func update(_ cards: [ReviewItem]) {
            savedWork.refresh(server)
            session.update(review: ReviewResponse(items: cards, current: true), store: store,
                           savedWork: savedWork, connected: false)
        }
        var reason: String? { session.shown.flatMap { session.returnedDecision($0.id)?.text } }
    }
    private func refusedNote(_ text: String = "Please split the screens") async throws -> RefusedNote {
        let (_, api, item) = try await setupDecision()
        let review = RefusedNote(api: api, item: item, store: AppStore(baseURL: api.baseURL, session: api.session))
        review.write(text, 1)
        return review
    }

    /// Risk: the newer version is open when the refusal arrives. The note then moves under the
    /// reader, or the refusal never shows.
    func testRefusalForAnOpenNewerVersionIsTheNextCard() async throws {
        let review = try await refusedNote()
        try review.decide("old", 1)
        review.update([review.card(2)]); review.session.startPass(.new)
        try LocalStore.shared.outgoing.settle(server: review.server, id: "old", state: .failed, note: "Not sent. Changed")
        review.update([review.card(2)])
        XCTAssertEqual(review.session.shown?.id, review.card(2).id)
        XCTAssertNil(review.reason, "Nothing changes under the reader")
        XCTAssertNil(review.note(2))
        let presentation = review.session.exits
        review.session.skip(review.card(2), store: review.store)
        XCTAssertEqual(review.session.shown?.id, review.card(2).id)
        XCTAssertNotEqual(review.session.exits, presentation, "The card opens again")
        XCTAssertEqual(review.reason, "A newer version came in. This is it.")

        try review.decide("newer", 2)
        review.session.resolve(review.card(2)); review.update([review.card(2)]); review.session.finishExit(review.card(2))
        XCTAssertEqual(review.session.shown?.isReturned, true)
        XCTAssertEqual(review.note(1), "Please split the screens")
    }

    /// Risk: a change of Reviewer gives the newer version a new number, and the old note replaces
    /// what the owner wrote or cleared there.
    func testRefusedNoteNeverWinsOverLaterWords() async throws {
        for later in ["Split only the first screen", ""] {
            let review = try await refusedNote()
            try review.decide("old", 1, .failed)
            review.open(2)
            XCTAssertEqual(review.note(2), "Please split the screens")
            review.write(later, 2)
            review.open(2, handoff: 1)
            XCTAssertEqual(review.note(2, handoff: 1) ?? "", later)
        }
    }

    /// Risk: the newer version takes the note before its proposal is read, and nothing records
    /// where the note went. The next change of Reviewer then opens an empty box.
    func testTakenNoteFollowsAChangeOfReviewer() async throws {
        for readAhead in [false, true] {
            let (loaded, api, item) = try await setupDecision()
            let number = try XCTUnwrap(loaded.proposal?.proposalID), server = LocalStore.server(api.baseURL)
            for entry in try LocalStore.shared.records(server: server, kind: "draft") {
                try LocalStore.shared.remove(server: server, kind: "draft", id: entry.key.components(separatedBy: "\u{1f}").last!)
            }
            let review = RefusedNote(api: api, item: item, store: AppStore(baseURL: api.baseURL, session: api.session))
            review.write("Please split the screens", -1)
            try review.decide("old", -1, .failed)
            func card(_ number: Int) -> ReviewItem {
                ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                           waitingSince: item.waitingSince, proposalID: number)
            }
            let opened = ReviewDecision()
            if readAhead {
                await opened.load(item: card(number), api: api, resources: resources)
                XCTAssertEqual(opened.revisionDraft, "", "The note waits until the card opens")
            }
            opened.restoreRefusedNote(api: api, item: card(number))
            await opened.load(item: card(number), api: api, resources: resources)
            XCTAssertEqual(opened.revisionDraft, "Please split the screens")
            ReviewStub.state.bumpProposalID()
            let moved = ReviewDecision()
            await moved.load(item: card(number + 1), api: api, resources: resources)
            XCTAssertEqual(moved.revisionDraft, "Please split the screens")
        }
    }

    /// Risk: a read before the card opens copies the refused note. After Dismiss the copy is in
    /// the box of the next number, and one tap on Approve sends it.
    func testDismissedNoteDoesNotComeBack() async throws {
        let review = try await refusedNote()
        XCTAssertEqual(review.readAhead(1), "Please split the screens")
        try review.decide("old", 1, .failed)
        XCTAssertEqual(review.readAhead(1, handoff: 1), "")
        try LocalStore.shared.outgoing.dismissDecision(server: review.server, id: "old")
        XCTAssertNil(review.note(1))
        XCTAssertEqual(review.readAhead(1, handoff: 2), "")
    }

    /// Risk: the card names a reason that is not true, for example "already decided" while the
    /// same proposal waits on a blocked Ticket, or after the home could not save the decision. Or
    /// it says "Try again." where no proposal waits.
    func testReturnedCardSaysOnlyTheReasonThatIsKnown() async throws {
        let plan = ProposalVersion(ticketID: "t", field: "plan", createdAt: 10, proposalID: 1)
        XCTAssertEqual(plan.settledReason(gate: "implementation", pending: 20), ReturnedDecision.decided)
        XCTAssertEqual(plan.settledReason(gate: "plan", pending: nil), ReturnedDecision.decided)
        XCTAssertEqual(plan.settledReason(gate: "plan", pending: 20), ReturnedDecision.newerVersionElsewhere)
        XCTAssertNil(plan.settledReason(gate: "plan", pending: 10))

        let review = try await refusedNote(), outgoing = try LocalStore.shared.outgoing
        func reason(waits: Bool = false) throws -> String? {
            try ReviewSavedWork.refusals(outgoing.decisionSummaries(server: review.server), live: waits ? [review.card(1)] : [], title: { _ in nil },
                settled: { _ in ReturnedDecision.decided }, known: true, note: { LocalStore.shared.note(server: review.server, id: $0) }).first?.decision?.text
        }
        try review.decide("refused", 1, .failed)
        XCTAssertEqual(try reason(), "The proposal was already decided.")
        try review.decide("unsaved", 1)
        XCTAssertTrue(try outgoing.countUnsettledAttempt(server: review.server, id: "unsaved", bound: 1, note: "Not sent"))
        XCTAssertEqual(try reason(), "Regular Staff couldn’t save it.")
        XCTAssertEqual(try reason(waits: true), "Regular Staff couldn’t save it. Try again.")
    }

    /// Risk: the files of a refused note stay behind, or an old refusal attaches itself to each
    /// later version and fills its box again.
    func testRefusedNoteIsTakenOnce() async throws {
        let review = try await refusedNote()
        let files = Data("[{\"piece\":\"file\",\"fileName\":\"notes.txt\"}]".utf8)
        try LocalStore.shared.put(server: review.server, kind: "attachments", id: review.box(1), data: files)
        try review.decide("old", 1, .failed)
        review.open(2)
        XCTAssertEqual(LocalStore.shared.note(server: review.server, id: review.box(2)), SavedNote(text: "Please split the screens", files: files))
        XCTAssertNil(LocalStore.shared.note(server: review.server, id: review.box(1)), "The old box lets go of the files")
        review.update([review.card(2)]); review.session.startPass(.new)
        XCTAssertEqual(review.reason, "A newer version came in. This is it.")
        review.open(3)
        XCTAssertNil(review.note(3))
        review.update([review.card(3)]); review.session.startPass(.new)
        XCTAssertEqual(review.session.shown?.id, review.card(3).id)
        XCTAssertNil(review.reason)
        XCTAssertEqual(review.session.cards.count, 1)
    }

    /// Risk: a box that was used and cleared refuses the note, or a note of the owner's own on
    /// the newer version mixes with the refused one.
    func testRefusedNoteNeedsAnEmptyBox() async throws {
        let review = try await refusedNote()
        try review.decide("old", 1, .failed)
        review.write("Mine", 2)
        review.open(2)
        XCTAssertEqual(review.note(2), "Mine")
        review.update([review.card(2)]); review.session.startPass(.new)
        XCTAssertEqual(review.session.cards.map(\.isReturned), [true, false], "The refused note is its own card")
        XCTAssertEqual(review.reason, "A newer version came in.")
        review.write("", 2)
        review.open(2)
        XCTAssertEqual(review.note(2), "Please split the screens")
        review.update([review.card(2)])
        XCTAssertEqual(review.session.cards.count, 1)
    }

    /// Risk: a decision with a note is refused while no proposal waits, and the owner believes
    /// that the note arrived.
    func testRefusedNoteOfADoneTicketStaysACardUntilItIsDismissed() async throws {
        let review = try await refusedNote()
        try review.decide("old", 1, .failed)
        func restarted() -> ReviewSession {
            let next = RefusedNote(api: review.api, item: review.item, store: review.store)
            next.update([])
            return next.session
        }
        _ = try LocalStore.shared.outgoing.expire(server: review.server, now: .now.addingTimeInterval(3 * 24 * 60 * 60))
        for session in [restarted(), restarted()] {
            XCTAssertEqual(session.cards.map(\.isReturned), [true])
            session.startPass(.new)
            let returned = try XCTUnwrap(session.shown.flatMap { session.returnedDecision($0.id) })
            XCTAssertEqual(returned.title(ends: false), "Not sent back")
            XCTAssertEqual(returned.text, "The visible proposal changed", "The phone does not know this Ticket's state")
            XCTAssertEqual(try LocalStore.shared.note(server: review.server, id: XCTUnwrap(returned.draftID))?.text, "Please split the screens")
        }
        try LocalStore.shared.outgoing.dismissDecision(server: review.server, id: "old")
        XCTAssertTrue(restarted().cards.isEmpty)

        review.write("Another note", 1)
        try review.decide("again", 1, .failed)
        review.write("", 1)
        _ = try LocalStore.shared.outgoing.expire(server: review.server)
        XCTAssertNotNil(try LocalStore.shared.outgoing.summary(server: review.server, id: "again"), "The owner can still write in the box")
        _ = try LocalStore.shared.outgoing.expire(server: review.server, now: .now.addingTimeInterval(25 * 60 * 60))
        XCTAssertNil(try LocalStore.shared.outgoing.summary(server: review.server, id: "again"))
    }

    /// Risk: Undo takes the decision out of the outbox, and its Review card stays hidden or locked.
    func testUndoneDecisionsCardCanBeDecidedAgain() async throws {
        let (loaded, api, item) = try await setupDecision()
        let card = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                              waitingSince: item.waitingSince, proposalID: try XCTUnwrap(loaded.proposal?.proposalID))
        let server = LocalStore.server(api.baseURL)
        let store = AppStore(baseURL: api.baseURL, session: api.session)
        let savedWork = ReviewSavedWork(), session = ReviewSession()
        func update() {
            savedWork.refresh(server)
            session.update(review: ReviewResponse(items: [card], current: true), store: store, savedWork: savedWork, connected: true)
        }
        update(); session.startPass(.new)
        let decision = session.decisions.decision(for: card)
        await decision.load(item: card, api: api, resources: resources)
        decision.revisionDraft = "Keep this note"
        ReviewStub.state.setProtectedResponse(status: 503, data: Data())
        let saved = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(saved)
        session.resolve(card); update(); session.finishExit(card)
        await Outbox.shared.drain(api: api)
        XCTAssertNil(session.shown)
        let undone = try await Outbox.shared.undoDecision(XCTUnwrap(Outbox.shared.entries(server).last?.id), server: server)
        XCTAssertTrue(undone)
        update(); session.startPass(.new)
        XCTAssertEqual(session.shown?.id, card.id)
        let again = session.decisions.decision(for: card)
        await again.load(item: card, api: api, resources: resources)
        XCTAssertTrue(again.ready)
        XCTAssertEqual(again.revisionDraft, "Keep this note")
        XCTAssertEqual(session.decisionReturns, 0, "Undo is not a failure")
    }

    func testRestoredSendBackCarriesOriginalProposalIDAndHoldsServerRefusal() async throws {
        let (decision, api, _) = try await setupDecision()
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let url = directory.appendingPathComponent("outbox.store")
        let server = LocalStore.server(api.baseURL)
        let proposal = try XCTUnwrap(decision.proposal)
        let command = DecisionCommand(decision: "send_back", field: proposal.field,
            proposalID: proposal.proposalID, message: "Keep these words")
        let body = try APIClient.encodeReviewDecision(command)
        try Outbox(store: LocalStore(url: url)).save(PendingWork(id: "restored", created: .now,
            kind: .sendBack, state: .waiting, ticketID: decision.ticket!.id,
            protectedDecisionBody: body, protectedProposalCreatedAt: proposal.createdAt), server: server)
        let restored = Outbox(store: LocalStore(url: url))
        ReviewStub.state.failWrites = true
        await restored.drain(api: api)
        await restored.drain(api: api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        let posted = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
        XCTAssertEqual(posted["proposal_id"] as? Int, proposal.proposalID)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        let saved = try XCTUnwrap(Outbox(store: LocalStore(url: url)).entries(server).first)
        XCTAssertEqual(saved.state, .failed)
        XCTAssertEqual(saved.note, "Not sent. The visible proposal changed; read it again before sending it back")
        XCTAssertEqual(saved.protectedDecisionBody, body)
        XCTAssertNil(saved.guidance)
        XCTAssertEqual(ReviewStub.state.protectedRequests.map(\.httpMethod), ["GET", "POST"])
        XCTAssertEqual(APIError(status: 400, message: "the visible proposal changed; read it again before accepting").localizedDescription, "This changed, review again")
        XCTAssertEqual(APIError(status: 400, message: "Guidance is empty").localizedDescription, "Guidance is empty")
    }

    private func protectedAPI() -> APIClient {
        ReviewStub.state.reset(ticket: Data(), manifest: Data())
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewStub.self]
        return APIClient(baseURL: URL(string: "https://review.invalid")!,
                         session: URLSession(configuration: configuration))
    }

    private func protectedResponse() -> [String: Any] {
        ["receipt_contract": 1, "receipt": [
            "operation_id": "protected-operation", "ticket_id": "protected-ticket",
            "decision": "approve", "field": "wireframe", "proposal_id": 15,
            "outcome": "applied", "created_at": 100,
            "transition": ["stage": "needs_implementation", "ceiling": "needs_implementation",
                           "ceiling_holder": ["kind": "owner", "id": "owner"],
                           "ticket_status": "ready", "proposal_id": 16],
            "error": NSNull(),
        ]]
    }

    func testProtectedDecisionsReuseFrozenBytesAndLookupWithoutCache() async throws {
        let api = protectedAPI()
        let command = DecisionCommand(decision: "approve", field: "wireframe", proposalID: 15,
            nextCeiling: "needs_implementation",
            nextHolder: DecisionHolder(kind: "owner", id: "owner"))
        let encoded = try APIClient.encodeReviewDecision(command)
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
        XCTAssertEqual(encoded, try JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]))
        XCTAssertEqual(object.removeValue(forKey: "decision") as? String, "approve")
        XCTAssertEqual(object.removeValue(forKey: "field") as? String, "wireframe")
        try assertSharedDecisionBody(object, named: "approve")
        // A persisted payload can retain insignificant JSON whitespace. Never re-encode it.
        let frozen = Data(" \n".utf8) + encoded + Data("\n".utf8)
        let differentHolder = DecisionCommand(decision: "approve", field: "wireframe", proposalID: 15,
            nextCeiling: command.nextCeiling,
            nextHolder: DecisionHolder(kind: "chief", id: "chief"))
        do {
            _ = try await api.submitReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation",
                                                   command: differentHolder, frozenBody: frozen)
            XCTFail("Matching operation metadata must not hide a different frozen transition")
        } catch {}
        XCTAssertTrue(ReviewStub.state.protectedRequests.isEmpty)
        let response = try JSONSerialization.data(withJSONObject: protectedResponse())
        ReviewStub.state.setProtectedResponse(status: 200, data: response)
        let first = try await api.submitReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation",
                                                       command: command, frozenBody: frozen)
        let retried = try await api.submitReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation",
                                                         command: command, frozenBody: frozen)
        XCTAssertEqual(first, retried)
        let found = try await api.lookupReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation", command: command)
        XCTAssertEqual(found, first)
        ReviewStub.state.setProtectedResponse(status: 200, data: Data("{\"receipt_contract\":1,\"receipt\":null}".utf8))
        let absent = try await api.lookupReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation", command: command)
        XCTAssertNil(absent)
        let requests = ReviewStub.state.protectedRequests
        XCTAssertEqual(requests.map(\.httpMethod), ["POST", "POST", "GET", "GET"])
        for request in requests {
            XCTAssertEqual(request.url?.path, "/api/tickets/protected-ticket/decision-operations/protected-operation")
            XCTAssertEqual(request.cachePolicy, .reloadIgnoringLocalCacheData)
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-Panels-iOS-Build"), NativeBuildGate.build)
        }
        XCTAssertEqual(requests[0].httpBody, frozen)
        XCTAssertEqual(requests[1].httpBody, frozen)
        XCTAssertEqual(requests[0].value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)
    }

    func testOlderSavedRevisionDecisionStillFailsWithoutSending() async throws {
        let api = protectedAPI()
        let server = LocalStore.server(api.baseURL)
        let body = Data(#"{"decision":"approve","field":"wireframe","expected_proposal_revision":15}"#.utf8)
        let work = PendingWork(id: UUID().uuidString, created: .now, kind: .approval,
            ticketID: "protected-ticket", protectedDecisionBody: body, protectedProposalCreatedAt: 100)
        try Outbox.shared.save(work, server: server)
        await Outbox.shared.drain(api: api)
        let failed = try XCTUnwrap(Outbox.shared.work(server, id: work.id))
        XCTAssertEqual(failed.state, .failed)
        XCTAssertEqual(failed.note, "This saved decision could not be read. Review again.")
        XCTAssertEqual(failed.protectedDecisionBody, body)
        XCTAssertTrue(ReviewStub.state.protectedRequests.isEmpty)
    }

    func testProtectedReceiptIdentityAndUnknownResponsesCannotSettleOrFallBack() async throws {
        let api = protectedAPI()
        let command = DecisionCommand(decision: "approve", field: "wireframe", proposalID: 15)
        let original = protectedResponse()
        for (key, value) in [("operation_id", "other"), ("ticket_id", "other"), ("decision", "send_back"),
                             ("field", "other"), ("proposal_id", 16)] as [(String, Any)] {
            var changed = original
            var receipt = try XCTUnwrap(changed["receipt"] as? [String: Any])
            receipt[key] = value; changed["receipt"] = receipt
            let decoded = try APIClient.decoder().decode(DecisionOperationResponse.self,
                from: JSONSerialization.data(withJSONObject: changed))
            XCTAssertThrowsError(try APIClient.validateReviewDecisionResponse(decoded, ticketID: "protected-ticket",
                operationID: "protected-operation", command: command, allowMissingReceipt: true))
        }
        let failure: [String: Any] = ["code": "validation", "message": "Stale", "detail": [:]]
        for (outcome, transition, error) in [
            ("applied", NSNull(), NSNull()), ("applied", originalReceiptTransition(original), failure),
            ("refused", NSNull(), NSNull()), ("refused", originalReceiptTransition(original), failure),
        ] as [(String, Any, Any)] {
            var changed = original
            var receipt = try XCTUnwrap(changed["receipt"] as? [String: Any])
            receipt["outcome"] = outcome; receipt["transition"] = transition; receipt["error"] = error
            changed["receipt"] = receipt
            let decoded = try APIClient.decoder().decode(DecisionOperationResponse.self,
                from: JSONSerialization.data(withJSONObject: changed))
            XCTAssertThrowsError(try APIClient.validateReviewDecisionResponse(decoded, ticketID: "protected-ticket",
                operationID: "protected-operation", command: command, allowMissingReceipt: false))
        }
        var refused = original
        var receipt = try XCTUnwrap(refused["receipt"] as? [String: Any])
        receipt["outcome"] = "refused"; receipt["transition"] = NSNull(); receipt["error"] = failure
        refused["receipt"] = receipt
        let refusal = try APIClient.decoder().decode(DecisionOperationResponse.self,
            from: JSONSerialization.data(withJSONObject: refused))
        XCTAssertEqual(try APIClient.validateReviewDecisionResponse(refusal, ticketID: "protected-ticket",
            operationID: "protected-operation", command: command, allowMissingReceipt: false)?.outcome, "refused")
        let unsupported: [(Int, String)] = [
            (404, "{}"), (405, "{}"), (200, "{}"), (200, "{\"receipt_contract\":2,\"receipt\":null}"),
            (200, "{\"receipt_contract\":1}"), (200, "{\"receipt_contract\":1,\"receipt\":null}"),
        ]
        let frozen = try APIClient.encodeReviewDecision(command)
        for (status, body) in unsupported {
            ReviewStub.state.setProtectedResponse(status: status, data: Data(body.utf8))
            do {
                _ = try await api.submitReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation",
                                                       command: command, frozenBody: frozen)
                XCTFail("Unknown POST response cannot settle a decision")
            } catch {}
        }
        ReviewStub.state.setProtectedResponse(status: 200, data: Data("{}".utf8))
        do {
            _ = try await api.lookupReviewDecision(ticketID: "protected-ticket", operationID: "protected-operation", command: command)
            XCTFail("Unsupported lookup is not evidence of absence")
        } catch {}
        XCTAssertEqual(ReviewStub.state.protectedRequests.count, unsupported.count + 1)
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)
    }

    private func originalReceiptTransition(_ response: [String: Any]) -> Any {
        (response["receipt"] as! [String: Any])["transition"]!
    }

    private func settle(_ api: APIClient) async {
        await Outbox.shared.drain(api: api)
        for _ in 0..<100 {
            if !Outbox.shared.entries("https://review.invalid").contains(where: { $0.state == .waiting }) { return }
            try? await Task.sleep(for: .milliseconds(10))
        }
        XCTFail("Outbox did not finish the stub request")
    }

    func testVoiceUsesExistingTranscriptionContractAndAppendsWithoutLosingDraft() async throws {
        let (_, api, _) = try await setupDecision()
        let audio = Data([1, 2, 3])
        let transcript = try await api.transcribeReviewAudio(audio)
        XCTAssertEqual(transcript, "Add the opened state.")
        let request = try XCTUnwrap(ReviewStub.state.writes.first)
        XCTAssertEqual(request.url?.path, "/api/conversation/voice-transcriptions")
        let body = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: String])
        XCTAssertEqual(body, ["audio": "AQID", "media_type": "audio/mp4"])
#if os(iOS)
        XCTAssertEqual(OutgoingStore.joinVoiceTranscript(transcript, to: "Typed guidance."), "Typed guidance. Add the opened state.")
        XCTAssertEqual(OutgoingStore.joinVoiceTranscript("", to: " Keep this "), " Keep this ")
#endif
    }

    /// Risk: a card that was read early shows the old proposal after a revision (old fix f8cb5f652),
    /// or a new version of the Ticket with the same proposal gives a notice and blocks the decision.
    func testACardReadEarlyTakesTheRevisionAndANewVersionAloneBlocksNothing() async throws {
        let (decision, api, item) = try await setupDecision()
        let read = try XCTUnwrap(decision.proposal)
        XCTAssertNil(read.card)
        ReviewStub.state.replaceProposal()
        let revised = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                                 waitingSince: item.waitingSince + 60, proposalID: read.proposalID + 1)
        let opened = ReviewDecision()
        await opened.load(item: revised, api: api, resources: resources)
        XCTAssertEqual(opened.proposal?.body, "A newer version")
        XCTAssertTrue(opened.ready)

        opened.revisionDraft = "Keep my note"
        for kind in ["text", "from-a-newer-home"] {
            var proposal: [String: Any] = ["field": item.field, "body": "A newer version", "proposed_by": read.proposedBy,
                                           "created_at": revised.waitingSince, "proposal_id": read.proposalID + 1]
            proposal["card"] = ["structure": [["id": "why_now", "kind": kind, "label": "Why"]], "design": NSNull(),
                                "values": ["why_now": ["long_text": "Because"]], "edited_at": NSNull()] as [String: Any]
            ReviewStub.state.change(["recap": "Now with \(kind)", "agent_state": "asking", "awaiting_answer": true,
                                     "worker_setup": ["state": "ready"], "pending_proposal": proposal])
            await opened.load(item: revised, api: api, resources: resources)
            XCTAssertEqual(opened.ticket?.recap, "Now with \(kind)")
            XCTAssertEqual(opened.proposal?.card?.values["why_now"]?["long_text"].text, kind == "text" ? "Because" : nil)
            XCTAssertFalse(opened.changed)
            XCTAssertNil(opened.error)
            XCTAssertTrue(opened.ready)
            XCTAssertEqual(opened.revisionDraft, "Keep my note")
        }
    }

    /// Risk: with no network after a restart, the cards that were read early are empty (old fix
    /// 710925a22), or a card that was never read looks as if nothing waits.
    func testThreeProposalsReadEarlyWorkOfflineAfterARestart() async throws {
        let (loaded, api, item) = try await setupDecision()
        let stage = try XCTUnwrap(loaded.ticket?.stage)
        var ticket = try XCTUnwrap(JSONSerialization.jsonObject(with: fixture("ticket-full")) as? [String: Any])
        ticket["workflow"] = ownWorkflow(stage: stage, field: item.field)
        let ids = ["first", "second", "third"]
        let bodies = try Dictionary(uniqueKeysWithValues: ids.map { id in
            ("/api/tickets/\(id)/workspace", try JSONSerialization.data(withJSONObject: ticket.merging(["id": id]) { _, new in new }))
        })
        func card(_ id: String) -> ReviewItem {
            ReviewItem(reviewItemType: "proposal", ticketId: id, field: item.field, title: item.title, waitingSince: item.waitingSince)
        }
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        let store = LocalStore(url: directory.appendingPathComponent("phone.store"))
        let online = ResourceOwner(api: api, transport: ResourceTransport(versions: { _, keys in
            ResourceVersions(epoch: "home", resources: keys.map { .init(key: $0, revision: "1") })
        }, read: { _, key, _ in
            guard let body = bodies[key] else { throw URLError(.badURL) }
            return ResourceRead(data: body, epoch: "home", revision: "1")
        }), cacheStore: store)
        for id in ids { await ReviewDecision().load(item: card(id), api: api, resources: online) }
        await store.flushCache(); online.stop()

        let connection = ServerConnection(server: api.baseURL)
        connection.begin()
        let lost = APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection)
        let offline = ResourceOwner(api: lost, transport: ResourceTransport(versions: { _, _ in throw URLError(.notConnectedToInternet) },
            read: { _, _, _ in throw URLError(.notConnectedToInternet) }), cacheStore: store)
        defer { offline.stop() }
        ReviewStub.state.setProtectedResponse(status: 503, data: Data())
        for id in ids {
            let decision = ReviewDecision()
            await decision.load(item: card(id), api: lost, resources: offline)
            XCTAssertEqual(decision.ticket?.id, id)
            XCTAssertNotNil(decision.proposal)
            XCTAssertNil(decision.error)
            XCTAssertTrue(decision.ready)
            guard id == "second" else { continue }
            let saved = await approve(decision, api: lost, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
            XCTAssertTrue(saved)
            XCTAssertEqual(Outbox.shared.entries("https://review.invalid").map(\.ticketID), ["second"])
        }
        let unread = ReviewDecision()
        await unread.load(item: card("never-read"), api: lost, resources: offline)
        XCTAssertNil(unread.proposal)
        XCTAssertFalse(unread.changed)
        XCTAssertNil(unread.error)
        XCTAssertNil(unread.failureNote(contact: connection.contact))
    }

    /// Risk: a shared copy from before a change of Reviewer puts the old Reviewer back on the card.
    func testTheSharedCopyFromBeforeAChangeOfReviewerDoesNotComeBack() async throws {
        let (decision, api, item) = try await setupDecision()
        let ticket = try XCTUnwrap(decision.ticket)
        let current = try await decision.scopeChange.save(api: api, ticket: ticket, holder: ticket.manager)
        decision.reviewerChanged(ticket.id, current: current, resources: resources)
        let opened = ReviewDecision()
        ReviewStub.state.failNextTicketRead()
        await opened.load(item: item, api: api, resources: resources)
        XCTAssertNil(opened.ticket, "The shared copy still names the old Reviewer")
        await opened.load(item: item, api: api, resources: resources)
        XCTAssertEqual(opened.ticket?.ceilingHolder, ticket.manager)
    }

    /// Risk: with no network, a pull marks the shared copy for a new read, and the next card of this
    /// Ticket waits although the phone holds its proposal.
    func testAPullWithNoNetworkKeepsTheCopyForTheNextCard() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.failNextTicketRead()
        await decision.load(item: item, api: api, resources: resources, reading: .now)
        let next = ReviewDecision()
        ReviewStub.state.failNextTicketRead()
        await next.load(item: item, api: api, resources: resources)
        XCTAssertEqual(next.proposal, decision.proposal)
        XCTAssertNil(next.error)
    }

    /// Risk: a shared read hangs on a lost connection, and the card waits for it after the
    /// connection is back.
    func testACardThatLeftDoesNotWaitForAHangingRead() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.holdsVersionChecks = true
        let hanging = Task { await decision.load(item: item, api: api, resources: resources) }
        while !decision.loading { await Task.yield() }
        try await Task.sleep(for: .milliseconds(50))
        XCTAssertTrue(decision.loading)
        hanging.cancel()
        ReviewStub.state.change(["recap": "After the connection"])
        await decision.load(item: item, api: api, resources: resources, reading: .now)
        XCTAssertEqual(decision.ticket?.recap, "After the connection")
    }

    /// Risk: the shared copy stays old, so the User approves a proposal that changed, and after
    /// the refusal the same old copy comes back.
    func testAnOldSharedCopyCannotApproveAChangedProposal() async throws {
        let (loaded, api, item) = try await setupDecision()
        let old = try XCTUnwrap(loaded.proposal), server = LocalStore.server(api.baseURL)
        let owner = Principal(kind: "owner", id: "owner")
        let card = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                              waitingSince: item.waitingSince, proposalID: old.proposalID)
        let newer = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                               waitingSince: item.waitingSince + 60, proposalID: old.proposalID + 1)
        let store = AppStore(baseURL: api.baseURL, session: api.session)
        let savedWork = ReviewSavedWork(), session = ReviewSession()
        func update(_ queue: [ReviewItem]) {
            savedWork.refresh(server)
            session.update(review: ReviewResponse(items: queue, current: true), store: store, savedWork: savedWork, connected: false)
        }
        update([card]); session.startPass(.new)
        let decision = session.decisions.decision(for: card)
        await decision.load(item: card, api: api, resources: resources)
        decision.revisionDraft = "Check the totals"
        ReviewStub.state.keepSharedTicket()
        ReviewStub.state.replaceProposal()
        await decision.load(item: card, api: api, resources: resources)
        XCTAssertTrue(decision.ready, "The shared read does not know the change yet")
        let approval = try XCTUnwrap(decision.captureApproval(api: api))
        let saved = await decision.approve(approval, api: api, ceiling: "needs_implementation", holder: owner)
        XCTAssertTrue(saved)
        await decision.load(item: newer, api: api, resources: resources)
        XCTAssertEqual(decision.proposal, old, "A saved decision keeps the version that the User decided on")
        session.resolve(card); update([card]); session.finishExit(card)
        await settle(api)
        XCTAssertEqual(Outbox.shared.entries(server).last?.state, .failed, "The home refuses the old proposal")

        update([card])
        let returned = session.decisions.decision(for: card)
        let reads = ReviewStub.state.scopeTicketReads.count
        await returned.load(item: card, api: api, resources: resources)
        XCTAssertEqual(ReviewStub.state.scopeTicketReads.count, reads + 1, "The card reads the Ticket itself")
        XCTAssertNil(returned.ticket)
        XCTAssertFalse(returned.ready)

        update([newer]); session.startPass(.new)
        XCTAssertEqual(session.shown?.id, newer.id)
        XCTAssertNotNil(session.returnedDecision(newer.id))
        let next = session.decisions.decision(for: newer)
        next.restoreRefusedNote(api: api, item: newer)
        await next.load(item: newer, api: api, resources: resources)
        XCTAssertEqual(next.proposal?.body, "A newer version")
        XCTAssertEqual(next.revisionDraft, "Check the totals")
        XCTAssertTrue(next.ready)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
    }

    /// Risk: the phone gives up a decision while the home restarts, and the card comes back empty, so
    /// the User cannot approve again.
    func testADecisionThatThePhoneGaveUpComesBackWithItsProposal() async throws {
        let (loaded, api, item) = try await setupDecision()
        let proposal = try XCTUnwrap(loaded.proposal), server = LocalStore.server(api.baseURL)
        let card = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                              waitingSince: item.waitingSince, proposalID: proposal.proposalID)
        let store = AppStore(baseURL: api.baseURL, session: api.session)
        let savedWork = ReviewSavedWork(), session = ReviewSession()
        func update() {
            savedWork.refresh(server)
            session.update(review: ReviewResponse(items: [card], current: true), store: store, savedWork: savedWork, connected: false)
        }
        ReviewStub.state.change(["workflow": ownWorkflow(stage: try XCTUnwrap(loaded.ticket?.stage), field: item.field)])
        update(); session.startPass(.new)
        let decision = session.decisions.decision(for: card)
        await decision.load(item: card, api: api, resources: resources)
        ReviewStub.state.setProtectedResponse(status: 503, data: Data())
        let saved = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(saved)
        session.resolve(card); update(); session.finishExit(card)
        await Outbox.shared.drain(api: api)
        let id = try XCTUnwrap(Outbox.shared.entries(server).last?.id)
        XCTAssertTrue(try LocalStore.shared.outgoing.countUnsettledAttempt(server: server, id: id, bound: 1, note: "Not sent"))

        update(); session.startPass(.new)
        XCTAssertEqual(session.returnedDecision(card.id)?.gaveUp, true)
        XCTAssertEqual(session.decisionReturns, 1)
        let returned = session.decisions.decision(for: card)
        ReviewStub.state.failNextTicketRead()
        await returned.load(item: card, api: api, resources: resources)
        XCTAssertEqual(returned.proposal, proposal)
        XCTAssertTrue(returned.ready)
    }

    /// Risk: a Ticket that the home cannot read now is named as deleted in chat, or each row of a
    /// long chat reads its Ticket again.
    func testAChatNamesATicketDeletedOnlyWhenTheHomeSaysSo() async throws {
        let ticket = try fixture("ticket-full")
        let title = try APIClient.decoder().decode(TicketDetail.self, from: ticket).title
        let failures: [String: any Error] = ["gone": APIError(status: 404, message: "ticket not found"),
            "failing": APIError(status: 500, message: "The home could not read it."), "offline": URLError(.notConnectedToInternet)]
        let reads = OSAllocatedUnfairLock(initialState: [String]())
        let shared = ResourceOwner(api: APIClient(baseURL: URL(string: "https://titles.invalid")!), transport: ResourceTransport(
            versions: { _, _ in throw URLError(.notConnectedToInternet) },
            read: { _, key, _ in
                let id = key.components(separatedBy: "/")[3]
                let again = reads.withLock { reads in defer { reads.append(id) }; return reads.contains(id) }
                if let failure = failures[id], !again || id == "gone" { throw failure }
                return ResourceRead(data: ticket, epoch: "home", revision: "1")
            }), cacheStore: LocalStore(url: FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString).appendingPathComponent("phone.store")))
        defer { shared.stop() }
        let chat = ConversationModel()
        for id in ["gone", "failing", "offline", "good"] { await chat.readTicketTitle(id, using: shared) }
        XCTAssertEqual(chat.ticketTitles, ["gone": .deleted, "good": .title(title)])
        for id in ["gone", "failing", "offline", "good"] { await chat.readTicketTitle(id, using: shared) }
        XCTAssertEqual(chat.ticketTitles, ["gone": .deleted, "good": .title(title), "failing": .title(title), "offline": .title(title)])
        XCTAssertEqual(reads.withLock { $0 }.sorted(), ["failing", "failing", "gone", "good", "offline", "offline"])
    }

    func testGuidanceAloneIsKeptWhenProposalChanges() async throws {
        let (decision, api, item) = try await setupDecision()
        decision.revisionDraft = "Keep my send-back words"
        ReviewStub.state.bumpProposalID()
        await decision.load(item: item, api: api, resources: resources)
        XCTAssertTrue(decision.changed)
        XCTAssertEqual(decision.revisionDraft, "Keep my send-back words")
        XCTAssertFalse(decision.ready)
    }

    func testStaleReviewModelCannotOverwriteNewTranscriptionOnNoteAppearance() async throws {
        let (decision, _, _) = try await setupDecision()
        let id = try XCTUnwrap(decision.revisionDraftID)
        let store = LocalStore.shared, server = "https://review.invalid"
        func transcribe(_ text: String) {
            store.saveDraft(text, server: server, id: id)
            store.notifyDraftChanged(server: server, id: id, text: text)
        }
        for old in ["", "For Rosa:"] {
            decision.revisionDraft = old
            let spoken = old.isEmpty ? "Recovered recording" : "For Rosa: Recovered recording"
            transcribe(spoken)
            decision.revisionDraft = old // The field repeats its old value on appearance.
            XCTAssertEqual(store.draft(server: server, id: id), spoken)
            decision.refreshVoiceDraft()
            XCTAssertEqual(decision.revisionDraft, spoken)
            decision.revisionDraft = ""
            XCTAssertEqual(store.draft(server: server, id: id), "", "The User can clear the reloaded note")
        }

        decision.revisionDraft = "For Rosa:"
        transcribe("For Rosa: Recovered recording")
        decision.revisionDraft = "For Rosa: New words"
        decision.refreshVoiceDraft()
        XCTAssertEqual(decision.revisionDraft, "For Rosa: New words Recovered recording")
        XCTAssertEqual(store.draft(server: server, id: id), decision.revisionDraft)
    }
}

private extension ReviewDecision {
    func sendBack(api: APIClient, message: String) async -> Bool {
        guard let captured = captureSendBack(api: api, message: message) else { return false }
        return await sendBack(captured, api: api)
    }
}

private final class ReviewStubState: @unchecked Sendable {
    private let lock = NSLock()
    private var ticket = Data() { didSet { version += 1 } }
    private var manifest = Data() { didSet { version += 1 } }
    private var version = 0
    private var recorded: [URLRequest] = []
    private var stubUploads = StubUploads()
    var uploads: StubUploads { lock.withLock { stubUploads } }
    private var failing = false
    private var operationResponse: (Int, Data)?
    private var operationRequests: [URLRequest] = []
    private var operationReceipts: [String: Data] = [:]
    private var nextTicketReadFailure: URLError.Code?
    private var ticketReadRequests: [URLRequest] = []
    var scopeTicketReads: [URLRequest] { lock.withLock { ticketReadRequests } }
    private var readsBeforeFailure = 0
    private var oldSharedTicket: (data: Data, version: Int)?
    func keepSharedTicket() { lock.withLock { oldSharedTicket = (ticket, version) } }
    private var sharedTicketReadCount = 0
    var sharedTicketReads: Int { lock.withLock { sharedTicketReadCount } }
    var holdsVersionChecks: Bool {
        get { lock.withLock { holding } }
        set { lock.withLock { holding = newValue } }
    }
    private var holding = false
    func failNextTicketRead(_ code: URLError.Code = .networkConnectionLost, after reads: Int = 0) {
        lock.withLock { nextTicketReadFailure = code; readsBeforeFailure = reads }
    }
    func setReviewNote(_ note: String?) {
        lock.withLock {
            var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
            object["review_note"] = note ?? NSNull()
            ticket = try! JSONSerialization.data(withJSONObject: object)
        }
    }
    var protectedWrites: [URLRequest] { lock.withLock { operationRequests.filter { $0.httpMethod == "POST" } } }
    var protectedRequests: [URLRequest] { lock.withLock { operationRequests } }
    func setProtectedResponse(status: Int, data: Data) {
        lock.withLock { operationResponse = (status, data) }
    }
    var writes: [URLRequest] { lock.withLock { recorded } }
    var failWrites: Bool {
        get { lock.withLock { failing } }
        set { lock.withLock { failing = newValue } }
    }
    func reset(ticket: Data, manifest: Data) {
        lock.withLock { self.ticket = ticket; self.manifest = manifest; olderHome = nil; recorded = []; stubUploads = StubUploads(); failing = false; operationResponse = nil; operationRequests = []; operationReceipts = [:]; nextTicketReadFailure = nil; ticketReadRequests = []; oldSharedTicket = nil; holding = false }
    }
    func change(_ fields: [String: Any]) {
        lock.withLock {
            let object = (try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]).merging(fields) { _, new in new }
            ticket = try! JSONSerialization.data(withJSONObject: object)
        }
    }
    private func sharedBody(_ key: String) -> (data: Data, revision: String) {
        if key.contains("manifest") { return (manifest, String(version)) }
        let shared = oldSharedTicket ?? (data: ticket, version: version)
        return (shared.data, String(shared.version))
    }
    private func sharedAnswer(_ request: URLRequest) -> (Int, Data)? {
        let query = URLComponents(url: request.url!, resolvingAgainstBaseURL: false)!.queryItems ?? []
        func json(_ value: Any) -> Data { try! JSONSerialization.data(withJSONObject: value) }
        switch request.url!.path {
        case "/api/resource-versions":
            if let code = nextTicketReadFailure, readsBeforeFailure == 0 { return (code.rawValue, Data()) }
            let keys = try! JSONDecoder().decode([String].self, from: Data(query.first { $0.name == "keys" }!.value!.utf8))
            return (200, json(["epoch": "home", "resources": keys.map { ["key": $0, "revision": sharedBody($0).revision] }]))
        case "/api/resource-body":
            let key = query.first { $0.name == "key" }!.value!, body = sharedBody(key)
            if key.hasSuffix("/workspace") {
                sharedTicketReadCount += 1
                if let code = takeTicketReadFailure() { return (code.rawValue, Data()) }
            }
            return (200, json(["epoch": "home", "key": key, "revision": body.revision,
                               "body": try! JSONSerialization.jsonObject(with: body.data)] as [String: Any]))
        default: return nil
        }
    }
    private func takeTicketReadFailure() -> URLError.Code? {
        guard let code = nextTicketReadFailure else { return nil }
        if readsBeforeFailure > 0 { readsBeforeFailure -= 1; return nil }
        nextTicketReadFailure = nil
        return code
    }
    private var olderHome: (ticket: Data, takesPlainApproval: Bool)?
    func useOlderHome(takesPlainApproval: Bool, manifest: Data) {
        lock.withLock {
            olderHome = (ticket, takesPlainApproval)
            var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
            object["stage_reviewers"] = nil
            ticket = try! JSONSerialization.data(withJSONObject: object)
            self.manifest = manifest
        }
    }
    func updateHome() { lock.withLock { if let olderHome { ticket = olderHome.ticket }; olderHome = nil } }
    func bumpProposalID() {
        lock.withLock {
            var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
            bumpProposalID(in: &object)
            ticket = try! JSONSerialization.data(withJSONObject: object)
        }
    }
    func replaceProposal() {
        lock.withLock {
            var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
            bumpProposalID(in: &object)
            var proposal = object["pending_proposal"] as! [String: Any]
            proposal["created_at"] = (proposal["created_at"] as! Double) + 60
            proposal["body"] = "A newer version"
            object["pending_proposal"] = proposal
            ticket = try! JSONSerialization.data(withJSONObject: object)
        }
    }
    func fileNextStage() {
        replaceProposal()
        lock.withLock {
            var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
            var plan = object["stage_reviewers"] as! [String: Any], proposal = object["pending_proposal"] as! [String: Any]
            plan["needs_implementation"] = object["ceiling_holder"]
            proposal["field"] = "implementation"
            object["stage"] = "needs_implementation"
            object["stage_reviewers"] = plan
            object["pending_proposal"] = proposal
            ticket = try! JSONSerialization.data(withJSONObject: object)
        }
    }
    private func bumpProposalID(in object: inout [String: Any]) {
        guard var proposal = object["pending_proposal"] as? [String: Any] else { return }
        proposal["proposal_id"] = (proposal["proposal_id"] as! Int) + 1
        object["pending_proposal"] = proposal
    }
    func response(_ input: URLRequest) -> (Int, Data) {
        lock.withLock {
            if let answer = try! stubUploads.answer(input) { return (200, answer) }
            var request = input
            if request.httpMethod == "POST" || request.httpMethod == "PATCH" {
                if request.httpBody == nil, let stream = request.httpBodyStream {
                    stream.open(); defer { stream.close() }
                    var data = Data(); var buffer = [UInt8](repeating: 0, count: 4096)
                    while stream.hasBytesAvailable { let count = stream.read(&buffer, maxLength: buffer.count); if count <= 0 { break }; data.append(buffer, count: count) }
                    request.httpBody = data
                }
            }
            if request.httpMethod == "PATCH" {
                recorded.append(request)
                let body = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                var object = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
                let changes = body["stage_reviewers"] as! [String: Any]
                var plan = object["stage_reviewers"] as! [String: Any]
                plan.merge(changes) { _, new in new }
                object["stage_reviewers"] = plan
                if let holder = changes[object["stage"] as! String] as? [String: String],
                   holder != (object["ceiling_holder"] as? [String: String]) {
                    object["ceiling_holder"] = holder
                    bumpProposalID(in: &object)
                }
                ticket = try! JSONSerialization.data(withJSONObject: object)
                return (200, Data("{}".utf8))
            }
            if request.httpMethod == "GET", request.url!.path == "/api/tickets" {
                ticketReadRequests.append(request)
                if let code = takeTicketReadFailure() { return (code.rawValue, Data()) }
            }
            if let answer = sharedAnswer(request) { return answer }
            if request.url!.path.contains("/decision-operations/") {
                operationRequests.append(request)
                if let operationResponse { return operationResponse }
                let id = request.url!.lastPathComponent
                if let receipt = operationReceipts[id] { return (200, receipt) }
                if request.httpMethod == "GET" {
                    return (200, Data("{\"receipt_contract\":1,\"receipt\":null}".utf8))
                }
                let command = try! JSONSerialization.jsonObject(with: request.httpBody!) as! [String: Any]
                let currentTicket = try! JSONSerialization.jsonObject(with: ticket) as! [String: Any]
                let current = currentTicket["pending_proposal"] as! [String: Any]
                let decision = command["decision"] as! String
                let proposalID = command["proposal_id"] as! Int
                if olderHome != nil, command["expected_stage_reviewers"] != nil {
                    return (400, Data("{\"error\":{\"code\":\"validation\",\"message\":\"unknown decision command fields\"}}".utf8))
                }
                let needsHolder = olderHome?.takesPlainApproval == false && decision == "approve" && command["next_holder"] == nil
                let refused = failing || needsHolder || current["proposal_id"] as? Int != proposalID
                let action = decision == "approve" ? "accepting" : "sending it back"
                var problem: Any = NSNull()
                if needsHolder {
                    problem = ["code": "scope_missing", "message": "approval requires next_holder",
                               "detail": ["missing": ["next_holder"]]] as [String: Any]
                } else if refused {
                    problem = ["code": "validation", "message": "the visible proposal changed; read it again before \(action)",
                               "detail": [String: String]()] as [String: Any]
                }
                let receipt: [String: Any] = [
                    "operation_id": id, "ticket_id": currentTicket["id"]!, "decision": decision,
                    "field": command["field"]!, "proposal_id": proposalID,
                    "outcome": refused ? "refused" : "applied", "created_at": 100,
                    "transition": refused ? NSNull() : [
                        "stage": "needs_implementation", "ceiling": "needs_implementation",
                        "ceiling_holder": ["kind": "owner", "id": "owner"],
                        "ticket_status": "ready", "proposal_id": proposalID + 1,
                    ],
                    "error": problem,
                ]
                let data = try! JSONSerialization.data(withJSONObject: ["receipt_contract": 1, "receipt": receipt])
                operationReceipts[id] = data
                return (200, data)
            }
            if request.httpMethod == "POST" {
                recorded.append(request)
                if request.url!.path.hasSuffix("voice-transcriptions") { return (200, Data("{\"transcript\":\"Add the opened state.\"}".utf8)) }
                return failing ? (400, Data("{\"error\":{\"code\":\"validation\",\"message\":\"the visible proposal changed; read it again before sending back\"}}".utf8)) : (200, Data("{}".utf8))
            }
            return (200, request.url!.path.contains("manifest") ? manifest : ticket)
        }
    }
}

private final class ReviewStub: URLProtocol, @unchecked Sendable {
    static let state = ReviewStubState()
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host == "review.invalid" }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        if Self.state.holdsVersionChecks, request.url?.path == "/api/resource-versions" { return }
        let (status, data) = Self.state.response(request)
        if status < 0 {
            client?.urlProtocol(self, didFailWithError: URLError(URLError.Code(rawValue: status)))
            return
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
