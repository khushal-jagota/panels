import XCTest
@testable import Panels

/// A fault here changes the text of a person without a word. Texts are fictional.
@MainActor final class FormattedTextTests: XCTestCase {
    private let guidance = """
    **Describe the change before you build it.** The reviewer
    decides from this text.

    - What a person sees today.
    - Which files change, such as `needs\\_brief`.

    Name both ways and choose one.

    """

    func testTextThatNobodyEditsComesBackByteForByte() {
        let header = "---\nname: \"panels-demo\"\ndescription: \"A line: with a colon.\"\n---\n"
        let texts = [
            "", "\n\n", guidance, header + "\n# Demo\n", "\n\(header)\n\(header)\n\nText\n", "---\r\nname: x\r\n---\r\n\r\nBody\r\n", header,
            "---\nSome prose.\n---\nMore.", "# A\r\n\r\ntext **b**\r\n- x\r\n", "Title\n===\n\nB\n---\n", "* a\n\n+ b\n\n\n1. c\n   - d\n     1. e\n\n   more\n10. f",
            "one  \ntwo\\\nthree\nfour\n", "a\n```js\nlet a = 1\n\n// b\n```\nb\n", "```\nnot closed\n", "a\n\n    let x = 1\n\nb\n", "| a | b |\n|---|---|\n| 1 | 2 |\n", "a | b\n--|--\n1 | 2\n",
            "<details>\nx\n</details>\n\ny <b>z</b>\n", "> a\n> b\n\n***\n\nc\n", "- [ ] one\n- [x] two\n", "See ![a](/x.png), [b](/y \"Title\") and [c][d].\n\n[d]: /z\n",
            "***a*** _b_ ~~d~~ **e `f` g** [h **i**](https://x.test/a_b) https://y.test/a_b &lt;q&gt; \\* 2 * 3\n",
        ]
        for text in texts {
            let read = FormattedTextSource.read(text)
            XCTAssertEqual(Array(FormattedTextSource.write(read.blocks.map { .init(runs: $0.runs, block: $0) }, as: read).utf8),
                           Array((read.blocks.isEmpty ? read.header : text).utf8), text)
            XCTAssertFalse(read.blocks.contains { $0.source.contains("name:") }, "The header of a skill shows: \(text)")
        }
    }

    func testAnEditWritesOnlyItsOwnBlockAndShowsTheSame() {
        for (text, find, new, expected) in [
            (guidance, "today", "now", guidance.replacingOccurrences(of: "today", with: "now")),
            (guidance, "files", "pages", guidance.replacingOccurrences(of: "files", with: "pages")),
            // The line end inside a paragraph shows as a space, so a new writing puts a space there.
            (guidance, "decides", "judges", guidance.replacingOccurrences(of: "reviewer\ndecides", with: "reviewer judges")),
            ("a **b `c`** [d](/e_f) ![g](/h.png) https://x.test/i_j k", "k", "z", "a **b `c`** [d](/e_f) ![g](/h.png) https://x.test/i_j z"),
            ("- [x] one\n- two", "one", "1", "- [x] 1\n- two"),
            ("one  \ntwo  \nthree", "two", "2", "one\\\n2\\\nthree"),
            ("Title\n===\n\nb", "Title", "Name", "# Name\n\nb"),
            ("```js\na\n```\n\nb", "a", "`````", "``````js\n`````\n``````\n\nb"),
        ] {
            let page = Page(text)
            page.replace(find, with: new)
            XCTAssertEqual(page.source, expected)
        }
    }

