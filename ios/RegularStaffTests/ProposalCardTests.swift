import os
import WebKit
import ImageIO
import XCTest
@testable import RegularStaff

/// Risk: a card shows a part in the wrong place or loses one, a value of an agent becomes HTML in
/// a design, or a link in HTML opens the home. The web proves the same rules in
/// `web/tests/proposal-card.test.ts`, with the same cases.
final class ProposalCardTests: XCTestCase {
    private func card(_ design: String, edited: String = "null") throws -> ProposalCard {
        let source = """
        {"structure":[
          {"id":"call","kind":"choice","label":"Call","guidance":"","options":["Ship","Hold"]},
          {"id":"late_stops","kind":"number","label":"Late","guidance":""},
          {"id":"risk","kind":"anything","label":"Risk","guidance":"","optional":true},
          {"id":"tests","kind":"number","unit":"%","label":"Tests","guidance":""},
          {"id":"names","kind":"items","label":"Names","guidance":"","parts":[
            {"id":"name","kind":"text","label":"Name","guidance":""},
            {"id":"short_note","kind":"text","label":"Note","guidance":"","optional":true}]}],
         "design":\(design),"edited_at":\(edited),
         "values":{"call":"Hold","tests":"98","late_stops":"1200","names":[{"name":"<b>A</b>","short_note":"{{call}}"},{"name":"B"}]}}
        """
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        return try decoder.decode(ProposalCard.self, from: Data(source.utf8))
    }

