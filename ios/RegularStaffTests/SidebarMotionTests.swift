import XCTest
import QuartzCore
@testable import RegularStaff

final class SidebarMotionTests: XCTestCase {
    private let width: CGFloat = 342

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

    func testTheSidebarThatStaysSnapsToItsFacesAndBack() {
        XCTAssertEqual(SidebarWidth.dragged(to: 157.9), SidebarWidth.faces)
        XCTAssertEqual(SidebarWidth.dragged(to: 158), 232, "Back from the faces, it is never narrower than its least width")
        XCTAssertEqual(SidebarWidth.dragged(to: 300.4), 300)
        XCTAssertEqual(SidebarWidth.dragged(to: 900), 396)
        XCTAssertEqual(SidebarWidth.next(after: 232, wider: false), SidebarWidth.faces)
        XCTAssertEqual(SidebarWidth.next(after: 270, wider: true), 300)
        XCTAssertEqual(SidebarWidth.next(after: 396, wider: true), 396)
        XCTAssertEqual(SidebarWidth.next(after: SidebarWidth.faces, wider: false), SidebarWidth.faces)
    }

    /// The path is the only record of the open chat, so a page change must not lose or invent one.
    func testAChatOnItsOwnersPageStaysInThePathAndOutOfTheStack() {
        let review = ChatInPage(root: .review, current: { _ in .some("now") })
        let chat = AppRoute.conversation(owner: .ticket("a"), id: "c", linked: false)
        let file = AppRoute.artifact(owner: ArtifactOwner(kind: .ticket, id: "a"), path: "p", title: "t", dock: .conversation(.ticket("a")))
        let boss = AppRoute.conversation(owner: .chief, id: "now")
        XCTAssertEqual(review.pages([.ticket("a"), chat]), [.ticket("a")])
        XCTAssertEqual(review.open([.ticket("a"), chat]), .ticket("a"))
        XCTAssertNil(review.open([.ticket("a"), chat, file]), "The file covers the chat")
        XCTAssertEqual(review.all([.ticket("a"), chat, file]), [1: .ticket("a")], "The chat stays under the file")
        XCTAssertEqual(ChatInPage(root: .chief, current: { _ in .some("now") }).pages([boss]), [], "The chat of the destination itself")
        XCTAssertEqual(ChatInPage(root: .chief, current: { _ in .some("new") }).pages([boss]), [boss], "An older conversation is a page")
        XCTAssertEqual(review.pages([boss]), [boss], "A chat away from its page is a page")
        XCTAssertEqual(review.path([.ticket("a"), chat], showing: [.ticket("a"), file]), [.ticket("a"), chat, file],
                       "A file from the chat goes over the chat")
        XCTAssertEqual(review.path([.ticket("a"), chat, file], showing: [.ticket("a")]), [.ticket("a"), chat],
                       "Back from the file returns to the chat")
        XCTAssertEqual(review.path([.ticket("a"), chat], showing: []), [], "Back from the page takes its chat with it")
    }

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
        let late = opened + 2
        sidebar.step(late, frame: frame)
        XCTAssertEqual(sidebar.offset, width * (1 - RegularStaffTiming.move.progress(at: frame)), accuracy: 0.01,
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

    @MainActor func testHeavyPartsFollowTheSwitchWhenTheSlideEndsFirst() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.slideEnded()
        XCTAssertEqual(log.events, ["switch"], "The page mounted in full on the switch")
        frames.draw()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived()
        XCTAssertEqual(log.events, ["switch", "end"], "The late frame switched again")
    }

    @MainActor func testBackgroundMidCloseSwitchesAndEndsAtOnce() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.cutShort()
        XCTAssertEqual(log.events, ["switch", "end"])
        close.frameArrived(); frames.draw(); close.slideEnded()
        XCTAssertEqual(log.events, ["switch", "end"])
        XCTAssertTrue(close.ended)
    }

    @MainActor func testALaterDestinationDropsTheSwitch() {
        let log = Recorder(), frames = Frames(), close = steps(log, frames)
        close.dropSwitch()
        close.frameArrived()
        XCTAssertEqual(log.events, [], "A dropped switch ran")
        close.slideEnded()
        XCTAssertEqual(log.events, ["end"])
    }
}
