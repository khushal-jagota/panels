import CoreGraphics
import SwiftUI
import XCTest
@testable import Panels

/// Plain checks for the User character, Reviewer face mapping, single-line header fit,
/// and Reviewer control spoken names.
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

        // The User stays out of the staff avatar editor.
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
    }

    /// Risk: a moved proposal shows the User's face beside the new Manager's name.
    func testMovedReviewNoticeCarriesTheNewReviewerFace() {
        let item = ReviewItem(reviewItemType: "proposal", ticketId: "t_1", field: "implementation",
                              title: "Test", waitingSince: 100, proposalID: 1)
        let manager = Principal(kind: "manager", id: "m_1")
        let notice = ReviewNotice(item: item, reviewer: "Panels iPhone app", principal: manager)
        XCTAssertEqual(ReviewerAvatar.forReviewer(notice.principal), .staff(.manager("m_1")))
        XCTAssertNotEqual(ReviewerAvatar.forReviewer(notice.principal), .user)
    }

    /// Risk: a Reviewer face wraps a stage row, or appears at accessibility text sizes.
    func testStageHeaderFitUsesWidthLabelAndTextSize() {
        XCTAssertTrue(StageHeaderFit.showsFace(availableWidth: 361, label: "What Changes", hasMark: true, dynamicTypeSize: .large))
        XCTAssertTrue(StageHeaderFit.showsFace(availableWidth: 361, label: "Implementation", hasMark: false, dynamicTypeSize: .large))
        XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 220, label: "What Changes", hasMark: true, dynamicTypeSize: .large))
        XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 343, label: "Proposed Follow-up and Verification", hasMark: true, dynamicTypeSize: .large))

        let accessibilitySizes: [DynamicTypeSize] = [
            .accessibility1, .accessibility2, .accessibility3, .accessibility4, .accessibility5
        ]
        for size in accessibilitySizes {
            XCTAssertFalse(StageHeaderFit.showsFace(availableWidth: 600, label: "Brief", hasMark: false, dynamicTypeSize: size),
                           "Face must be hidden at \(size)")
        }
    }

    /// Risk: VoiceOver reads a Reviewer role twice or speaks a decorative face.
    func testReviewerKeySpeaksRoleOnce() {
        XCTAssertEqual(ReviewerKey.spokenLabel(for: "User"), "Reviewer User")
        XCTAssertEqual(ReviewerKey.spokenLabel(for: "Manager"), "Reviewer Manager")
        XCTAssertEqual(ReviewerKey.spokenLabel(for: "The Boss"), "Reviewer The Boss")
        XCTAssertEqual(ReviewerKey.spokenLabel(for: "None"), "Reviewer None")
    }
}
