import XCTest
import QuartzCore
@testable import Panels

/// The Sidebar's release rule and its travel limits. These numbers decide where
/// every drag lands, and a small edit to them changes the feel without breaking a screen walk.
final class SidebarMotionTests: XCTestCase {
    private let width: CGFloat = 342

    // A one-line name needs the fade only when it reaches the illustration. A taller name
    // needs it even when narrow. A stacked name sits below the illustration.
    func testSidebarFadeFollowsTheLocalLabelAtBothThresholds() {
        func fade(width: CGFloat, height: CGFloat, stacked: Bool = false) -> CGRect? {
            StoryPrint(character: "wizard", colours: [], day: nil, scale: 3,
                       card: CGSize(width: 320, height: 96), stacked: stacked,
                       label: CGSize(width: width, height: height), leading: 116,
                       lineHeight: 24, direction: .leftToRight)?.title
        }
        XCTAssertNil(fade(width: 123.75, height: 24))
        XCTAssertEqual(fade(width: 124, height: 24), CGRect(x: 116, y: 36, width: 124, height: 24))
        XCTAssertEqual(fade(width: 90, height: 24.5), CGRect(x: 116, y: 35.75, width: 90, height: 24.5))
        XCTAssertNil(fade(width: 200, height: 48, stacked: true))
    }

