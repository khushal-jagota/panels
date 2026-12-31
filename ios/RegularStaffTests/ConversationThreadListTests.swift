#if canImport(UIKit)
import SwiftUI
import UIKit
import WebKit
import XCTest
@testable import RegularStaff

@MainActor final class ConversationThreadListTests: XCTestCase {
    fileprivate struct Row: Identifiable, Equatable {
        let id: String
        var height: CGFloat = 80
        var gap: CGFloat = 0
        var own = false
        var control = false
        var field = false
        var pictures = false
        var page = false
    }

    @MainActor @Observable fileprivate final class Rows {
        var rows: [Row] = []
        var animates = false
        var sends = 0
        var composer: CGFloat = 0
        var opened: Set<String> = []
        var scale: CGFloat = 1
        var wraps = false
        var covered: [Int] = []
        var reported: Set<String> = []
        let set = PictureSet()
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let strip = [1, 2].map { StripPicture(source: .card("/files/growing-\($0).png"), name: "Page \($0)") }
    }

    private struct Cell: View {
        let row: Row
        let rows: Rows
        var body: some View {
            if row.field { return AnyView(card) }
            if row.page { return AnyView(Page().frame(height: row.height)) }
            if row.pictures {
                return AnyView(VStack(spacing: 0) {
                    Color.gray.frame(height: 100)
                    PictureStrip(rows.strip, in: rows.set).environment(rows.store)
                    Color.gray.frame(height: 300)
                })
            }
            let height = (row.height + (rows.opened.contains(row.id) ? 100 : 0)) * rows.scale
            return AnyView(Group {
                if rows.wraps { Color.gray.aspectRatio(height / 393, contentMode: .fit) }
                else { Color.gray.frame(height: height) }
            })
        }
        private var card: some View {
            VStack(spacing: 0) {
                Color.gray.frame(height: 40)
                TextField("Key", text: .constant("")).frame(height: 40)
                Color.gray.frame(height: rows.opened.contains(row.id) ? 100 : 80)
            }
        }
    }

    private struct Page: UIViewRepresentable {
        func makeUIView(context: Context) -> WKWebView { WKWebView() }
        func updateUIView(_ view: WKWebView, context: Context) {}
    }

    private final class Tap: UITapGestureRecognizer {
        var place = CGPoint.zero
        override func location(in view: UIView?) -> CGPoint { place }
    }

    private struct Harness: View {
        let rows: Rows
        let scroll: ConversationThreadScroll
        let bottomAligned: Bool
        var body: some View {
            VStack(spacing: 0) {
                ConversationThreadList(entries: rows.rows, scroll: scroll, bottomAligned: bottomAligned,
                                       animatesInserts: rows.animates, topInset: 0, bottomInset: 0,
                                       rises: { $0.own }, gap: { $0.gap }, holdsPlace: { !$0.control },
                                       moving: { _ in }, dragStarted: {}, scrolledFromTop: { _ in }, endEditing: {}, drawing: rows.scale) { row in
                    Cell(row: row, rows: rows)
                }
                .onChange(of: rows.sends) { scroll.returnToLatest(animated: true) }
                Color.clear.frame(height: rows.composer)
            }
        }
    }

    private struct Thread {
        let window: UIWindow
        let rows: Rows
        let scroll: ConversationThreadScroll
        let view: UICollectionView
        var layout: ConversationThreadListLayout { view.collectionViewLayout as! ConversationThreadListLayout }

        func top(_ id: String, presented: Bool = false) -> CGFloat {
            let offset = presented ? (view.layer.presentation()?.bounds.origin.y ?? view.contentOffset.y) : view.contentOffset.y
            return layout.frame(of: id)!.minY - offset - view.adjustedContentInset.top
        }
        @MainActor func drawnTop(_ id: String) -> CGFloat? {
            guard let item = rows.rows.firstIndex(where: { $0.id == id }),
                  let cell = view.cellForItem(at: IndexPath(item: item, section: 0)) else { return nil }
            return cell.frame.minY - view.contentOffset.y - view.adjustedContentInset.top
        }
        var visibleBottom: CGFloat { view.bounds.height - view.adjustedContentInset.top - view.adjustedContentInset.bottom }
    }