    /// Each of these changed a text that nobody edited, or lost the form of the edited one.
    func testHardTextsKeepTheirFormAfterAnEdit() {
        for (text, find, new, expected) in [
            ("Intro\n\n> a\n>\n> b\n\n-\n- c\n\n#\n\n```\n```\n", "Intro", "New", "New\n\n> a\n>\n> b\n\n-\n- c\n\n#\n\n```\n```\n"),
            ("a\n\n-", "a", "b", "b\n\n-"),
            ("**Goal:**  \nDo this.", "this", "that", "**Goal:**\\\nDo that."),
            ("See x", "x", "https://x.test/my_page and https://y.test/*a_, my_name", "See https://x.test/my_page and https://y.test/*a_, my_name"),
            ("---\nname: x\n---", "", "New", "---\nname: x\n---\nNew"),
            ("> see [a\n> b](/c)\n>\n> ```\n> d_*\n> ```\n\nend", "end", "f", "> see [a\n> b](/c)\n>\n> ```\n> d_*\n> ```\n\nf"),
            ("9. a\n   - b\n\n     c\n", "a", "a\nn", "9. a\n10. n\n    - b\n\n      c\n"),
            ("Use x", "x", "https://*.a.com and https://*.b.com or https://$HOST/__init__/", "Use https://\\*.a.com and https://\\*.b.com or https://$HOST/\\_\\_init\\_\\_/"),
            ("Use x", "x", "https://*.a.com https://*.b.com https://x.test/a_b", "Use https://\\*.a.com https://\\*.b.com https://x.test/a_b"),
            ("See https://q.test/{id} now", "now", "then", "See https://q.test/{id} then"),
            ("See https://x.test/my now", "/my", "/my_page", "See https://x.test/my_page now"),
            ("See https://x.test/a  \nNext line", "line", "row", "See https://x.test/a  \nNext row"),
            ("Run `x\n<id> y` now", "now", "then", "Run `x <id> y` then"),
            ("#\n\na", "", "T", "# T\n\na"),
            ("# Head\n\na", "ad", "x\nNew", "# Hex\n\nNew\n\na"),
            ("# Head\n\na", "Head", "x\nNew", "# x\n\nNew\n\na"),
            ("```\r\na\r\nb\r\n```\r\n", "b", "c\nd", "```\r\na\r\nc\r\nd\r\n```\r\n"),
        ] {
            let page = Page(text)
            page.type(new, at: find.isEmpty ? page.caret : page.range(find))
            XCTAssertEqual(page.source, expected)
        }
        XCTAssertEqual(FormattedTextSource.read("> see [a\n> b](/c)").blocks.map(\.kind), [.fixed, .fixed])
        XCTAssertEqual(FormattedTextSource.read("See [a](${ROOT}/x.md)\n\nand [b](</x y>)").blocks.map(\.kind), [.fixed, .fixed], "The parser changes these addresses")

        // An input method writes bare letters first and says at the end that they are final.
        let page = Page("- one\n- two")
        for (old, new) in [("", "k"), ("k", "か"), ("か", "可")] {
            let range = NSRange(location: 0, length: (old as NSString).length)
            XCTAssertEqual(page.document.willChange(range, to: new, in: page.shown), .allow)
            page.shown.replaceCharacters(in: range, with: NSAttributedString(string: new))
        }
        _ = page.document.didChange(page.shown)
        XCTAssertEqual(page.source, "- 可one\n- two")
    }

    func testTypedSignsStayTheSignsThatAPersonTyped() {
        for typed in ["# a", "- a", "1. a", "> a", "| a", "a_b_c * d * `e`", "[a](b)", "<b>x</b> 2 < 3", "&lt; & R&D", "~~a~~ ~5", "---", "=", "\\", "    a"] {
            let page = Page("x\n\ny\n")
            page.replace("x", with: typed)
            let back = FormattedTextSource.read(page.source).blocks
            XCTAssertEqual(back.count, 2, typed)
            XCTAssertEqual(back.first?.kind, .paragraph, typed)
            XCTAssertEqual(back.first?.runs.map(\.text).joined(), typed.trimmingCharacters(in: .whitespaces), typed)
        }
    }

    func testRowsKeepTheirFormWhileAPersonTypes() {
        var page = Page("- a\n- b\n\nend\n")
        page.type("\n", after: "b"); page.type("new", at: page.caret)
        XCTAssertEqual(page.source, "- a\n- b\n- new\n\nend\n")
        page.type("\n", at: page.caret); page.type("\n", at: page.caret); page.type("Text", at: page.caret)
        XCTAssertEqual(page.source, "- a\n- b\n- new\n\nText\n\nend\n", "Return on an empty row ends the list")

        page = Page("- a\n- b")
        page.type("\n", at: .init(location: 0, length: 0)); page.type("first", at: .init(location: 0, length: 0))
        XCTAssertEqual(page.source, "- first\n- a\n- b")
        page.type("\n", after: "b"); page.type("last", at: page.caret)
        XCTAssertEqual(page.source, "- first\n- a\n- b\n- last")

        page = Page("1. a\n2. [x] b\n")
        page.type("\n", after: "b"); page.type("c", at: page.caret)
        XCTAssertEqual(page.source, "1. a\n2. [x] b\n3. [ ] c\n")

        page = Page("# Head\n\nText\n")
        page.type("\n", after: "Head"); page.type("New", at: page.caret)
        XCTAssertEqual(page.source, "# Head\n\nNew\n\nText\n")

        // Without its row above, the old space before "b" would make it a block of code.
        page = Page("10. a\n    - b\n")
        page.replace("a\n", with: "")
        XCTAssertEqual(page.source, "- b\n")
    }

