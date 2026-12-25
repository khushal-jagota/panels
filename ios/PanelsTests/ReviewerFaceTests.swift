import CoreGraphics
import SwiftUI
import XCTest
@testable import Panels

final class ReviewerFaceTests: XCTestCase {
    /// Risk: light and dark palettes render identical pixels, or the small drawing fails to paint.
    func testUserPainterDrawsDistinctLightAndDarkImages() throws {
        let painter = FeltPainter()
        let light20 = painter.userImage(points: 20, scale: 3, theme: .light)
        let dark20 = painter.userImage(points: 20, scale: 3, theme: .dark)
        let dark24 = painter.userImage(points: 24, scale: 3, theme: .dark)
        XCTAssertEqual(light20.width, 60)
        XCTAssertEqual(dark20.width, 60)
        XCTAssertEqual(dark24.width, 72)

        let lightPixels = try XCTUnwrap(light20.dataProvider?.data as Data?)
        let darkPixels = try XCTUnwrap(dark20.dataProvider?.data as Data?)
        XCTAssertTrue(lightPixels.contains { $0 != 0 })
        XCTAssertTrue(darkPixels.contains { $0 != 0 })
        XCTAssertNotEqual(lightPixels, darkPixels)

        XCTAssertFalse(AvatarCatalog.characters.contains("user"))
        XCTAssertFalse(AvatarCatalog.characters.contains("owner"))
    }

    /// Risk: a Reviewer principal maps to the wrong face, or "None" gets a face on the button.
    func testReviewerAvatarMapsEachPrincipalAndNone() {
        let owner = Principal(kind: "owner", id: "owner")
        let chief = Principal(kind: "chief", id: "chief")
        let manager = Principal(kind: "manager", id: "m_panels")
        let worker = Principal(kind: "worker", id: "w_1")

        XCTAssertEqual(ReviewerAvatar.forReviewer(owner), .user)
        XCTAssertEqual(ReviewerAvatar.forReviewer(chief), .staff(.chief))
        XCTAssertEqual(ReviewerAvatar.forReviewer(manager), .staff(.manager("m_panels")))
        XCTAssertEqual(ReviewerAvatar.forReviewer(nil), .none)
        XCTAssertEqual(ReviewerAvatar.forReviewer(worker), .none)

        let agent = Principal(kind: "agent", id: "claude/claude-opus-5-6/high")
        XCTAssertEqual(ReviewerAvatar.forReviewer(agent), .agent("claude"))
        XCTAssertEqual(agent.agentName, "Opus 5.6")
        XCTAssertEqual(Principal.agent(backend: "hermes", model: "openai/gpt-5.5", effort: "").agentRun?.model, "openai/gpt-5.5")
    }

    /// Risk: a moved proposal returns only a name, so the card shows the User's face beside the
    /// Manager's or The Boss's name.
    func testMovedReviewerReturnsNameAndPrincipal() throws {
        let item = ReviewItem(reviewItemType: "proposal", ticketId: "t_moved", field: "implementation",
                              title: "Test", waitingSince: 100, proposalID: 7)

        let managerSnapshot = try viewSnapshot(records: [
            ticketRecord(id: "t_moved", holderKind: "manager", holderID: "m_ios", waitingSince: 100, proposalID: 7),
            managerRecord(id: "m_ios", title: "Panels iPhone app"),
            chiefRecord(label: "The Boss")
        ])
        let managerMoved = try XCTUnwrap(NavigationPresentation(managerSnapshot.content.records).movedReviewer(for: item, in: managerSnapshot))
        XCTAssertEqual(managerMoved, MovedReviewer(name: "Panels iPhone app", principal: Principal(kind: "manager", id: "m_ios")))
        XCTAssertEqual(ReviewerAvatar.forReviewer(managerMoved.principal), .staff(.manager("m_ios")))

        let chiefSnapshot = try viewSnapshot(records: [
            ticketRecord(id: "t_moved", holderKind: "chief", holderID: "chief", waitingSince: 100, proposalID: 7),
            chiefRecord(label: "The Boss")
        ])
        let chiefMoved = try XCTUnwrap(NavigationPresentation(chiefSnapshot.content.records).movedReviewer(for: item, in: chiefSnapshot))
        XCTAssertEqual(chiefMoved, MovedReviewer(name: "The Boss", principal: Principal(kind: "chief", id: "chief")))
        XCTAssertEqual(ReviewerAvatar.forReviewer(chiefMoved.principal), .staff(.chief))
    }

