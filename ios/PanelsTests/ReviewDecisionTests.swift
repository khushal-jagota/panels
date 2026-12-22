import XCTest
import UniformTypeIdentifiers
@testable import Panels

/// No live writes. The real adapter runs against URLProtocol's in-memory transport.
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
    private func setupDecision() async throws -> (ReviewDecision, APIClient, ReviewItem) {
        // The shared store remembers each moved note for the whole run.
        LocalStore.shared.carriedDrafts = [:]
        for kind in ["cache", "draft", "attachments", "outbox"] {
            for entry in try LocalStore.shared.records(server: "https://review.invalid", kind: kind) {
                try LocalStore.shared.remove(server: "https://review.invalid", kind: kind, id: entry.key.components(separatedBy: "\u{1f}").last!)
            }
        }
        let ticket = try fixture("ticket-full")
        let detail = try APIClient.decoder().decode(TicketDetail.self, from: ticket)
        let proposal = try XCTUnwrap(detail.pendingProposal)
        ReviewStub.state.reset(ticket: ticket, manifest: Data("""
        {"worker_types":[{"worker_type":"\(detail.workerType ?? "")","stages":[{"id":"\(detail.stage)","label":"Current"},{"id":"needs_implementation","label":"Next gate"},{"id":"done","label":"Done"}],"advance":{"\(detail.stage)":"needs_implementation"},"fields":[{"id":"\(proposal.field)","label":"Proposal"}],"ceiling_range":["\(detail.stage)","needs_implementation","done"]}]}
        """.utf8))
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [ReviewStub.self]
        let api = APIClient(baseURL: URL(string: "https://review.invalid")!, session: URLSession(configuration: configuration))
        let item = ReviewItem(reviewItemType: "proposal", ticketId: detail.id, field: proposal.field, title: detail.title, waitingSince: proposal.createdAt)
        let decision = ReviewDecision()
        await decision.load(item: item, api: api)
        XCTAssertTrue(decision.ready)
        return (decision, api, item)
    }

    private func approve(_ decision: ReviewDecision, api: APIClient, ceiling: String, holder: Principal,
                         captured: ReviewDecision.Approval? = nil) async -> Bool {
        guard let approval = captured ?? decision.captureApproval(api: api, includeNote: false) else { return false }
        return await decision.approve(approval, api: api, ceiling: ceiling, holder: holder)
    }

    /// A dropped read keeps the loaded approval available offline.
    func testDroppedTicketReadShowsNoErrorAndKeepsTheCardReady() async throws {
        let (decision, api, item) = try await setupDecision()
        ReviewStub.state.failNextTicketRead()
        await decision.load(item: item, api: api)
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
        await decision.load(item: item, api: api)
        XCTAssertEqual(decision.error, URLError(.serverCertificateUntrusted).localizedDescription)
        XCTAssertTrue(decision.ready, "The loaded proposal stays")
        await decision.load(item: item, api: api)
        XCTAssertNil(decision.error)

        // The card with no proposal shows the reason at once, not only after another answer.
        let unread = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field,
                                title: item.title, waitingSince: item.waitingSince + 1)
        let empty = ReviewDecision()
        ReviewStub.state.failNextTicketRead(.serverCertificateUntrusted)
        await empty.load(item: unread, api: api)
        XCTAssertEqual(empty.error, URLError(.serverCertificateUntrusted).localizedDescription)
    }

    /// A first read that fails says so, but only after the home answers something else.
    func testFailedFirstReadIsReportedOnlyOnceTheHomeAnswers() async throws {
        let (_, api, item) = try await setupDecision()
        // No saved copy matches this item, so the card has no proposal to show.
        let unread = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field,
                                title: item.title, waitingSince: item.waitingSince + 1)
        let answering = ReviewDecision()
        ReviewStub.state.failNextTicketRead(.timedOut)
        await answering.load(item: unread, api: api)
        XCTAssertEqual(answering.failureNote(contact: nil), ReviewFailedRead.timeoutMessage)

        let connection = ServerConnection(server: api.baseURL)
        connection.begin()
        for code in [URLError.Code.timedOut, .networkConnectionLost] {
            let lost = ReviewDecision()
            ReviewStub.state.failNextTicketRead(code)
            await lost.load(item: unread, api: APIClient(baseURL: api.baseURL, session: api.session, serverConnection: connection))
            XCTAssertNil(lost.failureNote(contact: connection.contact), "Nothing answered yet, so the connection banner explains it")
            connection.answered(connection.attempt(server: api.baseURL))
            XCTAssertNotNil(lost.failureNote(contact: connection.contact), "The home answers again, so the card does not spin without end")
        }
    }

    /// One tap must never skip a Reviewer that this phone has not seen.
    func testOneTapApprovalNeedsACompleteCurrentPlanWithNoLaterReviewer() async throws {
        let (decision, api, item) = try await setupDecision()
        let manifest = try XCTUnwrap(decision.manifest)
        var ticket = try XCTUnwrap(decision.ticket)
        XCTAssertTrue(decision.ticketIsCurrent)
        XCTAssertFalse(manifest.isFinalApproval(at: ticket.stage))
        XCTAssertTrue(manifest.approvesInOneTap(ticket, isCurrent: true))
        XCTAssertFalse(manifest.approvesInOneTap(ticket, isCurrent: false))

        let plan = try XCTUnwrap(ticket.stageReviewers)
        ticket.stageReviewers = plan.merging(["needs_implementation": Principal(kind: "owner", id: "owner")]) { _, new in new }
        XCTAssertFalse(manifest.approvesInOneTap(ticket, isCurrent: true), "A later stage has a Reviewer")
        ticket.stageReviewers = plan.filter { $0.key == ticket.stage }
        XCTAssertFalse(manifest.approvesInOneTap(ticket, isCurrent: true), "A later stage is missing from the plan")
        ticket.stageReviewers = nil
        XCTAssertFalse(manifest.approvesInOneTap(ticket, isCurrent: true), "The plan did not load")

        ReviewStub.state.failNextTicketRead()
        await decision.load(item: item, api: api)
        XCTAssertFalse(decision.ticketIsCurrent, "A read that failed leaves an older copy")
    }

    /// The home `7f7ffcd08`, before review plans. `next` is the Stage after the one that waits.
    private func setupOlderHome(next: String, field: String? = nil, last: Bool = false) async throws -> (ReviewDecision, APIClient, ReviewItem) {
        let (loaded, api, item) = try await setupDecision()
        let ticket = try XCTUnwrap(loaded.ticket)
        let after: [String: Any] = ["id": next, "label": "Next", "gating_field": field as Any? ?? NSNull(), "is_terminal": last]
        let stages: [[String: Any]] = [["id": ticket.stage, "label": "Current"], after] + (last ? [] : [["id": "done", "label": "Done", "is_terminal": true]])
        let manifest: [String: Any] = ["worker_type": ticket.workerType ?? "", "stages": stages,
            "advance": last ? [ticket.stage: next] : [ticket.stage: next, next: "done"],
            "fields": [["id": item.field, "label": "Proposal"]], "ceiling_range": [ticket.stage, next]]
        ReviewStub.state.useOlderHome(takesPlainApproval: last || field == "consequences",
                                      manifest: try JSONSerialization.data(withJSONObject: ["worker_types": [manifest]]))
        let decision = ReviewDecision(), exact = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
            waitingSince: item.waitingSince, proposalID: loaded.proposal?.proposalID)
        await decision.load(item: exact, api: api)
        XCTAssertTrue(decision.ticketIsCurrent)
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
            XCTAssertTrue(try XCTUnwrap(decision.manifest).approvesInOneTap(ticket, isCurrent: false), "There is nothing to choose")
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
            let frozen = try await Outbox.shared.prepareApproval(work, server: server, noteCapturedAt: .now, attachmentsCapturedAt: .now)
            try await Outbox.shared.saveApproval(frozen, proposal: proposal, api: api) {}
            await settle(api)
            let saved = try XCTUnwrap(LocalStore.shared.outgoing.decisionSummaries(server: server, ticketID: ticket.id).last)
            XCTAssertTrue(saved.refused)
            let refusal = try XCTUnwrap(ReviewSavedWork.refusals([saved], live: [item], title: { _ in nil }).first?.decision)

            let card = ReviewDecision()
            card.restoreRefusedNote(api: api, item: item)
            await card.load(item: item, api: api)
            XCTAssertEqual(refusal.shown(on: card.ticket)?.title(ends: false), "Not approved")
            XCTAssertEqual(refusal.shown(on: card.ticket)?.text, "Update Regular Staff on your home first")
            XCTAssertNil(card.error)
            XCTAssertEqual(card.revisionDraft, "Keep the wide layout")

            ReviewStub.state.updateHome()
            await card.load(item: item, api: api)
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
        await decision.load(item: item, api: api)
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

    /// The view gives a Ticket's record only after its card asks, so the stamp comes after the read.
    func testAFirstStampAfterTheReadKeepsOneTapAndALaterOneDoesNot() async throws {
        let (_, api, item) = try await setupDecision()
        let decision = ReviewDecision()
        await decision.load(item: item, api: api, stamp: { nil })
        XCTAssertTrue(decision.planIsCurrent(stamp: nil))
        decision.accept(stamp: "first")
        XCTAssertTrue(decision.planIsCurrent(stamp: "first"))
        decision.accept(stamp: "second")
        XCTAssertFalse(decision.planIsCurrent(stamp: "second"), "The Ticket changed after the read")

        // The stamp comes while the read runs.
        var stamps: [String?] = [nil, "second"]
        await decision.load(item: item, api: api, stamp: { stamps.removeFirst() })
        XCTAssertTrue(decision.planIsCurrent(stamp: "second"))
        // The Ticket changes while the read runs: the read belongs to the older stamp.
        await decision.load(item: item, api: api, stamp: { "second" })
        XCTAssertFalse(decision.planIsCurrent(stamp: "third"))

        let failed = ReviewDecision()
        ReviewStub.state.failNextTicketRead()
        await failed.load(item: item, api: api, stamp: { nil })
        failed.accept(stamp: "first")
        XCTAssertFalse(failed.planIsCurrent(stamp: "first"), "A copy from this phone stays unproven")
    }

    func testReadOnlyApprovalIgnoresLegacyEditsAndCarriesExactProposalIDAndNextGate() async throws {
        let (original, api, item) = try await setupDecision()
        let proposalID = try XCTUnwrap(original.proposal?.proposalID)
        let identity = DecisionGuidance.draftIdentity(ticketID: item.ticketId, proposal: try XCTUnwrap(original.proposal))
        LocalStore.shared.saveDraft("An old proposal edit", server: "https://review.invalid", id: identity + ":edit")
        let decision = ReviewDecision()
        await decision.load(item: item, api: api)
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
        // Saving the scope with the same reviewer keeps the proposal number.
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

        // A handoff keeps the proposal open under a new number and invalidates the old approval.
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

        // After a lost answer, the saved move counts, and a next stage with the same Reviewer does not.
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
        // An approval without a note holds no draft.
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
        // The note has files and no words.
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
                     draftID: DecisionGuidance.draftIdentity(ticketID: ticket.id, proposal: next) + ":guidance", recoverConversationID: false)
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
        // The first load names this note as the one to follow.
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

        // A note that was written while the earlier one waited is the newest, so it is the one that follows.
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
        decision.revisionDraft = "A newer draft behind the approval sheet"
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
        XCTAssertEqual(command.message, displayed.text, "Only text shown by the approval sheet enters the request")
        XCTAssertEqual(LocalStore.shared.draft(server: displayed.server, id: draftID), "A newer draft behind the approval sheet")
        XCTAssertTrue(ReviewStub.state.writes.isEmpty, "Approval notes never use a separate chat send")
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

        // The receipt arrives after the same attachments are removed and restored.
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
        let frozen = try await Outbox.shared.prepareApproval(work, server: server,
            noteCapturedAt: try XCTUnwrap(captured.guidance?.capturedAt), attachmentsCapturedAt: work.created)
        XCTAssertNil(frozen.decisionDraftUpdatedAt)
        XCTAssertNotNil(frozen.decisionAttachmentVersion?.updatedAt)
        try store.put(server: server, kind: "attachments", id: draftID, data: Data("[]".utf8))
        try store.put(server: server, kind: "attachments", id: draftID, data: files)
        try await Outbox.shared.saveApproval(frozen, proposal: proposal, api: api, didSave: {})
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
            proposal: proposal, loadedServer: "https://other.invalid", loadedIdentity: DecisionGuidance.draftIdentity(ticketID: displayed.ticketID, proposal: proposal)))
        XCTAssertNil(DecisionGuidance.capture(text: displayed.text, server: displayed.server, ticketID: displayed.ticketID,
            proposal: proposal, loadedServer: displayed.server, loadedIdentity: "an old proposal"))
        let other = APIClient(baseURL: URL(string: "https://other.invalid")!)
        let foreign = await approve(decision, api: other, ceiling: "needs_implementation", holder: .init(kind: "owner", id: "owner"), captured: captured)
        XCTAssertFalse(foreign)
        ReviewStub.state.bumpProposalID()
        await decision.load(item: item, api: api, discardDraft: true)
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
        await decision.load(item: item, api: api)
        // GET caching is asynchronous; prove the replacement cache, not a still-valid A cache.
        await LocalStore.shared.flushCache()
        let strictOld = ReviewDecision()
        await strictOld.load(item: exactOld, api: api)
        XCTAssertTrue(strictOld.changed, "A same-second replacement cannot bind the old queue item")
        XCTAssertNil(strictOld.ticket, "Neither cached nor live replacement may populate the old item")
        XCTAssertTrue(decision.changed)
        XCTAssertEqual(decision.revisionDraft, "Keep my unsaved note")
        let returned = await decision.sendBack(api: api, message: "Revise it")
        let approved = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertFalse(returned); XCTAssertFalse(approved)
        XCTAssertTrue(ReviewStub.state.writes.isEmpty)
        await decision.load(item: item, api: api, discardDraft: true)
        XCTAssertTrue(decision.ready)
        XCTAssertEqual(decision.revisionDraft, "")
        ReviewStub.state.bumpProposalID()
        let staleGesture = await approve(decision, api: api, ceiling: "needs_implementation", holder: Principal(kind: "owner", id: "owner"))
        XCTAssertTrue(staleGesture) // Saved locally; the protected server compares this exact proposal id.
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
        await decision.load(item: item, api: api)
        XCTAssertNil(decision.ticket?.conversationId)
        let saved = await decision.sendBack(api: api, message: "Check the totals too")
        XCTAssertTrue(saved)
        await settle(api)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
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
        XCTAssertEqual(work.note, "Not sent · the visible proposal changed; read it again before sending it back")
        // Later terminal facts for other identities, and success for this identity, are not errors.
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
        await restored.load(item: item, api: api)
        XCTAssertEqual(restored.error, work.note)
        XCTAssertEqual(restored.revisionDraft, decision.revisionDraft)
        XCTAssertTrue(restored.ready)
        ReviewStub.state.bumpProposalID()
        let replacement = ReviewDecision()
        await replacement.load(item: item, api: api, discardDraft: true)
        XCTAssertNil(replacement.error, "A replacement proposal must not inherit an old decision error")
        XCTAssertEqual(replacement.revisionDraft, "")

    }

    /// Risk: a refused decision's card comes back without the note and pictures the owner
    /// wrote, as when its proposal no longer waits and the card is rebuilt from the refusal.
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
        // The refused card, rebuilt from the refusal alone.
        let refused = ReviewItem(reviewItemType: "proposal", ticketId: item.ticketId, field: item.field, title: item.title,
                                 waitingSince: proposal.createdAt, proposalID: proposal.proposalID)
        let restored = ReviewDecision()
        restored.restoreRefusedNote(api: api, item: refused)
        XCTAssertEqual(restored.revisionDraft, "Please split the screens")
        XCTAssertEqual(restored.noteAttachments.attachments.map(\.fileName), ["notes.txt"])
        XCTAssertEqual(restored.noteAttachments.attachments.first?.mediaType, "text/plain")
    }

    /// A refused note, and Review over the versions that come after it. The Ticket's proposal
    /// has the number 1 here, and each later version comes one second later. A card without a
    /// positive proposal number has no version, so the version before the Ticket's gets 1.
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
        /// The read before the card opens.
        func readAhead(_ version: Int, handoff: Int = 0) -> String {
            DecisionGuidance.restoreNote(server: server, ticketID: item.ticketId, proposal: proposal(version, handoff: handoff))
        }
        func decide(_ id: String, _ version: Int, _ state: PendingWork.State = .waiting) throws {
            try Outbox.shared.save(PendingWork(id: id, created: .now, kind: .sendBack, ticketID: item.ticketId,
                proposal: proposal(version), guidance: note(version), draftID: box(version)), server: server)
            if state != .waiting { try LocalStore.shared.outgoing.settle(server: server, id: id, state: state, note: "Not sent · the visible proposal changed") }
        }
        func update(_ cards: [ReviewItem]) {
            savedWork.refresh(server)
            session.update(review: ReviewResponse(items: cards, current: true), store: store,
                           savedWork: savedWork, session: 1, connected: false)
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
    /// reader, or the refusal never shows. Leaving the card opens it again with its reason, and
    /// a decision on it leaves the refusal as its own card.
    func testRefusalForAnOpenNewerVersionIsTheNextCard() async throws {
        let review = try await refusedNote()
        try review.decide("old", 1)
        review.update([review.card(2)]); review.session.startPass(.new)
        try LocalStore.shared.outgoing.settle(server: review.server, id: "old", state: .failed, note: "Not sent · changed")
        review.update([review.card(2)])
        XCTAssertEqual(review.session.shown?.id, review.card(2).id)
        XCTAssertNil(review.reason, "Nothing changes under the reader")
        XCTAssertNil(review.note(2))
        let presentation = review.session.exits
        review.session.skip(review.card(2), store: review.store)
        XCTAssertEqual(review.session.shown?.id, review.card(2).id)
        XCTAssertNotEqual(review.session.exits, presentation, "The card opens again")
        XCTAssertEqual(review.reason, "A newer version came in. This is it.")

        // The reader decides the newer version before the refusal reached it.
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
            // The newer version was never open on this phone.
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
                await opened.load(item: card(number), api: api)
                XCTAssertEqual(opened.revisionDraft, "", "The note waits until the card opens")
            }
            opened.restoreRefusedNote(api: api, item: card(number))
            await opened.load(item: card(number), api: api)
            XCTAssertEqual(opened.revisionDraft, "Please split the screens")
            ReviewStub.state.bumpProposalID()
            let moved = ReviewDecision()
            await moved.load(item: card(number + 1), api: api)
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
    /// that the note arrived. It is one card until it is dismissed, also after a day and a
    /// restart. One whose box the owner emptied stays on the phone for ever.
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
        // Dismiss.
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
            session.update(review: ReviewResponse(items: [card], current: true), store: store, savedWork: savedWork, session: 1, connected: true)
        }
        update(); session.startPass(.new)
        let decision = session.decisions.decision(for: card)
        await decision.load(item: card, api: api)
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
        await again.load(item: card, api: api)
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
        // Restored attempted work looks up its operation before any current proposal read.
        ReviewStub.state.failWrites = true
        await restored.drain(api: api)
        await restored.drain(api: api)
        let request = try XCTUnwrap(ReviewStub.state.protectedWrites.first)
        let posted = try XCTUnwrap(JSONSerialization.jsonObject(with: request.httpBody!) as? [String: Any])
        XCTAssertEqual(posted["proposal_id"] as? Int, proposal.proposalID)
        XCTAssertEqual(ReviewStub.state.protectedWrites.count, 1)
        let saved = try XCTUnwrap(Outbox(store: LocalStore(url: url)).entries(server).first)
        XCTAssertEqual(saved.state, .failed)
        XCTAssertEqual(saved.note, "Not sent · the visible proposal changed; read it again before sending it back")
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

    func testGuidanceAloneIsKeptWhenProposalChanges() async throws {
        let (decision, api, item) = try await setupDecision()
        decision.revisionDraft = "Keep my send-back words"
        ReviewStub.state.bumpProposalID()
        await decision.load(item: item, api: api)
        XCTAssertTrue(decision.changed)
        XCTAssertEqual(decision.revisionDraft, "Keep my send-back words")
        XCTAssertFalse(decision.ready)
    }

    func testStaleReviewModelCannotOverwriteNewTranscriptionOnNoteAppearance() async throws {
        let (decision, _, _) = try await setupDecision()
        let id = try XCTUnwrap(decision.revisionDraftID)
        LocalStore.shared.saveDraft("Recovered recording", server: "https://review.invalid", id: id)
        decision.revisionDraft = "" // SwiftUI may set the existing binding value on appearance.
        XCTAssertEqual(LocalStore.shared.draft(server: "https://review.invalid", id: id), "Recovered recording")
        decision.refreshVoiceDraft()
        XCTAssertEqual(decision.revisionDraft, "Recovered recording")
    }
}

private final class ReviewStubState: @unchecked Sendable {
    private let lock = NSLock()
    private var ticket = Data()
    private var manifest = Data()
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
    func failNextTicketRead(_ code: URLError.Code = .networkConnectionLost, after reads: Int = 0) {
        lock.withLock { nextTicketReadFailure = code; readsBeforeFailure = reads }
    }
    /// Nil sends null, as a home that knows the field does.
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
        lock.withLock { self.ticket = ticket; self.manifest = manifest; olderHome = nil; recorded = []; stubUploads = StubUploads(); failing = false; operationResponse = nil; operationRequests = []; operationReceipts = [:]; nextTicketReadFailure = nil; ticketReadRequests = [] }
    }
    /// Answers as the home before review plans, which gives and takes no plan.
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
    /// The Worker proposed again: new words, a new number and a later time.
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
    /// The proposal is approved elsewhere, and the next stage waits for the same Reviewer.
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
                if nextTicketReadFailure != nil, readsBeforeFailure > 0 { readsBeforeFailure -= 1 }
                else if let code = nextTicketReadFailure { nextTicketReadFailure = nil; return (code.rawValue, Data()) }
            }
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