    func testBoldAndListChangeOnlyWhatIsSelected() {
        let page = Page("one two\n\n- a_b\n")
        page.document.toggleBold(page.range("two"), in: page.shown)
        XCTAssertEqual(page.source, "one **two**\n\n- a_b\n")
        page.type("s and", after: "two")
        XCTAssertEqual(page.source, "one **twos and**\n\n- a_b\n", "New text takes the marks around it")
        page.document.toggleBold(page.caret, in: page.shown); page.type(" more", at: page.caret)
        XCTAssertEqual(page.source, "one **twos and** more\n\n- a_b\n")
        page.document.toggleList(page.range("one"), in: page.shown)
        XCTAssertEqual(page.source, "- one **twos and** more\n- a_b\n")
        for _ in 1...2 { page.document.toggleList(page.range("a_b"), in: page.shown) }
        XCTAssertEqual(page.source, "- one **twos and** more\n- a_b\n", "Two presses give the source back")

        let empty = Page("")
        empty.document.toggleList(empty.caret, in: empty.shown); empty.type("a", at: empty.caret); empty.type("\n", at: empty.caret); empty.type("b", at: empty.caret)
        XCTAssertEqual(empty.source, "- a\n- b")
    }

    func testATableStaysAndAHeaderOutlivesTheText() {
        XCTAssertEqual(FormattedTextSource.read("a | b\n--|--\n1 | 2").blocks.map(\.kind), [.fixed])
        let table = "| a |\n|---|\n| b |"
        let page = Page("x\n\n\(table)\n")
        XCTAssertEqual(page.document.willChange(page.range("| b"), to: "c", in: page.shown), .refuse)
        XCTAssertEqual(page.document.willChange(.init(location: 1, length: 1), to: "", in: page.shown), .refuse, "Text cannot join it")
        page.type("\n", after: "| b |"); page.type("after", at: page.caret)
        XCTAssertEqual(page.source, "x\n\n\(table)\n\nafter\n")

        let skill = Page("---\nname: demo\n---\n\nText\n")
        skill.replace("Text", with: "")
        XCTAssertEqual(skill.source, "---\nname: demo\n---\n\n")
        skill.type("New", at: skill.caret)
        XCTAssertEqual(skill.source, "---\nname: demo\n---\n\nNew\n")
    }

    #if canImport(UIKit)
    /// The system's own Undo stopped the app after these edits. A late text of the page moved the caret.
    func testUndoAfterAnInputMethodAndQuickTyping() {
        var source = "- one\n- two\n\n## Head\n", sent: [String] = []
        let view = FormattedTextView()
        let editor = FormattedTextEditor(source: .init(get: { source }, set: { source = $0; sent.append($0) }), label: "")
        let coordinator = editor.makeCoordinator()
        view.delegate = coordinator; coordinator.attach(view); coordinator.update(source)

        view.selectedRange = (view.text as NSString).range(of: "two\nHead")
        view.setMarkedText("か", selectedRange: .init(location: 1, length: 0)); view.insertText("可")
        XCTAssertEqual(source, "- one\n- 可\n", "The row keeps its form")
        view.undoManager?.undo(); XCTAssertEqual(source, "- one\n- two\n\n## Head\n")
        view.undoManager?.redo(); XCTAssertEqual(source, "- one\n- 可\n")

        sent = []
        for letter in "abc" { view.insertText(String(letter)) }
        coordinator.update(sent[0])
        XCTAssertEqual(view.text, "one\n可abc"); XCTAssertEqual(view.selectedRange.location, 8)
        coordinator.update(source); coordinator.update("New\n")
        XCTAssertEqual(view.text, "New", "A text from outside comes in"); XCTAssertEqual(view.undoManager?.canUndo, false)

        view.setMarkedText("か", selectedRange: .init(location: 1, length: 0))
        source = "Newer\n"; coordinator.update(source)
        XCTAssertEqual(source, "Newer\n", "Letters that are not final do not replace it"); XCTAssertEqual(view.text, "Newer")
        XCTAssertEqual(view.undoManager?.canUndo, false)
    }
    #endif
}

/// Stands in for the text view: letters arrive bare, as UIKit delivers them.
@MainActor private final class Page {
    let document: FormattedTextDocument, shown: NSMutableAttributedString
    private(set) var caret = NSRange(location: 0, length: 0)
    init(_ source: String) { document = .init(source); shown = document.shown() }
    var source: String { document.source(of: shown) }
    func range(_ text: String) -> NSRange { (shown.string as NSString).range(of: text) }
    func replace(_ text: String, with new: String) { type(new, at: range(text)) }
    func type(_ text: String, after place: String) { type(text, at: .init(location: NSMaxRange(range(place)), length: 0)) }
    func type(_ text: String, at range: NSRange) {
        switch document.willChange(range, to: text, in: shown) {
        case .refuse: XCTFail("Refused \(text)")
        case .leaveList: document.toggleList(range, in: shown)
        case .replace(let other): type(other, at: range)
        case .allow:
            shown.replaceCharacters(in: range, with: NSAttributedString(string: text))
            _ = document.didChange(shown)
            caret = .init(location: range.location + (text as NSString).length, length: 0)
        }
    }
}
