import CoreGraphics
import XCTest
@testable import Panels

/// A bundled avatar file left out, cut short, or a pair the Swift painter cannot draw would show
/// a blank avatar.
final class AvatarArtworkTests: XCTestCase {
    func testEveryBundledFileInflatesAndEveryPairPaintsItsOwnEyes() throws {
        let painter = FeltPainter(bundle: .main)
        for name in AvatarCatalog.characters + ["moon"] {
            XCTAssertEqual(try painter.artwork(name).count, 4 * FeltPainter.edge * FeltPainter.edge, name)
        }
        for (character, _) in AvatarCatalog.characters.enumerated() {
            var seen = Set<Data>()
            for eyes in AvatarCatalog.eyes.indices {
                let look = FeltPainter.Look(character: character, eyes: eyes, colour: (character * 12 + eyes) % AvatarCatalog.colours.count,
                                            markStep: eyes % 2 == 0 ? .rest : .lit)
                let image = try painter.image(FeltPainter.Look(character: character, eyes: eyes, colour: 2), points: 40, scale: 3, role: .mini)
                XCTAssertEqual(image.width, 120)
                XCTAssertNotNil(try? painter.image(look, points: 20, scale: 3, role: .still))
                let pixels = try XCTUnwrap(image.dataProvider?.data as Data?)
                XCTAssertTrue(pixels.contains { $0 != 0 }, "\(look) painted nothing")
                XCTAssertTrue(seen.insert(pixels).inserted, "\(AvatarCatalog.characters[character]) draws \(AvatarCatalog.eyes[eyes]) like other eyes")
            }
        }
    }
}
