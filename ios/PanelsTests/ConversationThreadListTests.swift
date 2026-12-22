#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import Panels

/// The thread list in a real window, with plain rows of known heights. Each test holds one place
/// on screen while the rows change around it, as the chat does.
@MainActor final class ConversationThreadListTests: XCTestCase {
    fileprivate struct Row: Identifiable, Equatable {
        let id: String
        var height: CGFloat = 80
        var gap: CGFloat = 0
        var own = false
        var control = false
    }

    @MainActor @Observable fileprivate final class Rows {
        var rows: [Row] = []
        var animates = false
        /// Space under the list, as the composer takes it.
        var composer: CGFloat = 0
        /// Rows opened in place: they grow by 100 points inside the row, as a tapped step does.
        var opened: Set<String> = []
    }

    private struct Cell: View {
        let row: Row
        let rows: Rows
        var body: some View { Color.gray.frame(height: row.height + (rows.opened.contains(row.id) ? 100 : 0)) }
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
                                       moving: { _ in }, dragStarted: {}, scrolledFromTop: { _ in }, endEditing: {}, drawing: 0) { row in
                    Cell(row: row, rows: rows)
                }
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

        /// A row's top on screen, as drawn: the presented scroll place, not only its target.
        func top(_ id: String, presented: Bool = false) -> CGFloat {
            let offset = presented ? (view.layer.presentation()?.bounds.origin.y ?? view.contentOffset.y) : view.contentOffset.y
            return layout.frame(of: id)!.minY - offset - view.adjustedContentInset.top
        }
        /// Where the row's cell is drawn, as UIKit placed it.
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

    private static func find(_ view: UIView) -> UICollectionView? {
        if let view = view as? UICollectionView { return view }
        return view.subviews.lazy.compactMap(find).first
    }

    /// SwiftUI updates the list, then every row is measured and placed.
    private func settle(_ view: UIView, frames: Int = 6) async throws {
        for _ in 0..<frames {
            try await Task.sleep(for: .milliseconds(16))
            view.layoutIfNeeded()
        }
    }

    private func rows(_ prefix: String, _ count: Int, height: CGFloat = 80) -> [Row] {
        (0..<count).map { Row(id: "\(prefix)\($0)", height: height) }
    }

    /// The reader leaves the newest line, as a drag does.
    private func read(_ thread: Thread, at id: String, top: CGFloat) async throws {
        thread.scroll.update { $0.beginGesture() }
        thread.view.contentOffset.y = thread.layout.frame(of: id)!.minY - top - thread.view.adjustedContentInset.top
        try await settle(thread.view)
        XCTAssertEqual(thread.top(id), top, accuracy: 0.5)
    }

    // Replaces testHeldScrollAddsMovesUntilItLandsAndForgetsAClampedTarget.
    // Risk: rows that change above the reader while a finger holds the thread move the row under
    // the finger, or the correction waits until the finger lifts.
    func testRowsChangingAboveAHeldRowKeepItUnderTheFinger() async throws {
        let thread = try await thread(rows("r", 40))
        try await read(thread, at: "r20", top: 100)
        thread.layout.held = { true }
        var next = thread.rows.rows
        next.removeFirst(6)                       // a trim at the top
        next[4].height = 200                      // a row above grows
        next.insert(Row(id: "late", height: 64), at: 8)
        thread.rows.rows = next
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r20"), 100, accuracy: 0.5, "The held row stays under the finger")

        // Held past the top edge, as a pull does, while the top row leaves: the next row keeps
        // its place, not clamped to the content.
        thread.view.contentOffset.y = thread.layout.frame(of: "r6")!.minY - 300 - thread.view.adjustedContentInset.top
        let held = thread.top("r7")
        XCTAssertGreaterThan(thread.top("r6"), 0, "Past the top edge")
        thread.rows.rows.removeFirst()
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r7"), held, accuracy: 0.5)
    }

    // Replaces testPageInsertionSeeksAnEvictedRowAndRestoresAgainstTheInsetViewport.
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

    // Replaces testVisibleRowsAfterLongJumpDiscardStaleFramesButWaitForPendingHold.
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

    // Replaces testFocusMotionCountsOnlyChangedRowsEvenWhenHistoryIsMeasuredWithAReply.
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

