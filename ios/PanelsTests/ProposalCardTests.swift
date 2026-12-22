import WebKit
import XCTest
@testable import Panels

/// Risk: a card shows a part in the wrong place or loses one, a value of an agent becomes HTML in
/// a design, or a link in HTML opens the home. The web proves the same rules in
/// `web/tests/proposal-card.test.ts`, with the same cases. HTML can also run on after its card is gone.
final class ProposalCardTests: XCTestCase {
    private func card(_ design: String, edited: String = "null") throws -> ProposalCard {
        let source = """
        {"structure":[
          {"id":"call","kind":"choice","label":"Call","guidance":"","options":["Ship","Hold"]},
          {"id":"late_stops","kind":"number","label":"Late","guidance":""},
          {"id":"risk","kind":"text","label":"Risk","guidance":"","optional":true},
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
        XCTAssertThrowsError(try decoder.decode(ProposalPart.self, from: Data(#"{"id":"a","kind":"video","label":"A"}"#.utf8)))
    }

    func testFillsADesignWithTextOnly() throws {
        let design = #"{{#risk}}Risk {{risk}}{{/risk}}{{^risk}}No risk{{/risk}} {{late_stops}} {{tests}} <part name="call"></part><part name="risk"></part>"#
            + "{{#names}}[{{number}} {{name}}{{#short_note}}: {{short_note}}{{/short_note}}]{{/names}}"
        let filled = CardDesign(picture: { $0 }, part: { part, _ in "(\(part.id))" }).fill(design, card: try card("null"))
        XCTAssertEqual(filled, "No risk 1,200 98% (call)[1 &lt;b&gt;A&lt;/b&gt;: {{call}}][2 B]")
        XCTAssertEqual(CardMarkdownHTML.blocks("<i>x</i> **b** [f](/files/a b.html)\n- [it](/files/tickets/t_1/filed/s/a%20b.html)"),
                       "<p>&lt;i&gt;x&lt;/i&gt; <strong>b</strong> [f](/files/a b.html)</p><ul><li><a href=\"/files/tickets/t_1/filed/s/a%20b.html\">it</a></li></ul>")
    }

    func testOpensOnlyTheLinksThatItMay() {
        let home = URL(string: "https://panels.test")!, file = "/files/tickets/t_1/artifacts/a.html", site = "https://example.com/a"
        // Each address as it is written, and as the web engine reads it from the home.
        let refused = [
            "/files/tickets/t_2/artifacts/a.html": "https://panels.test/files/tickets/t_2/artifacts/a.html",
            "//panels.test/": "https://panels.test/", "javascript:alert(1)": "javascript:alert(1)",
            "http://panels.test/#/review": "http://panels.test/#/review", "https://panels.test:8443/": "https://panels.test:8443/",
            "https://panels.test./#/review": "https://panels.test./#/review", "https://PANELS.test.:1/api/x": "https://panels.test.:1/api/x",
            "data:text/html,x": "data:text/html,x", "panels://x": "panels://x", "/files/../#/review": "https://panels.test/#/review",
            "/api/tickets/t_1": "https://panels.test/api/tickets/t_1",
        ]
        func open(_ written: String, _ whole: String, _ files: Set<String>, inPart: Bool = false) -> String? {
            SealedPage.target(of: .init(written: written, whole: URL(string: whole)!, inPart: inPart), home: home, files: files)?.absoluteString
        }
        let named = Set(refused.keys).subtracting(["/files/tickets/t_2/artifacts/a.html"]).union([file, site])
        for files in [[], named] {
            XCTAssertEqual(open(site, site, files), site)
            for (written, whole) in refused { XCTAssertNil(open(written, whole, files), written) }
        }
        let whole = "https://panels.test" + file
        XCTAssertNil(open(file, whole, []))
        XCTAssertEqual(open(file, whole, named), whole)
        XCTAssertNil(open(file, whole, named, inPart: true))
        // A file opens at the home itself, on whatever port the card wrote.
        let odd = "https://panels.test.:8443\(file)?v=1#x"
        XCTAssertEqual(open(odd, odd, [odd]), whole + "?v=1#x")
        // The web view loads the first page, and other sites only inside a frame.
        func loads(_ address: String, main: Bool) -> Bool { SealedPage.mayLoad(URL(string: address), inMainFrame: main, home: home) }
        XCTAssertEqual(["about:blank", site, whole].map { loads($0, main: true) }, [true, false, false])
        XCTAssertEqual(["about:srcdoc", "about:srcdoc#two", site, whole, "https://panels.test.:1/", "http://example.com", "file:///etc/hosts"].map { loads($0, main: false) },
                       [true, true, true, false, false, false, false])
    }

    @MainActor func testHTMLEndsWithItsCard() async throws {
        weak var web: WKWebView?
        weak var gone: SealedFrame?
        do {
            let frame = SealedFrame(page: SealedPage(baseCSS: "", script: ""), home: URL(string: "https://panels.test")!)
            let run = Task { try? await frame.run(title: "Test", holds: .part, theme: .init(isDark: false, colors: [:])) { "<p>One</p>" } }
            for _ in 0..<200 where frame.webView == nil { try await Task.sleep(for: .milliseconds(25)) }
            web = frame.webView; gone = frame
            XCTAssertNotNil(web)
            run.cancel()
            await run.value
        }
        for _ in 0..<100 where web != nil || gone != nil { try await Task.sleep(for: .milliseconds(25)) }
        XCTAssertNil(web); XCTAssertNil(gone)
    }
}
