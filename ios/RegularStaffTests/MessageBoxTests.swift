#if canImport(UIKit)
import SwiftUI
import UIKit
import XCTest
@testable import RegularStaff

@MainActor final class MessageBoxTests: XCTestCase {
    @MainActor @Observable fileprivate final class Page {
        let draft = ComposerDraft()
        var sending = false
    }

    private struct Screen: View {
        let page: Page
        var body: some View {
            NavigationStack {
                ScreenTextEntryScope { _ in
                    ScrollView { Color.clear.frame(height: 1) }
                        .safeAreaInset(edge: .bottom) {
                            ConversationComposer(model: page.draft, owner: .chief, reviewReply: true, placeholder: "Reply…", sendReply: {})
                                .disabled(page.sending)
                                .padding(.horizontal, 20)
                        }
                }
            }
        }
    }

    private var window: UIWindow!
    private var page: Page!

    override func setUp() async throws {
        page = Page()
        let scene = try XCTUnwrap(UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.first)
        window = UIWindow(windowScene: scene)
        window.frame = CGRect(x: 0, y: 0, width: 393, height: 852)
        window.rootViewController = UIHostingController(rootView: Screen(page: page).environment(AppStore(baseURL: URL(string: "http://127.0.0.1:1")!)))
        window.makeKeyAndVisible()
        try await settle()
    }

    override func tearDown() async throws {
        window.endEditing(true)
        window.isHidden = true
        window = nil; page = nil
    }

    private func settle(_ milliseconds: Int = 150) async throws {
        try await Task.sleep(for: .milliseconds(milliseconds))
        window.layoutIfNeeded()
    }

    private func box() throws -> UITextView {
        func find(_ view: UIView) -> UITextView? {
            if let text = view as? UITextView, text.accessibilityIdentifier == "conversation-input" { return text }
            return view.subviews.lazy.compactMap(find).first
        }
        return try XCTUnwrap(find(window))
    }

    /// A send turns the box off for a few milliseconds, and iOS takes the keyboard from it a little
    /// later. When the box was on again by then, its update took the keyboard back. In the app that
    /// call never returned, and iOS closed the app.
    func testTheBoxNeverTakesTheKeyboardInsideItsOwnUpdate() async throws {
        var insideUpdate = 0, begins = 0
        let observer = NotificationCenter.default.addObserver(forName: UITextView.textDidBeginEditingNotification, object: nil, queue: nil) { _ in
            begins += 1
            if Thread.callStackSymbols.contains(where: { $0.contains("updateUIView") }) { insideUpdate += 1 }
        }
        defer { NotificationCenter.default.removeObserver(observer) }
        for turn in 0..<60 {
            try box().becomeFirstResponder()
            try await settle(120)
            page.draft.draft = "Words"
            try await settle(50)
            page.sending = true
            // The box must be on again in the frame in which iOS takes the keyboard.
            try await Task.sleep(for: .milliseconds(turn % 6 + 1))
            page.sending = false
            page.draft.draft = ""
            try await settle(120)
        }
        XCTAssertGreaterThan(begins, 0)
        XCTAssertEqual(insideUpdate, 0, "The box took the keyboard inside its own update")
        try box().becomeFirstResponder()
        try await settle()
        XCTAssertTrue(try box().isFirstResponder, "The box takes the keyboard after a send")
    }

    func testTheCursorGoesAfterAChosenCommandAndStaysWhereWordsAreAdded() async throws {
        let box = try box()
        box.becomeFirstResponder()
        try await settle()
        box.insertText("/")
        XCTAssertEqual(page.draft.commandQuery, "")
        page.draft.draft = "/plan "
        page.draft.commandQuery = nil
        try await settle()
        box.insertText("now")
        XCTAssertEqual(page.draft.draft, "/plan now")
        box.selectedRange = NSRange(location: 1, length: 0)
        page.draft.commandQuery = nil
        page.draft.draft = "/plan now, spoken words"
        XCTAssertEqual(box.selectedRange.location, 1, "Spoken words must not move the cursor")
    }

    func testTheBoxGrowsWithItsLinesAndGetsSmallAgain() async throws {
        let box = try box()
        box.becomeFirstResponder()
        try await settle(500)
        let line = box.sizeThatFits(CGSize(width: box.bounds.width, height: .greatestFiniteMagnitude)).height
        func check(_ lines: Int, _ what: String, line place: UInt = #line) async throws {
            try await settle(400)
            XCTAssertEqual(box.bounds.height, CGFloat(lines) * line, accuracy: 3, "\(what)", line: place)
            XCTAssertEqual(box.contentOffset.y, 0, accuracy: 1, "The first line is in sight: \(what)", line: place)
        }
        try await check(1, "empty")
        box.insertText("First line")
        try await check(1, "one line")
        box.insertText("\nSecond line")
        try await check(2, "a second line")
        box.insertText("\nThird line")
        try await check(3, "a third line")
        let most = ceil(5 * (try XCTUnwrap(box.font)).lineHeight)
        box.insertText("\n4\n5\n6\n7\n8")
        try await settle(400)
        XCTAssertEqual(box.bounds.height, most, accuracy: 2, "The box stops at its limit")
        let cursor = box.caretRect(for: box.endOfDocument)
        XCTAssertLessThanOrEqual(cursor.maxY, box.bounds.maxY + 2, "The line with the cursor is in sight")
        for _ in 0..<"\nThird line\n4\n5\n6\n7\n8".count { box.deleteBackward() }
        try await check(2, "lines that go away")
        page.draft.draft = ""
        try await check(1, "a sent message")
        page.draft.draft = "A saved draft\nof two lines"
        try await check(2, "a draft that comes back")
    }
}
#endif
