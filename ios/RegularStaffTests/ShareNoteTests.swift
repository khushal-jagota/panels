import SwiftUI
import XCTest
@testable import RegularStaff

/// Risk: the note box asks for a size at each letter, and the whole sheet is laid out again.
@MainActor final class ShareNoteTests: XCTestCase {
    func testSharePictures() async throws {
        for name in ["normal", "unreadable", "three-lines"] {
            let model = ShareModel(client: ShareClient(baseURL: URL(string: "https://share-test.invalid")!),
                                   saved: SavedShareManagers(read: { nil }, store: { _ in }), failedShares: nil) { }
            let item = ShareItem(kind: .link, name: "Garden plans")
            item.title = "Garden plans"
            if name == "normal" { item.text = "https://example.org/garden" }
            else { item.fail(CocoaError(.fileReadUnknown)) }
            model.items = [item]
            let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
            window.rootViewController = UIHostingController(rootView: ShareSheetView(model: model) {})
            window.makeKeyAndVisible()
            defer { window.isHidden = true }
            window.layoutIfNeeded()
            try await Task.sleep(for: .milliseconds(500))
            if name == "three-lines" {
                let note = try XCTUnwrap(Self.find(ShareNoteTextView.self, in: window))
                note.becomeFirstResponder()
                note.insertText("Check the garden plan.\nCount the new trees.\nMark the shady spots.")
                note.resignFirstResponder()
                try await Task.sleep(for: .seconds(1))
            }
            window.layoutIfNeeded()
            let image = UIGraphicsImageRenderer(bounds: window.bounds).image { _ in
                window.drawHierarchy(in: window.bounds, afterScreenUpdates: true)
            }
            let picture = XCTAttachment(image: image)
            picture.name = name
            picture.lifetime = .keepAlways
            add(picture)
        }
    }

    func testTheNoteAsksForANewHeightOnlyWhenItsLinesChange() async throws {
        let model = ShareModel(client: ShareClient(baseURL: URL(string: "https://share-test.invalid")!),
                               saved: SavedShareManagers(read: { nil }, store: { _ in }), failedShares: nil) { }
        let window = UIWindow(windowScene: try XCTUnwrap(UIApplication.shared.connectedScenes.first as? UIWindowScene))
        window.rootViewController = UIHostingController(rootView: ShareSheetView(model: model) { })
        window.makeKeyAndVisible()
        defer { window.isHidden = true }
        window.layoutIfNeeded()
        let note = try XCTUnwrap(Self.find(ShareNoteTextView.self, in: window))
        var heights: [CGFloat] = []
        let report = note.heightChanged
        note.heightChanged = { heights.append($0); report?($0) }
        XCTAssertTrue(note.becomeFirstResponder())
        func type(_ text: String) { for letter in text { note.insertText(String(letter)); window.layoutIfNeeded() } }

        type("A short line")
        XCTAssertEqual(heights, [])
        for line in 2...5 {
            type("\n")
            XCTAssertEqual(heights.count, line - 1, "An empty new line needs its place at once")
            type("line \(line)")
            XCTAssertEqual(heights.count, line - 1)
        }
        try await Task.sleep(for: .milliseconds(100))
        XCTAssertEqual(note.bounds.height, ShareNoteTextView.mostHeight, accuracy: 1)
        type(String(repeating: "\nThe text scrolls inside the box from here on.", count: 20))
        XCTAssertEqual(heights.count, 4)
        try await Task.sleep(for: .milliseconds(500))
        let caret = note.caretRect(for: note.selectedTextRange!.end)
        XCTAssertTrue(note.bounds.insetBy(dx: 0, dy: -2).contains(CGPoint(x: caret.midX, y: caret.midY)), "The caret stays in view: \(caret) in \(note.bounds)")
        XCTAssertEqual(model.message, note.text)

        note.selectAll(nil)
        note.deleteBackward()
        XCTAssertEqual(heights.last, ShareNoteTextView.oneLine)
        XCTAssertFalse(model.hasNote)
    }

    static func find<T: UIView>(_ type: T.Type, in view: UIView) -> T? {
        (view as? T) ?? view.subviews.lazy.compactMap { find(type, in: $0) }.first
    }
}