    private func thread(_ rows: [Row], bottomAligned: Bool = false) async throws -> Thread {
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene)
        let window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 700)
        let model = Rows()
        model.rows = rows
        let scroll = ConversationThreadScroll()
        let host = UIHostingController(rootView: Harness(rows: model, scroll: scroll, bottomAligned: bottomAligned))
        host.safeAreaRegions = []
        window.rootViewController = host
        window.makeKeyAndVisible()
        addTeardownBlock { window.isHidden = true }
        var found: UICollectionView?
        for _ in 0..<60 where found == nil {
            host.view.layoutIfNeeded()
            found = Self.find(host.view)
            if found == nil { try await Task.sleep(for: .milliseconds(16)) }
        }
        let view = try XCTUnwrap(found)
        try await settle(view)
        return Thread(window: window, rows: model, scroll: scroll, view: view)
    }

    private static func fields(_ view: UIView) -> [UITextField] {
        (view as? UITextField).map { [$0] } ?? view.subviews.flatMap(fields)
    }

    private static func texts(_ view: UIView) -> [UITextView] {
        (view as? UITextView).map { [$0] } ?? view.subviews.flatMap(texts)
    }

    private static func find(_ view: UIView) -> UICollectionView? {
        if let view = view as? UICollectionView { return view }
        return view.subviews.lazy.compactMap(find).first
    }

    private func settle(_ view: UIView, frames: Int = 6) async throws {
        for _ in 0..<frames {
            try await Task.sleep(for: .milliseconds(16))
            view.layoutIfNeeded()
        }
    }

    private func rows(_ prefix: String, _ count: Int, height: CGFloat = 80) -> [Row] {
        (0..<count).map { Row(id: "\(prefix)\($0)", height: height) }
    }

    private func read(_ thread: Thread, at id: String, top: CGFloat) async throws {
        thread.scroll.update { $0.beginGesture() }
        thread.view.contentOffset.y = thread.layout.frame(of: id)!.minY - top - thread.view.adjustedContentInset.top
        try await settle(thread.view)
        XCTAssertEqual(thread.top(id), top, accuracy: 0.5)
    }

    // Risk: a layout pass that waits when rows arrive or leave runs before the list has the new
    // rows. UIKit can then ask for a row that does not exist, and the app stops.
    func testALayoutThatWaitsPlacesOnlyTheRowsOfTheList() async throws {
        let changes: [(String, (inout [Row]) -> Void)] = [
            ("arrive below", { $0 += self.rows("b", 3) }),
            ("arrive above", { $0.insert(contentsOf: self.rows("c", 20), at: 0) }),
            ("leave", { $0.removeLast(4) }),
        ]
        for animates in [false, true] {
            for (name, change) in changes {
                let thread = try await thread(rows("a", 8)), view = thread.view, placed = thread.layout.ids
                thread.rows.animates = animates
                try await settle(view)
                var wrong: [String] = []
                thread.layout.ids = {
                    let ids = placed(), has = view.dataSource!.collectionView(view, numberOfItemsInSection: 0)
                    if ids.count != has { wrong.append("places \(ids.count) rows of \(has)") }
                    return ids
                }
                change(&thread.rows.rows)
                thread.layout.invalidateLayout()
                try await settle(view)
                XCTAssertEqual(wrong, [], "\(name), animated: \(animates)")
                XCTAssertEqual(placed(), thread.rows.rows.map(\.id), "\(name), animated: \(animates)")
            }
        }
    }

    // Risk: rows that change above the reader while a finger holds the thread move the row under
    // the finger, or the correction waits until the finger lifts.
    func testRowsChangingAboveAHeldRowKeepItUnderTheFinger() async throws {
        let thread = try await thread(rows("r", 40))
        try await read(thread, at: "r20", top: 100)
        thread.layout.held = { true }
        var next = thread.rows.rows
        next.removeFirst(6)
        next[4].height = 200
        next.insert(Row(id: "late", height: 64), at: 8)
        thread.rows.rows = next
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r20"), 100, accuracy: 0.5, "The held row stays under the finger")

        thread.view.contentOffset.y = thread.layout.frame(of: "r6")!.minY - 300 - thread.view.adjustedContentInset.top
        let held = thread.top("r7")
        XCTAssertGreaterThan(thread.top("r6"), 0, "Past the top edge")
        thread.rows.rows.removeFirst()
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r7"), held, accuracy: 0.5)
    }

    // Risk: an Earlier page arrives above the reader and moves the message the reader was on,
    // including when the first message gains the gap it lacked as the top row.
    func testEarlierPageKeepsTheReadersMessageInPlace() async throws {
        var start = [Row(id: "~earlier", height: 44, control: true)]
        start += rows("r", 20).enumerated().map { var row = $1; row.gap = $0 == 0 ? 0 : 12; return row }
        let thread = try await thread(start)
        try await read(thread, at: "r0", top: 44)
        var next = thread.rows.rows
        next[1].gap = 12
        next.insert(contentsOf: rows("p", 15, height: 96).map { var row = $0; row.gap = 12; return row }, at: 1)
        thread.rows.rows = next
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r0"), 44, accuracy: 0.5, "The page grows upward, off screen")
        XCTAssertGreaterThan(thread.top("p14"), -200)
    }

    // Risk: after a long jump to Latest, the rows reported on screen are the ones the jump left,
    // or rows passed during the motion. The read marks and trims use this set.
    func testRowsOnScreenAfterAJumpToLatestAreTheNewestRows() async throws {
        let thread = try await thread(rows("r", 60))
        try await read(thread, at: "r5", top: 0)
        XCTAssertTrue(thread.scroll.visibleRowIDs.contains("r5"))
        let before = thread.scroll.visibleRowIDs
        thread.scroll.returnToLatest(animated: true)
        try await Task.sleep(for: .milliseconds(60))
        XCTAssertEqual(thread.scroll.visibleRowIDs, before, "Rows passed during the motion are not reported")
        try await settle(thread.view, frames: 40)
        let bottom = thread.visibleBottom
        let expected = Set(thread.rows.rows.map(\.id).filter { thread.top($0) < bottom && thread.top($0) + 80 > 0 })
        XCTAssertTrue(expected.contains("r59"))
        XCTAssertEqual(thread.scroll.visibleRowIDs, expected)
    }

    // Risk: rows measured after they were placed at an estimate move the thread: the newest line
    // while the reader follows, or the reader's row while they read.
    func testRowsMeasuredLateMoveNeitherTheNewestLineNorTheReader() async throws {
        let heights: [CGFloat] = [40, 260, 56, 180, 30, 410]
        let history = (0..<60).map { Row(id: "r\($0)", height: heights[$0 % heights.count], gap: 12) }
        let thread = try await thread(history, bottomAligned: true)
        XCTAssertEqual(thread.top("r59") + 410, thread.visibleBottom, accuracy: 0.5)
        thread.rows.rows.append(Row(id: "reply", height: 140, gap: 12))
        try await settle(thread.view)
        XCTAssertEqual(thread.top("reply") + 140, thread.visibleBottom, accuracy: 0.5, "The newest line stays at the bottom")

        try await read(thread, at: "r50", top: 120)
        for _ in 0..<8 {
            thread.view.contentOffset.y -= 300
            let ids = thread.rows.rows.map(\.id)
            let reader = try XCTUnwrap(ids.first { thread.top($0) >= 0 })
            let top = thread.top(reader)
            try await settle(thread.view, frames: 3)
            XCTAssertEqual(thread.top(reader), top, accuracy: 0.5, "Rows measured above did not move \(reader)")
        }

        try await read(thread, at: "r35", top: -200)
        thread.rows.opened.insert("r35")
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r35"), -200, accuracy: 0.5, "The tapped row grows below its top")
        thread.rows.rows[35].height += 100
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r35"), -200, accuracy: 0.5, "New content in the row grows below its top")

        try await read(thread, at: "r40", top: 0)
        thread.rows.rows[40].pictures = true
        try await settle(thread.view)
        try await read(thread, at: "r40", top: -150)
        let words = thread.top("r41")
        func learn(_ size: CGSize) async throws {
            let before = thread.layout.frame(of: "r40")!.height
            thread.rows.set.learn(thread.rows.strip[0], .init(size: size, isFilm: false))
            try await settle(thread.view)
            XCTAssertGreaterThan(abs(thread.layout.frame(of: "r40")!.height - before), 40, "The picture changes the height of the row")
        }
        try await learn(CGSize(width: 600, height: 1300))
        XCTAssertEqual(thread.top("r41"), words, accuracy: 0.5, "A picture above the visible top grows upward")
        try await read(thread, at: "r40", top: -50)
        try await learn(CGSize(width: 1300, height: 600))
        XCTAssertEqual(thread.top("r40"), -50, accuracy: 0.5, "The words above a picture stay")
    }

    // Risk: the thread works out its distance from the newest line only when it scrolls, so a
    // still reader whom output pushes far from it never sees Latest.
    func testLatestAppearsWhenRowsGrowBelowAStillReader() async throws {
        let thread = try await thread(rows("r", 40))
        let bottom = thread.view.contentOffset.y
        thread.scroll.update { $0.beginGesture() }
        thread.view.contentOffset.y = bottom - 80
        try await settle(thread.view)
        thread.scroll.update { $0.endGesture(distance: 80) }
        XCTAssertFalse(thread.scroll.showLatest)
        thread.rows.rows.append(Row(id: "grown", height: 200))
        try await settle(thread.view)
        XCTAssertTrue(thread.scroll.showLatest, "Latest appears once the newest line is far below")
    }

    // Risk: content shorter than the screen rests on the composer through space the layout adds,
    // so a keyboard or composer change leaves it under the composer.
    func testShortContentRestsOnTheComposerWhenItsHeightChanges() async throws {
        let thread = try await thread(rows("r", 3), bottomAligned: true)
        XCTAssertEqual(try XCTUnwrap(thread.drawnTop("r2")) + 80, thread.visibleBottom, accuracy: 0.5)
        thread.rows.composer = 300
        try await settle(thread.view)
        XCTAssertEqual(try XCTUnwrap(thread.drawnTop("r2")) + 80, thread.visibleBottom, accuracy: 0.5, "Short content rests on the taller composer")
        thread.rows.composer = 0
        try await settle(thread.view)
        XCTAssertEqual(try XCTUnwrap(thread.drawnTop("r2")) + 80, thread.visibleBottom, accuracy: 0.5, "and on the shorter one")
    }

    // Risk: the User's own send while reading history leaves the sent row out of sight.
    func testOwnSendWhileReadingHistoryReachesTheEnd() async throws {
        let thread = try await thread(rows("r", 60))
        try await read(thread, at: "r20", top: 100)
        thread.scroll.update { $0.endGesture(distance: 2000) }
        try await settle(thread.view)
        thread.rows.rows.append(Row(id: "sent", height: 60, own: true))
        thread.scroll.returnToLatest(animated: true)
        try await settle(thread.view, frames: 45)
        XCTAssertEqual(thread.top("sent") + 60, thread.visibleBottom, accuracy: 0.5, "The sent row ends at the bottom")
        XCTAssertTrue(thread.scroll.policy.shouldFollowContent, "and the thread follows again")
    }

    // Risk: a tap on a step stops following, so the keyboard opening covers the newest line, or
    // the end of the step the tap opened.
    func testKeyboardAfterATapCoversNothingAtTheBottom() async throws {
        let thread = try await thread(rows("r", 60))
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5)
        thread.scroll.tap()
        try await settle(thread.view)
        thread.rows.composer = 300
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5, "The keyboard keeps the newest line in sight")
        thread.rows.composer = 0
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5, "and so does closing it")

        thread.scroll.tap()
        thread.rows.opened.insert("r58")
        try await settle(thread.view)
        let opened = thread.top("r58")
        XCTAssertEqual(opened, thread.visibleBottom - 160, accuracy: 0.5, "The tapped step keeps its top and opens below")
        let below = opened + 180 - thread.visibleBottom
        thread.rows.composer = 300
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r58") + 180 - thread.visibleBottom, below, accuracy: 0.5,
                       "The keyboard covers none of what was at the bottom")
        thread.rows.composer = 0
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r58"), opened, accuracy: 0.5, "Closing the keyboard puts it back")

        try await read(thread, at: "r20", top: 100)
        thread.scroll.update { $0.endGesture(distance: 2000) }
        thread.rows.composer = 300
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r20"), 100, accuracy: 0.5, "A reader in history stays on their row")
    }

    // Risk: the rows at the top disappear when the keyboard starts to open, and leave an empty space
    // over the thread while it moves up.
    func testRowsAboveStayOnScreenWhileTheKeyboardOpens() async throws {
        let thread = try await thread(rows("r", 20), bottomAligned: true)
        // Compare the same bounds before and after the resize, including rows under the safe area.
        let top = thread.view.contentOffset.y
        // The rows that leave are pictures. Nothing else in the list has the size of a row.
        func pictures() -> [UIView] { thread.view.subviews.filter { !($0 is UICollectionViewCell) && $0.frame.height == 80 } }
        XCTAssertEqual(pictures().count, 0)
        UIView.animate(withDuration: 0.3) {
            thread.view.frame.size.height -= 260
            thread.view.layoutIfNeeded()
        }
        XCTAssertEqual(thread.view.contentOffset.y - top, 260, accuracy: 0.5, "The thread moves up with the keyboard")
        let left = thread.rows.rows.compactMap { thread.layout.frame(of: $0.id) }.filter { $0.maxY > top && $0.maxY <= thread.view.contentOffset.y }
        XCTAssertGreaterThan(left.count, 1)
        XCTAssertEqual(pictures().map(\.frame.minY).sorted(), left.map(\.minY), "Each row that leaves moves out with the motion")
        for _ in 0..<60 where !pictures().isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(pictures().count, 0, "No picture of a row stays behind")
    }

    // Risk: the keyboard of a key card's field covers the card's buttons, because the thread keeps the
    // reader's place for the message box, or the thread stays moved after the keyboard closes.
    func testKeyboardOfAFieldInTheThreadCoversNoneOfItsCard() async throws {
        for follows in [true, false] {
            // At the estimated height, so no row above the card moves it when it is measured.
            var given = rows("r", 60, height: ConversationThreadListLayout.estimate)
            let card = follows ? 58 : 30
            given[card] = Row(id: "card", height: 160, field: true)
            let thread = try await thread(given)
            if !follows {
                try await read(thread, at: "card", top: 500)
                thread.scroll.update { $0.endGesture(distance: 2000) }
            }
            let before = thread.top("card")
            let cell = try XCTUnwrap(thread.view.cellForItem(at: IndexPath(item: card, section: 0)))
            let field = try XCTUnwrap(Self.fields(cell).first)
            XCTAssertTrue(field.becomeFirstResponder())
            try await settle(thread.view)
            thread.rows.composer = 300
            try await settle(thread.view)
            XCTAssertEqual(thread.top("card") + 160, thread.visibleBottom, accuracy: 0.5, "The card's end stands on the keyboard")
            XCTAssertTrue(thread.scroll.editsField, "and Latest does not lie over the card's buttons")
            thread.rows.opened.insert("card")
            try await settle(thread.view)
            XCTAssertEqual(thread.top("card") + 180, thread.visibleBottom, accuracy: 0.5, "and stays there when the card grows")
            thread.rows.opened.remove("card")
            field.resignFirstResponder()
            thread.rows.composer = 0
            try await settle(thread.view)
            XCTAssertEqual(thread.top("card"), before, accuracy: 0.5, "The place comes back")
            XCTAssertFalse(thread.scroll.editsField, "and Latest can show again")
            XCTAssertEqual(thread.scroll.policy.shouldFollowContent, follows)

            let again = try XCTUnwrap(thread.view.cellForItem(at: IndexPath(item: card, section: 0)))
            XCTAssertTrue(try XCTUnwrap(Self.fields(again).first).becomeFirstResponder())
            thread.rows.composer = 300
            try await settle(thread.view)
            for (distance, edits) in [(CGFloat(20), true), (2000, false)] {
                thread.view.delegate?.scrollViewWillBeginDragging?(thread.view)
                thread.view.contentOffset.y -= distance
                thread.view.delegate?.scrollViewDidEndDragging?(thread.view, willDecelerate: false)
                try await settle(thread.view)
                XCTAssertEqual(thread.scroll.editsField, edits, "\(distance) points: Latest shows only with the field off screen")
            }
        }
    }

    // Risk: a status bar tap moves the thread without a drag, so the policy still follows. Rows
    // measured on the way, or a new row, pull the reader back down, and Latest never shows.
    func testStatusBarTapLeavesLatestLikeADrag() async throws {
        let thread = try await thread(rows("r", 60))
        let view = thread.view
        XCTAssertTrue(view.delegate?.scrollViewShouldScrollToTop?(view) ?? true)
        view.setContentOffset(CGPoint(x: 0, y: -view.adjustedContentInset.top), animated: false)
        view.delegate?.scrollViewDidScrollToTop?(view)
        try await settle(view)
        XCTAssertEqual(thread.top("r0"), 0, accuracy: 0.5, "The tap reached the top")
        thread.rows.rows.append(Row(id: "new", height: 80))
        try await settle(view)
        XCTAssertEqual(thread.top("r0"), 0, accuracy: 0.5, "A new row does not pull the reader back down")
        XCTAssertTrue(thread.scroll.policy.showLatest, "and Latest shows")

        let short = try await self.thread(rows("s", 2))
        _ = short.view.delegate?.scrollViewShouldScrollToTop?(short.view)
        XCTAssertTrue(short.scroll.policy.shouldFollowContent)
    }

    // Risk: after Send, the thread passes its new place and comes back, or drops before it rises,
    // when the composer empties with the sent row or a moment after it.
    func testSendMovesTheThreadUpOnceAndStopsAtItsPlace() async throws {
        for empties in 0...2 { try await sendMovesTheThreadUpOnce(composerEmptiesAt: empties) }
    }

    private func sendMovesTheThreadUpOnce(composerEmptiesAt empties: Int) async throws {
        let thread = try await thread(rows("r", 20, height: 70).map { var row = $0; row.gap = 12; return row }, bottomAligned: true)
        thread.rows.composer = 66
        try await settle(thread.view)
        thread.rows.animates = true
        try await settle(thread.view)
        var tops: [CGFloat] = [thread.top("r19", presented: true)]
        thread.rows.rows.append(Row(id: "sent", height: 64, gap: 12, own: true))
        thread.rows.sends += 1
        if empties == 0 { thread.rows.composer = 44 }
        for frame in 0..<45 {
            try await Task.sleep(for: .milliseconds(16))
            if frame == empties { thread.rows.composer = 44 }
            if frame == 12 { thread.rows.rows.append(Row(id: "clock", height: 48, gap: 12)) }
            tops.append(thread.top("r19", presented: true))
        }
        let steps = zip(tops, tops.dropFirst()).map { $1 - $0 }
        let shown = steps.map { Int($0.rounded()) }
        XCTAssertGreaterThanOrEqual(tops.min()!, tops.last! - 0.5, "Emptied at frame \(empties), the thread does not rise past its place: \(shown)")
        XCTAssertTrue(steps.allSatisfy { $0 <= 1.5 }, "Emptied at frame \(empties), the thread does not drop before it rises: \(shown)")
        XCTAssertEqual(thread.top("clock") + 48, thread.visibleBottom, accuracy: 0.5)
    }

    // Risk: the message box closes frame by frame after Send, and each frame starts the row's motion
    // again, so the thread stutters or stops away from its place.
    func testTheThreadMovesWithABoxThatClosesFrameByFrame() async throws {
        let thread = try await thread(rows("r", 20, height: 70).map { var row = $0; row.gap = 12; return row }, bottomAligned: true)
        thread.rows.composer = 110
        try await settle(thread.view)
        thread.rows.animates = true
        try await settle(thread.view)
        let start = CACurrentMediaTime()
        thread.rows.rows.append(Row(id: "sent", height: 64, gap: 12, own: true))
        thread.rows.sends += 1
        var ends: [CGFloat] = []
        for _ in 0..<45 {
            thread.rows.composer = 110 - 47 * RegularStaffTiming.move.progress(at: CACurrentMediaTime() - start)
            try await Task.sleep(for: .milliseconds(16))
            ends.append(thread.top("sent", presented: true) + 64 - thread.visibleBottom)
        }
        let steps = zip(ends, ends.dropFirst()).map { $1 - $0 }
        XCTAssertTrue(steps.allSatisfy { $0 <= 1.5 }, "The new row only comes nearer to the box: \(ends.map { Int($0.rounded()) })")
        XCTAssertGreaterThanOrEqual(ends.min()!, -1.5, "It does not pass its place: \(ends.map { Int($0.rounded()) })")
        XCTAssertEqual(ends.last!, 0, accuracy: 0.5)
    }

    // Risk: an answer that arrives above the Working line slides over its words.
    func testAnAnswerComesFromBehindTheRowBelowIt() async throws {
        let thread = try await thread(rows("r", 20), bottomAligned: true)
        thread.rows.animates = true
        try await settle(thread.view)
        // The clock of the window stops, so a busy computer cannot hide a part of the motion.
        let clock = thread.window.layer
        let start = clock.convertTime(CACurrentMediaTime(), from: nil)
        clock.speed = 0
        clock.timeOffset = start
        thread.rows.rows.insert(contentsOf: [Row(id: "answer", height: 100, gap: 12), Row(id: "more", height: 60, gap: 12)], at: 19)
        try await settle(thread.view)
        let below = try XCTUnwrap(thread.view.cellForItem(at: IndexPath(item: 21, section: 0)))
        let cells = try [19, 20].map { try XCTUnwrap(thread.view.cellForItem(at: IndexPath(item: $0, section: 0))) }
        for step in 0...12 {
            clock.timeOffset = start + RegularStaffTiming.move.duration * Double(step) / 12.5
            CATransaction.flush()
            let edge = try XCTUnwrap(below.layer.presentation()).frame.minY
            for cell in cells {
                let row = try XCTUnwrap(cell.layer.presentation()), shown = try XCTUnwrap(cell.mask?.layer.presentation())
                XCTAssertEqual(row.frame.minY + shown.frame.maxY, edge, accuracy: 2, "At step \(step) the answer ends at the row below it")
            }
        }
        clock.speed = 1
        clock.timeOffset = 0
        for _ in 0..<60 where cells.contains(where: { $0.mask != nil }) { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(thread.view.visibleCells.allSatisfy { $0.mask == nil }, "Nothing stays covered")
    }

    // Risk: a row that was measured at another text size or width comes back from above the
    // screen, and its new height moves what the reader reads.
    func testRowsMeasuredBeforeAChangeOfTextSizeOrWidthDoNotMoveTheReader() async throws {
        let thread = try await thread((0..<60).map { Row(id: "r\($0)", height: $0 % 3 == 0 ? 900 : 80) })
        thread.rows.wraps = true
        for id in 5...40 { try await read(thread, at: "r\(id)", top: 0) }
        func readUp(_ change: String) async throws {
            for _ in 0..<8 {
                thread.view.contentOffset.y -= 650
                let reader = try XCTUnwrap(thread.rows.rows.map(\.id).first { thread.top($0) >= 0 })
                let top = thread.top(reader)
                try await settle(thread.view, frames: 3)
                XCTAssertEqual(thread.top(reader), top, accuracy: 0.5, "\(reader) moved after a change of \(change)")
            }
        }
        thread.rows.scale = 1.6
        try await settle(thread.view)
        try await readUp("text size")
        thread.window.frame.size.width = 600
        try await settle(thread.view)
        try await readUp("width")
    }

    // Risk: VoiceOver and Page Up scroll with no drag, so the thread still follows. A new row
    // then pulls the reader back down, and Latest never shows.
    func testAScrollWithNoDragLeavesLatest() async throws {
        let thread = try await thread(rows("r", 60))
        thread.view.setContentOffset(CGPoint(x: 0, y: thread.view.contentOffset.y - 500), animated: true)
        try await settle(thread.view, frames: 40)
        let reader = try XCTUnwrap(thread.rows.rows.map(\.id).first { thread.top($0) >= 0 })
        let top = thread.top(reader)
        thread.rows.rows.append(Row(id: "new", height: 80))
        try await settle(thread.view)
        XCTAssertEqual(thread.top(reader), top, accuracy: 0.5, "A new row does not pull the reader back down")
        XCTAssertTrue(thread.scroll.showLatest, "and Latest shows")
        XCTAssertFalse(thread.scroll.moving, "and the thread is at rest")
        thread.view.setContentOffset(CGPoint(x: 0, y: thread.layout.offset(for: .bottom)), animated: true)
        try await settle(thread.view, frames: 40)
        thread.rows.rows.append(Row(id: "newer", height: 80))
        try await settle(thread.view)
        XCTAssertEqual(thread.top("newer") + 80, thread.visibleBottom, accuracy: 0.5, "Back at the end, it follows again")
    }

    // Risk: a new message moves a page while the person fills it in at the newest line, or the
    // thread never follows again.
    func testATapInAPageHoldsItUntilTheAppTakesTheKeyboard() async throws {
        var given = rows("r", 30)
        given.append(Row(id: "page", height: 300, page: true))
        let thread = try await thread(given)
        let tap = Tap()
        func touch(_ id: String) {
            let frame = thread.layout.frame(of: id)!
            tap.place = CGPoint(x: frame.midX, y: frame.midY)
            _ = thread.view.delegate?.perform(NSSelectorFromString("tapped:"), with: tap)
        }
        let heard = try XCTUnwrap(thread.view.gestureRecognizers?.first { $0.delegate === thread.view.delegate && $0 is UITapGestureRecognizer })
        let taken = UITapGestureRecognizer()
        let page = WKWebView()
        page.scrollView.addGestureRecognizer(taken)
        XCTAssertEqual(heard.delegate?.gestureRecognizer?(heard, shouldRecognizeSimultaneouslyWith: taken), true, "The page does not keep the tap for itself")
        touch("page")
        let top = thread.top("page")
        thread.rows.rows.append(Row(id: "new", height: 80))
        thread.scroll.receiveOutput()
        try await settle(thread.view)
        XCTAssertEqual(thread.top("page"), top, accuracy: 0.5, "The page stays where the person writes")
        thread.scroll.returnToLatest(animated: false)
        try await settle(thread.view)
        XCTAssertEqual(thread.top("new") + 80, thread.visibleBottom, accuracy: 0.5)

        touch("page")
        NotificationCenter.default.post(name: UITextView.textDidBeginEditingNotification, object: thread.view)
        thread.rows.rows.append(Row(id: "newer", height: 80))
        try await settle(thread.view)
        XCTAssertEqual(thread.top("newer") + 80, thread.visibleBottom, accuracy: 0.5, "After the person leaves the page, it follows again")
    }

    // Risk: the composer empties during the animated return after a send from history. The thread
    // jumps to the end and back, or never reports rest, and Earlier messages waits for it.
    func testComposerThatShrinksDuringAReturnNeitherJumpsNorLeavesTheThreadMoving() async throws {
        let heights: [CGFloat] = [40, 260, 56, 180]
        for queued in [true, false] {
            let thread = try await thread((0..<60).map { Row(id: "r\($0)", height: heights[$0 % 4]) }, bottomAligned: true)
            thread.rows.composer = 120
            thread.rows.animates = true
            try await settle(thread.view)
            try await read(thread, at: "r20", top: 100)
            thread.scroll.update { $0.endGesture(distance: 2000) }
            try await settle(thread.view)
            let last = queued ? "r59" : "sent"
            if !queued { thread.rows.rows.append(Row(id: "sent", height: 60, own: true)) }
            let start = thread.view.contentOffset.y
            thread.scroll.returnToLatest(animated: true)
            for _ in 0..<200 where thread.view.contentOffset.y < start + 200 { try await Task.sleep(for: .milliseconds(2)) }
            // The thread's own place is read, because a row further on moves while the rows
            // before it are measured.
            var places = [thread.view.contentOffset.y]
            thread.view.frame.size.height += 76
            thread.view.layoutIfNeeded()
            places.append(thread.view.contentOffset.y)
            if queued {
                XCTAssertGreaterThan(thread.top(last), thread.visibleBottom + 200, "The return is still on its way")
                XCTAssertEqual(places[1], places[0], accuracy: 1, "The new height does not move the thread")
            }
            thread.rows.composer = 44
            for _ in 0..<45 {
                try await Task.sleep(for: .milliseconds(16))
                places.append(thread.view.layer.presentation()?.bounds.origin.y ?? thread.view.contentOffset.y)
            }
            let back = zip(places, places.dropFirst()).map { $0 - $1 }.max()!
            XCTAssertLessThanOrEqual(back, 1.5, "The thread never moves back: \(places.map { Int($0) })")
            XCTAssertEqual(thread.layout.frame(of: last)!.maxY - thread.view.contentOffset.y - thread.view.adjustedContentInset.top,
                           thread.visibleBottom, accuracy: 0.5, "The newest row ends at the bottom")
            XCTAssertFalse(thread.scroll.moving, "The thread is at rest")
            XCTAssertTrue(thread.scroll.policy.shouldFollowContent)
        }
    }

    // Risk: a page over the thread clears the rows on screen, and Back does not give them again.
    // Old fix for a switch of view: c695de039.
    func testRowsOnScreenAreKnownAgainAfterBack() async throws {
        struct Covered: View {
            let rows: Rows
            let scroll: ConversationThreadScroll
            var body: some View {
                NavigationStack(path: Bindable(rows).covered) {
                    Harness(rows: rows, scroll: scroll, bottomAligned: false)
                        .onDisappear { scroll.visibleRowIDs = []; rows.reported = [] }
                        .onChange(of: scroll.visibleRowIDs) { _, ids in rows.reported = ids }
                        .navigationDestination(for: Int.self) { _ in Color.blue }
                }
            }
        }
        let model = Rows()
        model.rows = rows("r", 40)
        let scroll = ConversationThreadScroll()
        let (_, view) = try await mount(Covered(rows: model, scroll: scroll))
        try await settle(view)
        let shown = scroll.visibleRowIDs
        XCTAssertTrue(shown.contains("r39"))
        model.covered = [1]
        // The rows clear when the push ends, later on a busy Mac.
        for _ in 0..<200 where !scroll.visibleRowIDs.isEmpty { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertTrue(scroll.visibleRowIDs.isEmpty)
        model.covered = []
        for _ in 0..<200 where scroll.visibleRowIDs != shown || model.reported != shown { try await Task.sleep(for: .milliseconds(50)) }
        XCTAssertEqual(scroll.visibleRowIDs, shown)
        XCTAssertEqual(model.reported, shown, "The page hears of it too")
    }

    // MARK: The real chat

    private func mount(_ root: some View) async throws -> (UIWindow, UICollectionView) {
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 700)
        window.rootViewController = UIHostingController(rootView: root)
        window.makeKeyAndVisible()
        addTeardownBlock { window.isHidden = true }
        for _ in 0..<60 {
            window.layoutIfNeeded()
            if let view = Self.find(window) { return (window, view) }
            try await Task.sleep(for: .milliseconds(16))
        }
        throw XCTSkip("The thread did not appear")
    }

    private static func message(_ id: String, _ text: String, own: Bool = false, turn: String = "turn") throws -> ConversationItem {
        let body: [String: Any] = own ? ["kind": "prompt", "sender": ["kind": "owner", "id": "owner"], "content": [["piece": "text", "text": text]]]
            : ["kind": "agent_message", "to_owner": true, "content": [["piece": "text", "text": text]]]
        return try item(["kind": "row", "key": id, "turn_key": turn, "body": ["kind": "inline", "value": body]])
    }

    private static func item(_ value: [String: Any]) throws -> ConversationItem {
        try APIClient.decoder().decode(ConversationItem.self, from: JSONSerialization.data(withJSONObject: value))
    }

    private static func chat(_ items: [ConversationItem], lens: ConversationLens) throws -> ConversationModel {
        let model = ConversationModel()
        model.conversationID = "conv_1"
        model.lens = lens
        let status = #"{"authority":"current","turn_running":true,"rest":{"latest_happened":null,"latest_tool":null,"permission_title_excerpt":null,"plan_progress":{"current_text_excerpt":null}}}"#
        model.status = try APIClient.decoder().decode(ConversationStatus.self, from: Data(status.utf8))
        model.items = items
        model.older = .init(projectionVersion: 1, lens: lens.rawValue, scope: .init(kind: "timeline", key: nil), order: .init(sequence: 1, slot: 0))
        return model
    }

    private func mount(_ model: ConversationModel, openedRows: ConversationOpenedRows = .init()) async throws -> UICollectionView {
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        return try await mount(ConversationThread(model: model, owner: .chief, scrolledFromTop: .constant(0), openedRows: openedRows).environment(store)).1
    }

    private func textTop(_ words: String, in view: UICollectionView) throws -> CGFloat {
        let text = try XCTUnwrap(Self.texts(view).first { $0.text == words && $0.window != nil }, "\(words) is not drawn")
        return text.convert(text.bounds, to: view).minY - view.contentOffset.y
    }

    // Risk: a long chat in Focus first holds only Earlier messages while its replies are
    // measured, and then its whole history fades and slides in. Old fix: 8da73cc15.
    func testALongChatOpensAtRestAtTheNewestLine() async throws {
        let model = try Self.chat(try (0..<40).map { try Self.message("m\($0)", "Harbor report \($0)") }, lens: .focus)
        var view = try await mount(model)
        func opensAtRest(_ when: String) async throws {
            var seen = 0, faintest: Float = 1, farthest: CGFloat = 0
            for _ in 0..<40 {
                try await Task.sleep(for: .milliseconds(8))
                // Draw what changed, or the place on screen is still the one before the change.
                CATransaction.flush()
                guard Self.texts(view).contains(where: { $0.text == "Harbor report 39" }) else { continue }
                seen += 1
                let offset = view.layer.presentation()?.bounds.origin.y ?? view.contentOffset.y
                let bottom = view.contentSize.height + view.adjustedContentInset.bottom - view.bounds.height
                farthest = max(farthest, abs(bottom - offset))
                for cell in view.visibleCells { faintest = min(faintest, cell.layer.presentation()?.opacity ?? 1) }
            }
            XCTAssertGreaterThan(seen, 5, "\(when): the newest message is drawn")
            XCTAssertEqual(faintest, 1, "\(when): no row fades in")
            XCTAssertLessThan(farthest, 1, "\(when): the thread is at the newest line from the first frame")
        }
        try await opensAtRest("On open")
        model.lens = .full
        try await settle(view, frames: 20)
        view.delegate?.scrollViewWillBeginDragging?(view)
        view.contentOffset.y = 200
        view.delegate?.scrollViewDidEndDragging?(view, willDecelerate: false)
        try await settle(view)
        model.lens = .focus
        try await opensAtRest("On a change into Focus from history")
        model.lens = .full
        try await settle(view, frames: 20)
        model.lens = .focus
        try await opensAtRest("On a change into Focus from the newest line")
        for lens in [ConversationLens.focus, .full] {
            let waiting = try Self.message("own", "Harbor report 39", own: true)
            let late = try Self.chat([waiting], lens: lens)
            view = try await mount(late)
            try await settle(view, frames: 20)
            late.items = try (0..<39).map { try Self.message("m\($0)", "Harbor report \($0)") } + [waiting]
            try await opensAtRest("\(lens): when the history loads above the User's own message")
        }
    }

    // Risk: a chat whose messages the phone has slides in empty, and they show at the end of the slide.
    func testAChatThatOpensAgainHasItsMessagesInTheFirstFrame() async throws {
        let model = try Self.chat(try (0..<40).map { try Self.message("m\($0)", "Harbor report \($0)") }, lens: .focus)
        try await settle(try await mount(model), frames: 30)
        let store = AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)
        let again = ConversationThread(model: model, owner: .chief, pageWidth: 393, scrolledFromTop: .constant(0)).environment(store)
        let (window, view) = try await mount(again)
        window.layoutIfNeeded()
        XCTAssertTrue(Self.texts(view).contains { $0.text == "Harbor report 39" }, "The newest message is there before the first wait")
    }

    // Risk: an earlier page puts the short divider above the former first message, inside its
    // row, and the words the reader reads move down 22 points. Old fix: 037ec9951.
    func testEarlierPageThatAddsADividerKeepsTheWordsInPlace() async throws {
        for lens in [ConversationLens.team, .full] {
            let model = try Self.chat(try (0..<20).map { try Self.message("m\($0)", "Harbor report \($0)") }, lens: lens)
            let view = try await mount(model)
            try await settle(view, frames: 20)
            view.delegate?.scrollViewWillBeginDragging?(view)
            view.contentOffset.y = -view.adjustedContentInset.top
            view.delegate?.scrollViewDidEndDragging?(view, willDecelerate: false)
            try await settle(view)
            let top = try textTop("Harbor report 0", in: view)
            let next = try textTop("Harbor report 1", in: view)
            model.items.insert(contentsOf: try (0..<8).map { try Self.message("p\($0)", "Pier report \($0)") }, at: 0)
            try await settle(view, frames: 20)
            XCTAssertEqual(try textTop("Harbor report 0", in: view), top, accuracy: 0.5, "\(lens)")
            XCTAssertEqual(try textTop("Harbor report 1", in: view), next, accuracy: 0.5, "\(lens)")
            XCTAssertEqual(try textTop("Harbor report 0", in: view) - textTop("Pier report 7", in: view), next - top, accuracy: 0.5)
        }
    }

    // Risk: a quiet turn that joins the shared line replaces its row, and the words the reader reads
    // move or an opened row closes.
    func testAQuietTurnThatJoinsTheSharedLineMovesNothing() async throws {
        func turn(_ sequence: Int) throws -> ConversationItem {
            try Self.item(["kind": "turn", "key": "turn:\(sequence)", "order": ["sequence": sequence, "slot": 1], "settled": true, "stopped": false,
                           "ending": "completed", "duration_seconds": 60])
        }
        for lens in [ConversationLens.focus, .team] {
            let model = try Self.chat(try (0..<20).map { try Self.message("m\($0)", "Harbor report \($0)") } + [turn(100), turn(101)], lens: lens)
            let openedRows = ConversationOpenedRows()
            openedRows.isOpen("m19").wrappedValue = true
            let view = try await mount(model, openedRows: openedRows)
            try await settle(view, frames: 30)
            let end = try textTop("Harbor report 19", in: view)
            model.items.append(try turn(102))
            try await settle(view, frames: 30)
            XCTAssertEqual(model.threadLayout.shown.last?.worked, WorkedLine(turns: 3, seconds: 180))
            XCTAssertEqual(try textTop("Harbor report 19", in: view), end, accuracy: 0.5, "\(lens), at the end")

            view.delegate?.scrollViewWillBeginDragging?(view)
            view.contentOffset.y -= 60
            view.delegate?.scrollViewDidEndDragging?(view, willDecelerate: false)
            try await settle(view)
            let higher = try textTop("Harbor report 15", in: view)
            model.items.append(try turn(103))
            try await settle(view, frames: 30)
            XCTAssertEqual(try textTop("Harbor report 15", in: view), higher, accuracy: 0.5, "\(lens), higher up")
            XCTAssertTrue(openedRows.isOpen("m19").wrappedValue)
        }
    }

    // Risk: a row that leaves the screen loses its cell. An opened row then comes back closed,
    // and a key request that the User closed comes back open.
    func testARowComesBackFromOffScreenAsTheReaderLeftIt() async throws {
        let reply = try Self.item(["kind": "row", "key": "reply", "body": ["kind": "inline", "value":
            ["kind": "command_reply", "reply_text": (0..<8).map { "Lamp \($0)" }.joined(separator: "\n")]]])
        let key = try Self.item(["kind": "row", "key": "key", "body": ["kind": "inline", "value":
            ["kind": "credential_request", "request_id": "1", "name": "PIER_KEY", "provider": "Pier", "auth_kind": "bearer", "state": "pending"]]])
        let model = try Self.chat(try (0..<60).map { try Self.message("m\($0)", "Harbor report \($0)") } + [reply, key], lens: .full)
        let openedRows = ConversationOpenedRows()
        let view = try await mount(model, openedRows: openedRows)
        try await settle(view, frames: 20)
        let layout = try XCTUnwrap(view.collectionViewLayout as? ConversationThreadListLayout)
        for id in ["reply", "key"] {
            let row = try XCTUnwrap(model.rows.first { $0.item?.key == id })
            func height() -> CGFloat { layout.frame(of: row.id)?.height ?? 0 }
            func scroll(to anchor: ConversationThreadListLayout.Anchor) async throws {
                view.delegate?.scrollViewWillBeginDragging?(view)
                for _ in 0..<2 {
                    view.contentOffset.y = layout.offset(for: anchor)
                    try await settle(view, frames: 10)
                }
                view.delegate?.scrollViewDidEndDragging?(view, willDecelerate: false)
                try await settle(view)
            }
            try await scroll(to: .row(row.id, 100))
            XCTAssertFalse(openedRows.isOpen(row).wrappedValue, "\(id) starts closed")
            let before = height()
            openedRows.isOpen(row).wrappedValue.toggle()
            try await settle(view, frames: 30)
            let changed = height()
            XCTAssertGreaterThan(changed - before, 40, "\(id) opens")
            try await scroll(to: .row(model.rows[0].id, 0))
            XCTAssertFalse(layout.visibleIDs().contains(row.id))
            try await scroll(to: .row(row.id, 100))
            XCTAssertTrue(layout.visibleIDs().contains(row.id))
            XCTAssertEqual(height(), changed, accuracy: 0.5, "\(id) comes back as the reader left it")
            if id == "key" {
                try await scroll(to: .row(model.rows[0].id, 0))
                model.items.append(try Self.message("next", "New reply"))
                XCTAssertTrue(openedRows.isOpen(row).wrappedValue)
                let answered = try Self.item(["kind": "row", "key": id, "body": ["kind": "inline", "value":
                    ["kind": "credential_request", "request_id": "1", "name": "PIER_KEY", "provider": "Pier", "state": "rejected"]]])
                model.items = model.items.map { $0.key == id ? answered : $0 }
                let result = try XCTUnwrap(model.rows.first { $0.id == row.id })
                XCTAssertFalse(openedRows.isOpen(result).wrappedValue, "An answer off screen closes the request")
            }
        }
    }

    // Risk: each long output that the reader opens stays in memory until the chat closes, or one
    // leaves while its row is on screen and moves the reader.
    func testOldFullOutputsOffScreenLeaveMemory() {
        let openedRows = ConversationOpenedRows()
        let long = String(repeating: "a", count: ConversationRetention.inlineByteLimit / 2 + 1)
        for (sequence, row) in ["a", "b", "c"].enumerated() { openedRows.keepOutput(long, sequence: sequence, row: row) }
        openedRows.trimOutputs(visible: [])
        XCTAssertEqual(openedRows.fullOutputs.keys.sorted(), [0, 1, 2], "A page over the thread drops nothing")
        openedRows.trimOutputs(visible: ["a", "b"])
        XCTAssertEqual(openedRows.fullOutputs.keys.sorted(), [0, 1], "A row on screen keeps its output")
        openedRows.trimOutputs(visible: ["m"])
        XCTAssertEqual(openedRows.fullOutputs.keys.sorted(), [1], "Within the limit, the newest stays")
    }

    // Risk: the reply that takes over the timer's bubble starts clear, so the bubble is gone for
    // a moment. Old fix: ab536afc3.
    func testTheReplyTakesTheTimersBubbleWithNoFade() async throws {
        func turn(settled: Bool) throws -> ConversationItem {
            var value: [String: Any] = ["kind": "turn", "key": "turn", "settled": settled, "started_at_unix_milliseconds": 1]
            if settled { value["ending"] = "completed"; value["duration_seconds"] = 9; value["latest_message_key"] = "reply" }
            return try Self.item(value)
        }
        let prompt = try Self.message("ask", "Is the pier open?", own: true)
        let model = try Self.chat([prompt, try turn(settled: false)], lens: .focus)
        let view = try await mount(model)
        try await settle(view, frames: 30)
        model.items = [prompt, try turn(settled: true), try Self.message("reply", "The pier is open.")]
        var seen: [Float] = []
        for _ in 0..<60 {
            try await Task.sleep(for: .milliseconds(8))
            guard let text = Self.texts(view).first(where: { $0.text == "The pier is open." }) else { continue }
            var parent: UIView? = text
            while let next = parent, !(next is UICollectionViewCell) { parent = next.superview }
            let cell = try XCTUnwrap(parent)
            seen.append(cell.layer.presentation()?.opacity ?? cell.layer.opacity)
        }
        XCTAssertGreaterThan(seen.count, 5)
        XCTAssertEqual(seen.min(), 1, "The bubble never fades: \(seen)")
    }

    // Risk: the tray has a fixed height for each message, so the largest text sizes cut it.
    func testTheTrayHoldsAWholeLineAtTheLargestTextSize() async throws {
        let model = ConversationModel()
        let held = #"{"backend_key":"codex","held_prompts":[{"held_prompt_id":"a","text":"Check the pier"},{"held_prompt_id":"b","text":"Then the lamps"}]}"#
        model.applyConfiguration(try APIClient.decoder().decode(ConversationConfiguration.self, from: Data(held.utf8)))
        let tray = ConversationQueueTray(model: model, backend: nil, keyboardUp: false, card: false,
                                         changingID: nil, change: { _, _ in }, edit: { _ in })
        func height(_ size: DynamicTypeSize, _ category: UIContentSizeCategory) -> (tray: CGFloat, line: CGFloat) {
            let host = UIHostingController(rootView: tray.environment(\.dynamicTypeSize, size))
            let line = UIFont.preferredFont(forTextStyle: .subheadline, compatibleWith: .init(preferredContentSizeCategory: category)).lineHeight
            return (host.sizeThatFits(in: CGSize(width: 393, height: 700)).height, line)
        }
        XCTAssertEqual(height(.large, .large).tray, 96, "Two rows of 44 points at the usual size")
        let largest = height(.accessibility5, .accessibilityExtraExtraExtraLarge)
        XCTAssertGreaterThanOrEqual(largest.tray, 2 * largest.line + 8)
        // Risk: the row of a delivered message arrives before the next read of the queue, and the
        // message shows in the tray and in the thread.
        model.items = [try APIClient.decoder().decode(ConversationItem.self, from: Data(
            #"{"kind":"row","key":"row-1","sender_message_id":"a","body":{"kind":"inline","value":{"kind":"prompt","content":[{"piece":"text","text":"Check the pier"}]}}}"#.utf8))]
        XCTAssertEqual(model.rows.count, 1)
        XCTAssertEqual(height(.large, .large).tray, 52, "Only the message that still waits")
    }
}
#endif