    /// Risk: a Reviewer face wraps a stage row (including with a long agent name),
    /// or appears at accessibility text sizes.
    func testStageHeaderFitUsesWidthLabelTitleAndTextSize() {
        XCTAssertTrue(StageHeaderFit.showsFace(availableWidth: 361, label: "What Changes", hasMark: true, dynamicTypeSize: .large))
        XCTAssertTrue(StageHeaderFit.showsFace(availableWidth: 361, label: "Implementation", hasMark: false, dynamicTypeSize: .large))
        XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 220, label: "What Changes", hasMark: true, dynamicTypeSize: .large))
        XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 343, label: "Proposed Follow-up and Verification", hasMark: true, dynamicTypeSize: .large))

        let baseNeeded = StageHeaderFit.requiredWidth(label: "Implementation", hasMark: false, dynamicTypeSize: .large)
        let movedNeeded = StageHeaderFit.requiredWidth(label: "Implementation", hasMark: false,
                                                       reviewWords: "Claude Opus 5.6 Extended review", dynamicTypeSize: .large)
        XCTAssertGreaterThan(movedNeeded, baseNeeded)
        XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: baseNeeded, label: "Implementation", hasMark: false,
                                                reviewWords: "Claude Opus 5.6 Extended review", dynamicTypeSize: .large))

        let accessibilitySizes: [DynamicTypeSize] = [
            .accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5
        ]
        for size in accessibilitySizes {
            XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 600, label: "Brief", hasMark: false, dynamicTypeSize: size),
                           "Face must be hidden at \(size)")
        }
    }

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

    // MARK: Fixtures

    private func viewSnapshot(records: [[String: Any]]) throws -> ViewSnapshot {
        let authority: [String: Any] = [
            "delivery_session_id": "delivery",
            "availability": ["state": "current", "generation": "1", "reason": NSNull()],
            "permit": ["scope": "signal-workspace", "runtime_epoch": "producer", "installation_id": "installed", "generation": "1"]
        ]
        let payload: [String: Any] = [
            "event": "snapshot", "wire_version": 3, "projection_version": 8, "view_id": "view-0",
            "scope_generation": 0, "ordering_generation": "fixture", "authority": authority,
            "coverage": ["scope": "workspace", "schema_version": 11, "semantics": "attention-knowledge-v11-recap-freshness", "epoch": "e1", "revision": "0"],
            "content_version": "one", "mode": "current",
            "content": ["records": records, "windows": [], "counts": ["running_conversations": 0, "out_claims": 0, "review": 0, "unread": 0, "settled": 0]]
        ]
        let frame = try APIClient.decoder().decode(ViewFrame.self, from: JSONSerialization.data(withJSONObject: payload))
        guard case .snapshot(let snapshot) = frame else { throw URLError(.cannotDecodeContentData) }
        return snapshot
    }

    private func ticketRecord(id: String, holderKind: String, holderID: String, waitingSince: Int, proposalID: Int) -> [String: Any] {
        ["kind": "ticket", "id": id, "value": [
            "title": "Test", "recap": "", "recap_preview": "", "recap_updated_at": NSNull(), "recap_stage_changed": false,
            "machine_id": "ee17b608-a449-4966-a808-a791ba7df1c7", "worker_type": "coding",
            "stage_label": "Implementation", "workflow_label": "Coding", "stage": "needs_implementation",
            "ticket_status": "awaiting_approval", "blocked": false, "created_at": 1, "updated_at": 1,
            "worker_step_claim_out": false, "deadline": NSNull(), "project_id": "p",
            "manager_kind": "manager", "manager_id": "m_ios", "conversation_id": "c_1", "is_backlogged": false,
            "ceiling": "needs_implementation", "ceiling_holder": ["kind": holderKind, "id": holderID],
            "gating_field": "implementation", "proposal_field": "implementation",
            "proposal_id": proposalID, "proposal_created_at": waitingSince,
            "stage_ownership": "worker", "terminal": false, "locale": "macos", "recap_reference": NSNull()
        ]]
    }

    private func managerRecord(id: String, title: String) -> [String: Any] {
        ["kind": "manager", "id": id, "value": [
            "title": title, "recap": "", "recap_preview": "", "created_at": 1, "updated_at": 1,
            "project_id": "p", "settled": false, "conversation_id": NSNull(), "recap_reference": NSNull()
        ]]
    }

    private func chiefRecord(label: String) -> [String: Any] {
        ["kind": "chief", "id": "chief", "value": ["label": label, "conversation_id": NSNull()]]
    }
}