    // After a new start, a card reads its stored picture without a drawing step. A picture from
    // older drawing code is not shown, and its file goes.
    @MainActor func testAStoredPictureIsReadyAfterANewStartUntilTheDrawingCodeChanges() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let context = try XCTUnwrap(CGContext(data: nil, width: 2, height: 1, bitsPerComponent: 8, bytesPerRow: 0,
                                              space: CGColorSpace(name: CGColorSpace.sRGB)!,
                                              bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
        context.setFillColor(CGColor(srgbRed: 1, green: 0, blue: 0, alpha: 1))
        context.fill(CGRect(x: 0, y: 0, width: 1, height: 1))
        let image = try XCTUnwrap(context.makeImage())
        let place = ScenePlace(card: "m_one/two", light: false)
        await SceneFiles(folder: folder, stamp: "1").write(ScenePicture(print: "wizard", image: image), for: place)

        let started = ScenePictures(files: SceneFiles(folder: folder, stamp: "1"))
        await started.load()
        let stored = try XCTUnwrap(started.picture(place))
        XCTAssertEqual(stored.print, "wizard")
        XCTAssertEqual(stored.image?.dataProvider?.data as Data?, image.dataProvider?.data as Data?)

        let updated = ScenePictures(files: SceneFiles(folder: folder, stamp: "2"))
        await updated.load()
        XCTAssertNil(updated.picture(place))
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: folder.path), [])
    }

    func testFlickGoesTheWayTheFingerMovedAndASlowReleaseGoesToTheNearerSide() {
        XCTAssertFalse(SidebarMotion.opens(offset: width * 0.9, velocity: -301, width: width), "A leftward flick closes from nearly open")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.1, velocity: 301, width: width), "A rightward flick opens from nearly hidden")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.6, velocity: -300, width: width), "300 pt/s is not a flick")
        XCTAssertFalse(SidebarMotion.opens(offset: width * 0.4, velocity: 0, width: width))
        XCTAssertFalse(SidebarMotion.opens(offset: width / 2, velocity: 0, width: width), "Exactly half closes")
        XCTAssertTrue(SidebarMotion.opens(offset: width * 0.67, velocity: -200, width: width),
                      "A slow drag back of a third stays open; the old rule closed it")
    }

    func testPositionTracksOneToOneAndStopsAtBothEdges() {
        XCTAssertEqual(SidebarMotion.position(-40, width: width), 0, "The panel never passes hidden")
        XCTAssertEqual(SidebarMotion.position(120, width: width), 120)
        XCTAssertEqual(SidebarMotion.position(width, width: width), width)
        XCTAssertEqual(SidebarMotion.position(width + 400, width: width), width)
    }

    /// A second finger's tap on a card (a choice) or the button ends the first finger's drag:
    /// its later moves and release do nothing, and a rotation still fits an open Sidebar.
    @MainActor func testButtonAndChoiceEndADragUnderWay() {
        let sidebar = SidebarPresentation()
        sidebar.beginDrag()
        sidebar.drag(100, width: width)
        sidebar.hide(reduceMotion: false)
        sidebar.drag(250, width: width)
        XCTAssertEqual(sidebar.offset, 100, "The first finger moved the panel after a choice")
        XCTAssertFalse(sidebar.endDrag(velocity: 1000, width: width, reduceMotion: false), "The first finger's release reopened the Sidebar")
        XCTAssertFalse(sidebar.open)

        sidebar.beginDrag()
        sidebar.drag(50, width: width)
        sidebar.show(width: width, reduceMotion: false)
        sidebar.fit(width: 400)
        XCTAssertEqual(sidebar.offset, 400, "A rotation after the button skipped the fit")
    }

    /// Work on the main thread can delay a motion's first frame. The motion then plays from
    /// its start, and does not skip to where the clock says it should be.
    @MainActor func testAMotionStartsItsClockOnItsFirstDrawnFrame() {
        let sidebar = SidebarPresentation()
        defer { sidebar.reset() }
        let frame = 1.0 / 60
        sidebar.show(width: width, reduceMotion: false)
        let opened = CACurrentMediaTime() + 0.5
        sidebar.step(opened, frame: frame)
        sidebar.step(opened + 1, frame: frame)
        XCTAssertEqual(sidebar.offset, width)

        sidebar.hide(reduceMotion: false)
        // The first frame arrives after an entire slide could have played.
        let late = opened + 2
        sidebar.step(late, frame: frame)
        XCTAssertEqual(sidebar.offset, width * (1 - PanelsTiming.move.progress(at: frame)), accuracy: 0.01,
                       "A late first frame must show exactly one frame of travel")
        sidebar.step(late + 0.075, frame: frame)
        XCTAssertGreaterThan(sidebar.offset, 0, "The close ended before its duration")
        XCTAssertLessThan(sidebar.offset, width, "The close did not move")
        sidebar.step(late + 1, frame: frame)
        XCTAssertEqual(sidebar.offset, 0)
        XCTAssertFalse(sidebar.shown, "The Sidebar stayed on screen after its close")
    }

    @MainActor func testReversalChangesDirectionAtOnceAndRepeatedCloseKeepsItsDeadline() {
        let sidebar = SidebarPresentation()
        defer { sidebar.reset() }
        let frame = 1.0 / 60
        sidebar.show(width: width, reduceMotion: false)
        sidebar.step(0, frame: frame)
        sidebar.step(0.05, frame: frame)
        let position = sidebar.offset
        sidebar.hide(reduceMotion: false)
        XCTAssertEqual(sidebar.offset, position)
        sidebar.step(0.05 + frame, frame: frame)
        XCTAssertLessThan(sidebar.offset, position)
        sidebar.step(0.20, frame: frame)
        sidebar.hide(reduceMotion: false)
        sidebar.step(0.301, frame: frame)
        XCTAssertEqual(sidebar.offset, 0)
        XCTAssertFalse(sidebar.shown)
    }

    // MARK: Card close

    /// Frames the test draws by hand, in order.
    @MainActor private final class Frames {
        var waiting: [() -> Void] = []
        func schedule(_ action: @escaping () -> Void) { waiting.append(action) }
        func draw() { let now = waiting; waiting = []; now.forEach { $0() } }
    }

    @MainActor private func steps(_ log: Recorder, _ frames: Frames) -> SidebarCardCloseSteps {
        SidebarCardCloseSteps(switchPage: { log.events.append("switch") }, end: { log.events.append("end") },
                              nextFrame: frames.schedule)
    }

    @MainActor private final class Recorder { var events: [String] = [] }

    /// The usual order: the switch on the next frame, a frame drawn with the new page, then
    /// the slide's end releases the page's heavy parts.
    @MainActor func testCardCloseSwitchesOnItsFrameAndEndsAfterTheSlide() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.frameArrived()
        XCTAssertEqual(log.events, ["switch"])
        frames.draw()
        XCTAssertEqual(log.events, ["switch"], "The close ended before its slide")
        close.slideEnded()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.slideEnded(); close.cutShort(); close.frameArrived()
        XCTAssertEqual(log.events, ["switch", "end"], "A step ran twice")
    }

    /// A busy main thread can hold the switch's frame past the slide's end. The switch then
    /// runs at the slide's end, and the heavy parts wait for a frame drawn with the new page.
    @MainActor func testHeavyPartsFollowTheSwitchWhenTheSlideEndsFirst() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.slideEnded()
        XCTAssertEqual(log.events, ["switch"], "The page mounted in full on the switch")
        frames.draw()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived()
        XCTAssertEqual(log.events, ["switch", "end"], "The late frame switched again")
    }

    /// The app leaves the foreground mid-close: the waiting switch runs at once, the close
    /// ends at once, and frames that come on return change nothing.
    @MainActor func testBackgroundMidCloseSwitchesAndEndsAtOnce() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.cutShort()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived(); frames.draw(); close.slideEnded()
        XCTAssertEqual(log.events, ["switch", "end"])
        XCTAssertTrue(close.ended)
    }

    /// A server change or a notification's page in the frame before the switch: the switch
    /// does not run, and the close still ends with its slide.
    @MainActor func testALaterDestinationDropsTheSwitch() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.dropSwitch()
        close.frameArrived()
        XCTAssertEqual(log.events, [], "A dropped switch ran")
        close.slideEnded()
        XCTAssertEqual(log.events, ["end"])
    }
}