        // Reading upward: rows above are measured for the first time as they come into view.
        // The first row on screen stays where the scroll put it while they are measured.
        try await read(thread, at: "r50", top: 120)
        for _ in 0..<8 {
            thread.view.contentOffset.y -= 300
            let ids = thread.rows.rows.map(\.id)
            let reader = try XCTUnwrap(ids.first { thread.top($0) >= 0 })
            let top = thread.top(reader)
            try await settle(thread.view, frames: 3)
            XCTAssertEqual(thread.top(reader), top, accuracy: 0.5, "Rows measured above did not move \(reader)")
        }

        // A row whose top is above the screen opens in place, as a tap on it does, or gets new
        // content: it grows below its top.
        try await read(thread, at: "r35", top: -200)
        thread.rows.opened.insert("r35")
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r35"), -200, accuracy: 0.5, "The tapped row grows below its top")
        thread.rows.rows[35].height += 100
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r35"), -200, accuracy: 0.5, "New content in the row grows below its top")
    }

    // Added for the collection view. Risk: the thread works out its distance from the newest line
    // only when it scrolls, so a still reader whom output pushes far from it never sees Latest.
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

    // Added for the collection view. Risk: content shorter than the screen rests on the composer
    // through space the layout adds, so a keyboard or composer change leaves it under the composer.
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

    // F8 of "Find iPhone regressions and faults". Risk: the User's own send while reading history
    // leaves the sent row out of sight. The thread returns to Latest as the row arrives.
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

    // F8 of "Find iPhone regressions and faults". Risk: a tap on a step stops following, so the
    // keyboard opening covers the newest line, or the end of the step the tap opened. A reader in
    // history still keeps their row.
    func testKeyboardAfterATapCoversNothingAtTheBottom() async throws {
        let thread = try await thread(rows("r", 60))
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5)
        thread.scroll.tap()
        try await settle(thread.view)
        thread.rows.composer = 300                        // the keyboard opens
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5, "The keyboard keeps the newest line in sight")
        thread.rows.composer = 0                          // and closes
        try await settle(thread.view)
        XCTAssertEqual(thread.top("r59") + 80, thread.visibleBottom, accuracy: 0.5, "and so does closing it")

        thread.scroll.tap()                               // a step near the bottom opens below its top
        thread.rows.opened.insert("r58")
        try await settle(thread.view)
        let opened = thread.top("r58")
        XCTAssertEqual(opened, thread.visibleBottom - 160, accuracy: 0.5, "The tapped step keeps its top and opens below")
        let below = opened + 180 - thread.visibleBottom   // the opened step's end, 20 points below the bottom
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

    // Manager review of #2062, item 2. Risk: a status bar tap moves the thread without a drag, so
    // the policy still follows. Rows measured on the way, or a new row, pull the reader back down,
    // and Latest never shows.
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

        // Content shorter than the screen is at its top already: a tap does not stop following.
        let short = try await self.thread(rows("s", 2))
        _ = short.view.delegate?.scrollViewShouldScrollToTop?(short.view)
        XCTAssertTrue(short.scroll.policy.shouldFollowContent)
    }

    // Replaces testFocusSendUsesSpaceFreedByComposerBeforeTheClockArrives.
    // Risk: after Send, the thread passes its new place and comes back, or drops before it rises,
    // when the composer empties a moment after the sent row arrives.
    func testSendMovesTheThreadUpOnceAndStopsAtItsPlace() async throws {
        let thread = try await thread(rows("r", 20, height: 70).map { var row = $0; row.gap = 12; return row }, bottomAligned: true)
        thread.rows.composer = 66                         // a composer with two lines of text
        try await settle(thread.view)
        thread.rows.animates = true
        try await settle(thread.view)
        var tops: [CGFloat] = [thread.top("r19", presented: true)]
        thread.rows.rows.append(Row(id: "sent", height: 64, gap: 12, own: true))   // the two lines, sent
        for frame in 0..<45 {
            try await Task.sleep(for: .milliseconds(16))
            if frame == 2 { thread.rows.composer = 44 }     // the composer empties to one line
            if frame == 12 { thread.rows.rows.append(Row(id: "clock", height: 48, gap: 12)) }
            tops.append(thread.top("r19", presented: true))
        }
        let steps = zip(tops, tops.dropFirst()).map { $1 - $0 }
        let shown = steps.map { Int($0.rounded()) }
        XCTAssertGreaterThanOrEqual(tops.min()!, tops.last! - 0.5, "The thread does not rise past its place: \(shown)")
        XCTAssertTrue(steps.allSatisfy { $0 <= 1.5 }, "The thread does not drop before it rises: \(shown)")
        XCTAssertEqual(thread.top("clock") + 48, thread.visibleBottom, accuracy: 0.5)
    }
}
#endif