    func testDrawsEachFilledPartOnceAndKeepsItsNames() throws {
        let card = try card(#"{"layout":["names",{"fold":"More","parts":["risk"]}]}"#, edited: "5")
        let names = CardRow.rows(card).map { row in
            switch row {
            case .part(let part): [part.part.id]
            case .facts(let facts): facts.map(\.part.id)
            case .columns, .fold: ["-"]
            }
        }
        XCTAssertEqual(names, [["names"], ["call", "late_stops", "tests"]])
        // The saved copy on the phone uses the same key strategies.
        let encoder = JSONEncoder(); encoder.keyEncodingStrategy = .convertToSnakeCase
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        XCTAssertEqual(try decoder.decode(ProposalCard.self, from: encoder.encode(card)), card)
        // A kind that this app does not know leaves the text, and the text to edit.
        let field = try decoder.decode(TicketFieldBody.self, from: Data(#"""
        {"ticket_id":"t_1","field":"brief","value":"A","revision":"1","editable_text":"=== a\nA",
         "card":{"structure":[{"id":"a","kind":"video","label":"A"}],"design":null,"values":{},"edited_at":null}}
        """#.utf8))
        XCTAssertNil(field.card); XCTAssertEqual(field.editableText, "=== a\nA")
    }

    func testFillsADesignWithTextOnly() throws {
        let design = #"{{#risk}}Risk {{risk}}{{/risk}}{{^risk}}No risk{{/risk}} {{late_stops}} {{tests}} <part name="call"></part><part name="risk"></part>"#
            + "{{#names}}[{{number}} {{name}}{{#short_note}}: {{short_note}}{{/short_note}}]{{/names}}"
        let filled = CardDesign(picture: { $0 }, part: { part, _ in "(\(part.id))" }).fill(design, card: try card("null"))
        XCTAssertEqual(filled, "No risk 1,200 98% (call)[1 &lt;b&gt;A&lt;/b&gt;: {{call}}][2 B]")
        XCTAssertEqual(CardMarkdownHTML.blocks("<i>x</i> **b** [f](/files/a b.html)\n- [it](/files/tickets/t_1/filed/s/a%20b.html)"),
                       "<p>&lt;i&gt;x&lt;/i&gt; <strong>b</strong> [f](/files/a b.html)</p><ul><li><a href=\"/files/tickets/t_1/filed/s/a%20b.html\">it</a></li></ul>")
    }

    /// Risk: a press on a picture of a drawn card opens another picture or none, or an upright picture is too small.
    func testADrawnCardNumbersItsPictures() async throws {
        let json = #"""
        {"structure":[{"id":"shots","kind":"images","label":"Shots"}],"design":{"html":"/files/d.html"},"edited_at":null,
         "values":{"shots":[{"address":"/files/a.png","caption":""},{"address":"/files/b.png","caption":"B"},{"address":"/files/a.png","caption":""}]}}
        """#
        let decoder = JSONDecoder(); decoder.keyDecodingStrategy = .convertFromSnakeCase
        let card = try decoder.decode(ProposalCard.self, from: Data(json.utf8))
        XCTAssertEqual(card.pictures.map(\.name), ["Shots", "B", "Shots"])
        func png(_ width: Int, _ height: Int) throws -> Data {
            let context = try XCTUnwrap(CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue))
            let data = NSMutableData()
            let file = try XCTUnwrap(CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil))
            CGImageDestinationAddImage(file, try XCTUnwrap(context.makeImage()), nil)
            XCTAssertTrue(CGImageDestinationFinalize(file))
            return data as Data
        }
        let wide = try png(40, 20), upright = try png(20, 40)
        let files = CardFiles(html: { _ in FiledHTML(text: #"{{#shots}}<img src="{{file}}"><i style="background:url({{file}})"></i>{{/shots}}<part name="shots"></part>"#, isClosed: false) },
                              picture: { $0 == "/files/a.png" ? wide : upright })
        let html = try await CardDesignSource(card: card, page: SealedPage(baseCSS: "", script: ""), cardCSS: "").read("/files/d.html", theme: .init(isDark: false, colors: [:]), files: files).text
        let numbers = html.matches(of: /<img data-regular-staff-picture="(\d)" data-panels-picture="\d" src="data:image\/png;base64,([^"]+)"/).map { ($0.output.1, String($0.output.2)) }
        XCTAssertEqual(numbers.map(\.0), ["0", "1", "0", "0", "1", "0"])
        XCTAssertEqual(numbers.map(\.1), numbers.map { ($0.0 == "0" ? wide : upright).base64EncodedString() })
        XCTAssertEqual(html.matches(of: /max-height: (\d+)px/).map(\.output.1), ["160", "240", "160"])
        XCTAssertFalse(html.contains("staff-picture-"))
        XCTAssertEqual(SealedPage.Message(["kind": "picture", "at": 1]), .picture(1))
    }

    func testARealPressOpensWebLinksWithoutChangingWhatThePageCanLoad() {
        let home = URL(string: "https://home.test")!, site = "https://example.com/a"
        let whole = "https://home.test/files/tickets/t_1/artifacts/a.html"
        func press(_ url: String, direct: Bool) -> SealedPage.Message? {
            SealedPage.Message(["kind": "link", "whole": url, "direct": direct])
        }
        for address in [site, whole, "https://home.test:8443/", "https://home.test/#/review", "http://home.test/"] {
            XCTAssertEqual(press(address, direct: true), .link(URL(string: address)!))
            XCTAssertNil(press(address, direct: false))
        }
        for address in ["javascript:alert(1)", "data:text/html,x", "panels://x"] {
            XCTAssertNil(press(address, direct: true))
        }
        func loads(_ address: String, main: Bool) -> Bool { SealedPage.mayLoad(URL(string: address), inMainFrame: main, home: home) }
        XCTAssertEqual(["about:blank", site, whole].map { loads($0, main: true) }, [true, false, false])
        XCTAssertEqual(["about:srcdoc", "about:srcdoc#two", site, whole, "https://home.test.:1/", "http://example.com", "file:///etc/hosts"].map { loads($0, main: false) },
                       [true, true, true, false, false, false, false])
    }

    /// A held press can outlast a timer. Only the latest height counts when the finger lifts.
    @MainActor func testCardKeepsItsPlaceUntilRelease() {
        let frame = SealedFrame(page: SealedPage(baseCSS: "", script: ""), home: URL(string: "https://home.test")!)
        frame.hear(.height(260))
        frame.touch(true)
        frame.hear(.height(120))
        frame.hear(.height(170))
        XCTAssertEqual(frame.placeHeight, 260)
        frame.touch(false)
        XCTAssertEqual(frame.placeHeight, 170)
        frame.hear(.height(100))
        XCTAssertEqual(frame.placeHeight, 100)
    }

    /// Risk: HTML of an agent presses a button that its page did not save, or one with other words.
    func testAPressInHTMLNeedsTheSavedNameAndWords() {
        func press(_ name: Any, _ words: String) -> String? {
            guard case .act(let act) = SealedPage.Message(["kind": "act", "act": name, "words": words, "direct": true, "left": 1.0, "top": 2.0, "width": 3.0, "height": 4.0]) else { return nil }
            return SavedButton.pressed(act, in: [SavedButton(.object(["name": .string("reddit"), "label": .string("Reddit replies…")]))])?.name
        }
        XCTAssertEqual(press("reddit", "9:00\n Reddit  REPLIES"), "reddit")
        XCTAssertEqual([press("reddit", "Show more"), press("reddit", ""), press("delete", "Reddit replies"), press(1, "Reddit replies")], [nil, nil, nil, nil])
    }

    @MainActor func testHTMLEndsWithItsCard() async throws {
        weak var web: WKWebView?
        weak var gone: SealedFrame?
        do {
            let frame = SealedFrame(page: SealedPage(baseCSS: "", script: ""), home: URL(string: "https://home.test")!)
            let run = Task { try? await frame.run(title: "Test", holds: .part, theme: .init(isDark: false, colors: [:])) { .init(text: "<p>One</p>") } }
            for _ in 0..<200 where frame.webView == nil { try await Task.sleep(for: .milliseconds(25)) }
            web = frame.webView; gone = frame
            XCTAssertNotNil(web)
            run.cancel()
            await run.value
        }
        for _ in 0..<100 where web != nil || gone != nil { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertNil(web); XCTAssertNil(gone)
    }

    /// A change in the shared CSS can leave an iPhone label without a color or override a whole page.
    func testHTMLThemesResolveTheWebColorsAndKeepPartStylesOffWholePages() throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        func read(_ path: String) throws -> String { try String(contentsOf: root.appending(path: path), encoding: .utf8) }
        let folder = "web/src/lib/proposalCard/"
        let names = try JSONDecoder().decode([String: String].self, from: Data(read(folder + "frameNames.json").utf8))
        let parts = try read(folder + "fold.css") + read(folder + "frameParts.css")
        let themes = try SealedPage.Theme.read(tokens: read("assets/tokens.css"), names: names, parts: parts)
        for theme in [themes.light, themes.dark] {
            XCTAssertEqual(Set(theme.colors.keys), Set(names.keys))
            let css = theme.css()
            XCTAssertFalse(css.contains(":;"))
            XCTAssertTrue(css.contains("--button-primary-fill:"))
            let whole = theme.css(wholePage: true)
            XCTAssertTrue(whole.contains("--on-strong:"))
            XCTAssertTrue(whole.contains("--field:"))
            XCTAssertFalse(whole.contains("--button-primary-fill:"))
        }
        XCTAssertNotEqual(themes.light.colors["on-strong"], themes.dark.colors["on-strong"])
    }

    /// A quick refusal unlocks the form and repeats the selection while the original tap is still recent.
    @MainActor func testOneAnswerPerDirectPress() throws {
        let scope = AnswersScope(server: "https://home.test", owner: .manager(UUID().uuidString))
        defer { KeptAnswers.shared.forget(scope) }
        let frame = SealedFrame(page: SealedPage(baseCSS: "", script: ""), home: URL(string: scope.server)!, address: "pick")
        frame.answersScope = scope
        func select(_ value: String) throws {
            frame.hear(.answers(try XCTUnwrap(PageAnswers.Message(["title": "", "form": 1, "hidden": [String](),
                "fields": [["Flavor", [value]]], "initial": [[Any]]()]))))
        }
        func tap(_ value: String, age: Double = 0) {
            frame.hear(.press(.init(name: "Flavor", value: value, words: value), age: age))
        }
        var replies: [String] = []
        frame.onAnswers = { [weak frame] in
            if let text = frame?.takePressedAnswer(named: "") { replies.append(text) }
        }
        tap("Mint")
        try select("Mint")
        try select("Mint")
        try select("Mint")
        XCTAssertEqual(replies, ["Answers:\n- Flavor: Mint"])
        try select("Berry")
        tap("Mint")
        tap("Berry", age: 1000)
        XCTAssertEqual(replies.count, 1)
        tap("Berry")
        XCTAssertEqual(replies, ["Answers:\n- Flavor: Mint", "Answers:\n- Flavor: Berry"])
        tap("Berry")
        XCTAssertEqual(replies.count, 2, "A new press needs a new selection")
    }

    /// Risk: what the User chose in the HTML of a card does not reach the app, or is gone when the card opens again.
    @MainActor func testKeepsTheAnswersInHTML() async throws {
        let scope = AnswersScope(server: "https://home.test", owner: .manager(UUID().uuidString))
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let ours = try ["web/src/lib/proposalCard/insideFrame.js", "assets/htmlAnswers.js"].map { try String(contentsOf: root.appending(path: $0), encoding: .utf8) }.joined()
        func open(_ asks: String, dictate: Bool = false, until text: String) async throws {
            let frame = SealedFrame(page: SealedPage(baseCSS: "", script: ours), home: URL(string: "https://home.test")!)
            frame.answersScope = scope; frame.answersName = "Page"
            var loaded = false
            frame.onAnswers = { loaded = true }
            let html = """
            <form data-answers><button name="Layout" aria-pressed="true">\(asks)</button><input name="Note" value="Default"></form>
            <script>addEventListener("load", () => document.querySelector("button").click())</script>
            """
            let run = Task { try? await frame.run(title: "Test", holds: .part, theme: .init(isDark: false, colors: [:])) { .init(text: html) } }
            defer { run.cancel() }
            for _ in 0..<200 where !loaded { try await Task.sleep(for: .milliseconds(25)) }
            XCTAssertTrue(loaded)
            if dictate {
                XCTAssertEqual(KeptAnswers.shared.summary(scope).count, 0)
                frame.sendVoice(["voiceEnabled": true])
                frame.sendVoice(["field": 1, "words": "More space"])
            }
            for _ in 0..<200 where KeptAnswers.shared.summary(scope).text != text { try await Task.sleep(for: .milliseconds(25)) }
            XCTAssertEqual(KeptAnswers.shared.summary(scope).text, text)
        }
        let note = "Answers in “Page”:\n- Note: More space"
        try await open("Cards", dictate: true, until: note)
        try await open("Cards", until: note)
        try await open("Rows", until: "")
        // A live page in a chat takes one answer, from any device. It shows the answer, and it takes another when the home gives it back.
        let link = try XCTUnwrap(ConversationFileLink(URL(string: "https://home.test/api/conversation/conversations/c/files/page_7_0")!, baseURL: URL(string: "https://home.test")!, label: "Pick.html").flatMap(MessagePageLink.init))
        let status = #"{"authority":"current","turn_running":false,"rest":{"latest_happened":null,"latest_tool":null,"permission_title_excerpt":null,"plan_progress":{"current_text_excerpt":null}},"answered_pages":["8:0"]}"#
        let pages = ChatPages()
        pages.read(try APIClient.decoder().decode(ConversationStatus.self, from: Data(status.utf8)))
        XCTAssertEqual(pages.answered, ["8:0"])
        let page = pages.page(link, home: URL(string: "https://home.test")!, in: SealedPage(baseCSS: "", script: ours))
        let frame = page.frame
        frame.answersScope = page.scope; frame.answersName = "Pick"
        frame.lockedAnswers = [.init(name: "Size", values: ["L"])]
        let html = "<form data-answers><button name=\"Size\" value=\"S\">Small</button><button name=\"Size\" value=\"L\">Large</button></form>"
        func run() -> Task<Void, Never> { Task { try? await frame.run(title: "Test", holds: .page, theme: .init(isDark: false, colors: [:])) { .init(text: html) } } }
        await run().value
        XCTAssertNil(frame.webView, "A page far from the screen does not start")
        page.place = .onScreen
        let first = run()
        for _ in 0..<200 where !frame.isShown || frame.answersKind == nil { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertEqual(frame.answersKind, .press)
        XCTAssertEqual(KeptAnswers.shared.summary(page.scope).count, 0, "A locked page keeps no answer of its own")
        frame.lockedAnswers = nil
        for _ in 0..<200 where KeptAnswers.shared.summary(page.scope).text.isEmpty { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertEqual(KeptAnswers.shared.summary(page.scope).text, "Answers in “Pick”:\n- Size: L")
        let web = frame.webView, height = frame.placeHeight
        page.place = .near
        await first.value
        XCTAssertTrue(frame.webView === web && web?.superview == nil, "It keeps its state out of the window")
        frame.close()
        XCTAssertNil(frame.webView); XCTAssertEqual(frame.placeHeight, height)
        // A press sends only what its button shows.
        let said = try XCTUnwrap(KeptAnswers.shared.answers(page.scope, page: link.address))
        XCTAssertEqual(said.text(after: .init(name: "Size", value: "L", words: "Large"), named: "Pick"), "Answers in “Pick”:\n- Size: Large (L)")
        XCTAssertEqual(said.text(after: .init(name: "Size", value: "L", words: "l"), named: ""), "Answers:\n- Size: L")
        XCTAssertNil(said.text(after: .init(name: "Size", value: "S", words: "Small"), named: "Pick"))
        KeptAnswers.shared.forget(page.scope)

        // A transcript belongs to the third box. Only a separate press can offer the answers.
        let film = SealedFrame(page: SealedPage(baseCSS: "", script: ours), home: URL(string: "https://home.test")!)
        film.answersScope = scope; film.onAnswers = {}
        let boxes = (1...15).map { "<input name='Idea \($0)'>" }.joined()
        let filmRun = Task { try? await film.run(title: "Film", holds: .page, theme: .init(isDark: false, colors: [:])) {
            .init(text: "<form data-answers>\(boxes)<button>Review answers</button></form>")
        } }
        defer { filmRun.cancel(); KeptAnswers.shared.forget(scope) }
        func notes() -> [PageAnswers.Field] { KeptAnswers.shared.answers(scope, page: "design")?.fields ?? [] }
        for _ in 0..<200 where notes().count != 15 { try await Task.sleep(for: .milliseconds(25)) }
        film.sendVoice(["voiceEnabled": true])
        film.sendVoice(["field": 3, "words": "Open with the screen."])
        for _ in 0..<200 where !notes().contains(where: { $0.values == ["Open with the screen."] }) {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(notes().filter { $0.values.contains("Open with the screen.") }, [.init(name: "Idea 3", values: ["Open with the screen."])])
        XCTAssertFalse(film.offersForm)

        // The page cannot answer its five questions or offer the draft by itself.
        let home = URL(string: "https://home.test")!
        let steps = ChatPages()
        let final = steps.page(link, home: home, in: SealedPage(baseCSS: "", script: ours))
        final.answersTo = (.chief, APIClient(baseURL: home))
        final.frame.answersScope = final.scope
        final.place = .onScreen
        let question = """
        <form data-answers><button>Review answers</button></form>
        <script>
        addEventListener("message", event => {
          if (event.source !== parent || event.data?.regularStaff !== "fill") return;
          const form = document.querySelector("form");
          for (let i = 1; i <= 5; i++) {
            const field = document.createElement("input");
            field.type = "hidden"; field.name = "Reply " + i; field.value = "Keep";
            form.append(field);
          }
          form.querySelector("button").click();
          form.requestSubmit(form.querySelector("button"));
          parent.postMessage({kind: "review", review: true}, "*");
        });
        </script>
        """
        let last = Task { try? await final.frame.run(title: "Replies", holds: .page, theme: .init(isDark: false, colors: [:])) { .init(text: question) } }
        defer { last.cancel(); KeptAnswers.shared.forget(final.scope) }
        for _ in 0..<200 where final.frame.answersKind == nil || KeptAnswers.shared.answers(final.scope, page: link.address)?.fields.count != 5 {
            try await Task.sleep(for: .milliseconds(25))
        }
        XCTAssertEqual(KeptAnswers.shared.summary(final.scope).count, 0)
        // The form sends the five edits before the User asks to review them.
        let edited = try XCTUnwrap(PageAnswers.Message([
            "title": "Replies", "fields": (1...5).map { ["Reply \($0)", ["Keep"]] as [Any] },
            "initial": [[Any]](), "form": 1, "hidden": [String]()
        ]))
        final.frame.hear(.answers(edited))
        XCTAssertEqual(final.frame.answersKind, .review)
        XCTAssertFalse(final.frame.offersForm)
        XCTAssertEqual(steps.replyRequest, 0)
        let chat = AnswersScope(server: final.scope.server, owner: .chief, conversationID: link.file.conversation)
        func reply() -> ReplyAnswers { steps.reply(in: chat, conversationID: link.file.conversation) }
        XCTAssertTrue(reply().tiles.isEmpty)
        final.frame.hear(.review)
        XCTAssertTrue(final.frame.offersForm)
        XCTAssertEqual(steps.replyRequest, 1)
        XCTAssertEqual(reply().pages.first?.fields.count, 5)
        reply().tiles.first?.remove()
        XCTAssertTrue(reply().tiles.isEmpty)
        final.frame.hear(.review)
        XCTAssertEqual(reply().pages.count, 1)
        final.frame.hear(.interaction(edited: true))
        XCTAssertFalse(final.frame.offersForm)
        final.frame.lockedAnswers = []
        final.frame.hear(.review)
        XCTAssertFalse(final.frame.offersForm)
        XCTAssertEqual(steps.replyRequest, 2)
    }

    /// Risk: a script of an agent that asks first runs on the phone, or its form does not reach the agent.
    @MainActor func testAClosedPageShowsItsFormAndRunsNoScriptOfItsWriter() async throws {
        let root = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        func read(_ path: String) throws -> String { try String(contentsOf: root.appending(path: path), encoding: .utf8) }
        let sealed = try SealedPage(baseCSS: "", script: read("web/src/lib/proposalCard/insideFrame.js") + read("assets/htmlAnswers.js"),
                                    saysLeftOut: read("server/files/closed_page/says_left_out.js"), withoutScripts: read("server/files/closed_page/without_scripts.js"))
        let home = URL(string: "https://home.test")!
        let link = try XCTUnwrap(ConversationFileLink(URL(string: "https://home.test/api/conversation/conversations/c/files/page_8_0")!, baseURL: home, label: "Pick.html").flatMap(MessagePageLink.init))
        let page = ChatPages().page(link, home: home, in: sealed)
        let frame = page.frame
        frame.answersScope = page.scope; frame.answersName = "Pick"
        page.place = .onScreen
        // The writer tries each way to press the button and to add a second one.
        let html = "<form data-answers><button name=\"Size\" value=\"S\" onfocus=\"this.click()\" autofocus>Small</button></form>"
            + "<img src=\"data:x\" onerror=\"document.querySelector('button').click()\"><script>document.querySelector('button').name = 'Other'</script>"
            + "<iframe srcdoc=\"<script>parent.document.querySelector('button').click()</script>\"></iframe>"
        let run = Task { try? await frame.run(title: "Test", holds: .page, theme: .init(isDark: false, colors: [:])) { .init(text: html, isClosed: true) } }
        defer { run.cancel(); KeptAnswers.shared.forget(page.scope) }
        for _ in 0..<200 where !frame.isShown || frame.answersKind == nil || frame.leftOut == nil { try await Task.sleep(for: .milliseconds(25)) }
        try await Task.sleep(for: .milliseconds(300))
        XCTAssertEqual(KeptAnswers.shared.answers(page.scope, page: link.address)?.fields, [.init(name: "Size", values: [])])
        XCTAssertEqual(frame.answersKind, .form, "One press alone sends nothing")
        XCTAssertEqual(frame.leftOut, .scripts)
        // Another site opens only after the person saw its address.
        XCTAssertFalse(SealedPage.mayLoad(URL(string: "https://example.com")!, inMainFrame: false, home: home, isClosed: true))
    }

    /// Risk: a large page delays the small ones, two of a proposal load at once, the third page of a chat waits for the others, or a page that leaves the screen stops the rest.
    @MainActor func testPagesLoadInTurnSmallOnesFirst() async throws {
        let queue = LiveHTMLQueue()
        var order: [Int] = []
        var held: LiveHTMLQueue.Turn? = try await queue.turn(size: 1)
        let pages = [30, 10, 20].map { size in
            Task { @MainActor in
                let turn = try await queue.turn(size: size)
                order.append(size)
                defer { withExtendedLifetime(turn) {} }
                try await Task.sleep(for: .milliseconds(120))
                order.append(-size)
            }
        }
        let gone = Task { _ = try await queue.turn(size: 0) }
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(order, []); XCTAssertNotNil(held)
        gone.cancel(); held = nil
        for page in pages { try await page.value }
        XCTAssertEqual(order, [10, -10, 20, -20, 30, -30])
        // A chat loads three at once, and the fourth waits.
        var turns: [LiveHTMLQueue.Turn] = []
        for size in 1...3 { turns.append(try await queue.turn(size: size, atOnce: 3)) }
        let fourth = Task { @MainActor in _ = try await queue.turn(size: 1, atOnce: 3); order = [] }
        try await Task.sleep(for: .milliseconds(150))
        XCTAssertEqual(order.count, 6); turns.removeLast()
        try await fourth.value
        XCTAssertEqual(order, [])
    }

    /// Risk: a card shows half of its HTML, or shows nothing in a loss although the phone read it.
    func testReadsHTMLInPiecesOnceAndKeepsIt() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, CardFileStub.self]
        let session = URLSession(configuration: configuration)
        defer { session.invalidateAndCancel() }
        let api = APIClient(baseURL: URL(string: "https://card-\(UUID().uuidString.lowercased()).invalid")!, session: session)
        let files = api.cardFiles, server = LocalStore.server(api.baseURL)
        let address = "/files/tickets/t_1/filed/s/a%20b.html"
        async let shown = files.html(address)
        async let early = files.html(address)
        let both = try await [shown, early], again = try await files.html(address)
        XCTAssertEqual(both + [again], Array(repeating: FiledHTML(text: "<p>é</p>", access: "1"), count: 3))
        XCTAssertEqual(CardFileStub.asked.withLock { $0 }, ["0", "4", "8"].map { "\(address)?page_films=1&regular_staff_file_part=\($0)&panels_file_part=\($0)" })
        do { _ = try await files.html("//example.com/files/a.html"); XCTFail("A card names only files of its home") } catch {}
        // The program of its agent asks first now. The kept HTML is closed, also before the home can say so.
        func modes(_ version: String, asks: Bool) async { await PageAccess.shared.hear(.init(asksFirst: asks, version: version), server: server) }
        CardFileStub.home.withLock { $0 = .away }
        await modes("2", asks: true)
        let away = try await files.html(address)
        XCTAssertEqual(away, FiledHTML(text: "<p>é</p>", isClosed: true, access: "1"))
        CardFileStub.home.withLock { $0 = .closes }
        let closed = try await files.html(address)
        XCTAssertEqual(closed, FiledHTML(text: "<p>é</p>", isClosed: true, access: "2"))
        CardFileStub.home.withLock { $0 = .away }
        let kept = try await files.html(address)
        XCTAssertEqual(kept, closed)
        CardFileStub.home.withLock { $0 = .opens }
        await modes("3", asks: false)
        let open = try await files.html(address)
        XCTAssertEqual(open, FiledHTML(text: "<p>é</p>", access: "3"))
    }
}

private final class CardFileStub: URLProtocol, @unchecked Sendable {
    static let asked = OSAllocatedUnfairLock(initialState: [String]())
    enum Home { case opens, closes, away }
    static let home = OSAllocatedUnfairLock(initialState: Home.opens)
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let url = request.url!
        let home = Self.home.withLock { $0 }
        if home == .away { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return }
        var answer = url.path == AgentsAskFirst.resource.key ? #"{"asks_first":false,"version":"1"}"# : "{}"
        if url.path.hasPrefix("/files/") {
            Self.asked.withLock { $0.append(url.absoluteString.components(separatedBy: ".invalid")[1]) }
            let all = Data("<p>é</p>".utf8), from = Int(URLComponents(url: url, resolvingAgainstBaseURL: false)!.queryItems!.first { $0.name == "regular_staff_file_part" }!.value!)!
            // The first piece ends inside the letter.
            answer = #"{"base64":"\#(all[from..<min(from + 4, all.count)].base64EncodedString())","size":\#(all.count),"version":"1"\#(home == .closes ? #","closed":true"# : "")}"#
        }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: nil)!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(answer.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
