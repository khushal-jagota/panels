import XCTest
import SwiftUI
@testable import RegularStaff

final class ArtifactLogicTests: XCTestCase {
    private let base = URL(string: "https://home.example")!

    // Risk: the image line of a page in a message is a name that opens nothing.
    func testAnImageLineOfAPageOpensThePageInAMessage() throws {
        let path = "/files/tickets/t_abcd2345/artifacts/page.html"
        let document = ArtifactMarkdownDocument(source: "See ![The page](\(path)).", baseURL: base)
        let link = try XCTUnwrap(document.inline.values.flatMap { $0.runs.compactMap(\.link) }.first)
        XCTAssertEqual(link.absoluteString, base.absoluteString + path)
    }

    func testInlineFileLinkResolvesAgainstHomeBeforeDeliveryToTheViewer() throws {
        let path = "/files/managers/m_demo/artifacts/setup.html"
        let value = InlineMarkdown.render("See [Setup and devices](\(path)).", baseURL: base)
        XCTAssertEqual(String(value.characters), "See Setup and devices.")
        let url = try XCTUnwrap(value.runs.compactMap(\.link).first)
        XCTAssertEqual(url.absoluteString, base.absoluteString + path)
        let dock = ArtifactDock.reviewProposal(itemID: "proposal")
        XCTAssertEqual(AppRoute.proseLink(url, baseURL: base, dock: dock),
                       .artifact(owner: .init(kind: .manager, id: "m_demo"), path: "artifacts/setup.html",
                                 title: "setup.html", dock: dock))
    }

    func testBriefPreviewKeepsOnlyTheLabelOfALinkWithParentheses() {
        let preview = ConversationItemPresentation.oneLine("Read [the **plan**](/files/a_(1).md)\nnext.")
        XCTAssertEqual(preview, "Read the plan next.")
    }

    func testProseRoutesLegacyAndCanonicalManagerLinksWithEitherID() throws {
        for id in ["si_saved", "m_replacement"] {
            for address in ["#/workspace/item/\(id)", "/#/workspace/manager/\(id)",
                            "\(base)/#/workspace/item/\(id)", "\(base)/#/workspace/manager/\(id)"] {
                let url = try XCTUnwrap(URL(string: address))
                XCTAssertEqual(AppRoute.proseLink(url, baseURL: base, dock: .conversation(.ticket("t_source"))), .orchestrator(id), address)
            }
        }
    }

    func testProseRoutesTicketChiefAndReviewLinks() throws {
        func plan(_ owner: ArtifactOwner) -> AppRoute {
            .artifact(owner: owner, path: "artifacts/plan.md", title: "plan.md", dock: .conversation(.chief))
        }
        let links: [(String, AppRoute)] = [
            ("/#/workspace/t_linked", .ticket("t_linked")),
            ("\(base)/#/workspace/chief-of-staff", .chief),
            ("#/agents/chief-of-staff", .chief),
            ("/#/review", .review),
            ("\(base)/#/review?ticket=t_linked", .ticket("t_linked")),
            ("/#/workspace/manager/m_9/t_linked", .ticket("t_linked")),
            ("#/workspace/item/m_9/t_linked", .ticket("t_linked")),
            ("\(base)/#/workspace/t_linked?source=ticket&ticket=t_linked&path=artifacts%2Fplan.md", plan(.init(kind: .ticket, id: "t_linked"))),
            ("/#/workspace/manager/m_9/t_linked?conversation=c_1&source=ticket&ticket=t_linked&path=artifacts%2Fplan.md", plan(.init(kind: .ticket, id: "t_linked"))),
            ("/#/workspace/chief-of-staff?source=chief&path=artifacts%2Fplan.md", plan(.chief)),
            ("/#/workspace/t_linked?source=ticket&ticket=t_other&path=artifacts%2Fplan.md", .ticket("t_linked")),
            ("/#/workspace/t_linked?source=ticket&ticket=t_linked&path=..%2Fplan.md", .ticket("t_linked")),
            ("/#/workspace/t_linked?path=artifacts%2Fplan.md", .ticket("t_linked")),
            ("/#/workspace/manager/m_9/t_linked?conversation=c_1&view=tickets", .ticket("t_linked")),
            ("/#/workspace/manager/m_9?conversation=c_1", .orchestrator("m_9")),
            ("/#/workspace/chief-of-staff?conversation=c_1", .chief),
            ("/#/settings/usage", .settings),
        ]
        for (address, expected) in links {
            let url = try XCTUnwrap(URL(string: address))
            XCTAssertEqual(AppRoute.proseLink(url, baseURL: base, dock: .conversation(.chief)), expected, address)
        }
    }

    func testProseKeepsArtifactOwnerAndDockAndHandsOtherLinksToTheSystem() throws {
        let owner = ConversationOwner.manager("m_source")
        let artifact = try XCTUnwrap(URL(string: "/files/tickets/t_other/artifacts/proof.html"))
        XCTAssertEqual(AppRoute.proseLink(artifact, baseURL: base, dock: .conversation(owner)),
                       .artifact(owner: .init(kind: .ticket, id: "t_other"), path: "artifacts/proof.html",
                                 title: "proof.html", dock: .conversation(owner)))

        for address in ["https://other.example/#/workspace/item/si_saved",
                        "https://other.example/files/tickets/t_other/artifacts/proof.html",
                        "https://home.example:8443/#/review", "mailto:a@example.com",
                        "/#/workspace/manager/a%2Fb", "/#/workspace/manager/m_9/t_a/extra"] {
            let external = try XCTUnwrap(URL(string: address))
            XCTAssertNil(AppRoute.proseLink(external, baseURL: base, dock: .conversation(owner)), address)
        }
    }

    func testCatalogLinkKeepsActualOwnerAndEncodesFileNamesOnce() throws {
        let entry = ArtifactEntry(key: "linked", path: "artifacts/Plan #1.html", label: "Plan", kind: "html", href: "/files/managers/si_other/artifacts/Plan%20%231.html", directory: nil, childCount: 0)
        let target = try XCTUnwrap(ArtifactTarget.from(entry: entry, owner: .init(kind: .ticket, id: "t_catalog"), baseURL: base))
        XCTAssertEqual(target.owner, .init(kind: .manager, id: "si_other"))
        XCTAssertEqual(target.path, "artifacts/Plan #1.html")
        let copied = try XCTUnwrap(ArtifactTarget.from(target.previewURL(baseURL: base), baseURL: base))
        XCTAssertEqual(copied.owner, target.owner)
        XCTAssertEqual(copied.path, target.path)
        XCTAssertEqual(try APIClient(baseURL: base).artifactURL(target).absoluteString, "https://home.example/files/managers/si_other/artifacts/Plan%20%231.html")
        let preview = URL(string: "https://home.example/#/preview?source=ticket&ticket=t_linked&path=artifacts%2FPlan%20%231.md")!
        let previewTarget = try XCTUnwrap(ArtifactTarget.from(preview, baseURL: base))
        XCTAssertEqual(previewTarget.owner.id, "t_linked")
        XCTAssertEqual(previewTarget.path, "artifacts/Plan #1.md")
        XCTAssertNil(ArtifactTarget.from(URL(string: "https://elsewhere.example/files/tickets/t_a/file.md")!, baseURL: base))
        XCTAssertEqual(ArtifactTarget.from(URL(string: "https://HOME.example:443/files/tickets/t_a/file.md")!, baseURL: base)?.path, "file.md")
        XCTAssertNil(ArtifactTarget.from(URL(string: "https://home.example:8443/files/tickets/t_a/file.md")!, baseURL: base))
        XCTAssertEqual(ConversationFileLink(URL(string: "https://home.example:443/api/conversation/conversations/c_1/files/f_1")!, baseURL: base, label: "")?.file, "f_1")
    }

    /// A Markdown `#/workspace/…` link resolved against the artifact's own address reads as the
    /// artifact itself, so the tap does nothing.
    func testChiefLinksKeepTheirEntirePathWithoutAnOwnerID() throws {
        let url = base.appendingPathComponent("files/chief/taste/raw/Sun rise.jpg")
        let target = try XCTUnwrap(ArtifactTarget.from(url, baseURL: base))
        XCTAssertEqual(target.path, "taste/raw/Sun rise.jpg")
        XCTAssertEqual(try APIClient(baseURL: base).artifactURL(target), url)
        let copied = target.previewURL(baseURL: base)
        XCTAssertFalse(copied.absoluteString.contains("&chief="))
        XCTAssertEqual(ArtifactTarget.from(copied, baseURL: base), target)
        XCTAssertNil(ArtifactTarget.from(URL(string: "#/preview?source=chief&path=..%2Fprivate", relativeTo: base)!, baseURL: base))
    }

    func testStoredLinksUseTheRowTypeAndShapeWithoutTrustingTheLabel() throws {
        let root = "/api/conversation/conversations/studio/files/"
        let source = "[A](\(root)f_photo?q=1#here) [B](\(root)f_movie) [fake.jpg](\(root)f_doc) [X](https://outside.example\(root)f_photo) [Y](\(root)a%2Fb)"
        let files = ArtifactMarkdownDocument(source: source, baseURL: base).files
        XCTAssertEqual(files.map(\.file), ["f_photo", "f_movie", "f_doc"])
        guard files.count == 3 else { return }
        let json = """
        {"kind":"row","key":"message","linked_media":{"\(root)f_photo":{"kind":"image","width":720,"height":480},"\(root)f_movie":{"kind":"video"},"\(root)f_doc":null}}
        """
        let row = try APIClient.decoder().decode(ConversationItem.self, from: Data(json.utf8))
        let pictures = files.map { StripPicture(address: $0.id, alt: "", baseURL: base, linked: row.linkedMedia) }
        XCTAssertEqual(pictures[0]?.size, CGSize(width: 720, height: 480))
        XCTAssertEqual(pictures.map { $0?.isFilm }, [false, true, false])
        // The strip asks the home what a file without facts is.
        XCTAssertEqual(pictures.map { $0?.isUnread }, [false, false, true])
        XCTAssertTrue(row.linkedMedia?.keys.contains(files[2].id) == true)
    }

    func testArtifactLinksStayOnlyOnTheServerAndNameAppScreens() {
        XCTAssertTrue(FileOpening(path: "notes.docx").offersQuickLook)
        XCTAssertTrue(FileOpening(path: "scan.tiff").offersQuickLook)
        XCTAssertEqual(FileOpening(path: "motion.gif"), .systemImage)
        XCTAssertEqual(FileOpening.chat("Diff of main.swift", image: true, video: false), .image)
        XCTAssertEqual(FileOpening(path: "Read me").savedChatFile(URL(fileURLWithPath: "saved.pdf")), .pdf)
        XCTAssertEqual(FileOpening(path: "chart.svg"), .html)
        XCTAssertEqual(FileOpening(path: "plan.html"), .html)
        XCTAssertEqual(FileOpening(path: "plan.html").inChat, .text)
        let file = URL(string: "https://home.example/api/conversation/conversations/c/files/f_1")!
        XCTAssertEqual(FileOpening.sealedPage(file, name: "plan.html")?.absoluteString, file.absoluteString + "?sealed_page=")
        XCTAssertNil(FileOpening.sealedPage(file, name: "chart.svg"))
        XCTAssertEqual(FileOpening(path: "voice.m4a").inChat, .unsupportedMedia)
        XCTAssertEqual(FileOpening.chat("clip.webm", image: false, video: true), .unsupportedMedia)
        let document = URL(string: "https://home.example/files/tickets/t_a/artifacts/notes.md")!
        for (link, leaves) in [("https://home.example/files/tickets/t_a/artifacts/shot.png", false),
                               ("https://home.example/#/workspace", false),
                               ("https://home.example:443/files/tickets/t_a/artifacts/a.html", false),
                               ("regular-staff-artifact://copy/files/tickets/t_a/page.html", false),
                               ("about:blank", false), ("data:text/plain,a", false),
                               ("https://github.com/o/r/pull/1", true), ("https://home.example:8443/x", true),
                               ("mailto:a@b.example", true), ("tel:123", true), ("slack://open", true), ("vscode://file/a", true)] {
            XCTAssertEqual(ArtifactLink.leavesViewer(URL(string: link)!, baseURL: base), leaves, link)
        }
        // Only a tap opens an app, email or phone link. A script's `location.href` or
        // `window.open` to one is blocked; both web view paths ask this one rule.
        let slack = URL(string: "slack://open")!, outside = URL(string: "https://github.com/o/r")!
        XCTAssertEqual(ArtifactLink.route(slack, baseURL: base, inPage: true, tapped: false), .blocked, "A script cannot open an app")
        XCTAssertEqual(ArtifactLink.route(slack, baseURL: base, inPage: true, tapped: true), .outside)
        XCTAssertEqual(ArtifactLink.route(URL(string: "mailto:a@b.example")!, baseURL: base, inPage: false, tapped: false), .blocked)
        XCTAssertEqual(ArtifactLink.route(outside, baseURL: base, inPage: true, tapped: false), .outside, "An outside page still goes to Safari")
        XCTAssertEqual(ArtifactLink.route(outside, baseURL: base, inPage: false, tapped: false), .stay, "A frame keeps its outside content")
        XCTAssertEqual(ArtifactLink.route(URL(string: "about:blank")!, baseURL: base, inPage: true, tapped: false), .stay)
        XCTAssertEqual(ArtifactLink.screen(URL(string: "#/workspace/t_42", relativeTo: document)!.absoluteURL, baseURL: base), .ticket("t_42"))
        let linkedFile = URL(string: "#/workspace/t_42?source=ticket&ticket=t_42&path=a.md", relativeTo: document)!.absoluteURL
        XCTAssertEqual(ArtifactLink.pageFile(linkedFile, baseURL: base)?.id, "ticket:t_42:a.md")
        XCTAssertEqual(ArtifactLink.screen(URL(string: "/#/workspace/item/m_9", relativeTo: document)!.absoluteURL, baseURL: base), .orchestrator("m_9"))
        XCTAssertEqual(ArtifactLink.screen(URL(string: "https://home.example/#/review")!, baseURL: base), .review(ticketID: nil))
        XCTAssertEqual(ArtifactLink.screen(URL(string: "https://home.example/#/settings/usage")!, baseURL: base), .settings)
        XCTAssertNil(NotificationRouting.destination("#/settings"), "A notification does not lead to Settings")
        XCTAssertNil(ArtifactLink.screen(URL(string: "https://elsewhere.example/#/workspace/t_42")!, baseURL: base))
        XCTAssertNil(ArtifactLink.screen(URL(string: "#section", relativeTo: document)!.absoluteURL, baseURL: base))
        XCTAssertNil(ArtifactLink.screen(URL(string: "https://home.example/#/preview?source=ticket&ticket=t_a&path=a.md")!, baseURL: base),
                     "A preview link stays an artifact")
    }

    func testUnsafeManagedPathsCannotBecomeFileRequests() {
        for path in ["../secret", "/absolute", "a//b", "a\\b", "a/%2e%2e/b", "a/%252f/b"] {
            let target = ArtifactTarget(owner: .init(kind: .ticket, id: "t_a"), path: path, title: "File")
            XCTAssertThrowsError(try APIClient(baseURL: base).artifactURL(target), path)
        }
        XCTAssertTrue(ArtifactTarget.isSafePath("artifacts/a file #1.md"))
    }

    /// A table column must never be narrower than its longest word, or a word breaks between its
    /// letters.
    func testMarkdownTableColumnsKeepTheirLongestWordAndShareTheRest() {
        let minimum: [Double] = [50, 60, 80], natural: [Double] = [50, 60, 800]
        XCTAssertEqual(MarkdownTableColumns.widths(minimum: minimum, natural: natural, available: 1000), natural)
        let squeezed = MarkdownTableColumns.widths(minimum: minimum, natural: natural, available: 390)
        XCTAssertEqual(squeezed[0], 50); XCTAssertEqual(squeezed[1], 60)
        XCTAssertEqual(squeezed.reduce(0, +), 390, accuracy: 0.001)
        XCTAssertEqual(MarkdownTableColumns.widths(minimum: minimum, natural: natural, available: 100), minimum)
    }

    func testMarkdownKeepsCodeLiteralAndDoesNotLoseUnclosedFence() {
        let blocks = ArtifactMarkdownBlock.parse("# Plan\n\n- [Read](other.md)\n\n```swift\n# not a heading\nlet x = 1\n```\n\n> Caveat\n\n````markdown\n```swift\ninner\n```\n````\n\n```\nunfinished")
        XCTAssertEqual(blocks.map(\.kind), [.heading(1), .list, .code, .quote, .code, .code])
        XCTAssertEqual(blocks[1].text, "• [Read](other.md)")
        XCTAssertEqual(blocks[2].text, "# not a heading\nlet x = 1")
        XCTAssertEqual(blocks[4].text, "```swift\ninner\n```")
        XCTAssertEqual(blocks.last?.text, "unfinished")
        XCTAssertEqual(ArtifactMarkdownBlock.parse("```npm test``` runs it\n\nAfter").map(\.kind), [.paragraph, .paragraph])
    }

    func testQuoteLinesStayOneQuoteAndAnEscapedBarStaysInItsCell() {
        let blocks = ArtifactMarkdownBlock.parse("Before\n> One\n> two\n>\n> three\nAfter\n\n>\n\n> Next")
        XCTAssertEqual(blocks.map(\.kind), [.paragraph, .quote, .paragraph, .quote])
        XCTAssertEqual(blocks.map(\.text), ["Before", "One\ntwo\n\nthree", "After", "Next"])
        XCTAssertEqual(CardMarkdownHTML.blocks("> One\n>\n> two"), "<blockquote><p>One</p><p>two</p></blockquote>")
        let table = ArtifactMarkdownBlock.parse(#"""
        | Form | Meaning |
        | --- | --- |
        | `a \| b` | one \| two |
        """#)
        XCTAssertEqual(table.first?.tableRows, [["Form", "Meaning"], ["`a | b`", "one | two"]])
    }

    /// Risk: a proposal reads in another order than on the web, a page stays a dead link, or a link becomes a page.
    func testAProposalShowsItsMediaAndPagesInTheirPlaces() throws {
        let copy = "/files/tickets/t_1/filed/s1/"
        let source = """
        Intro
        ![A \\[1\\]](\(copy)a.png)
        Between [Page (2)](\(copy)page.html?shown=named)
        [Two](\(copy)page.html?shown=named)
        ![](\(copy)page.html)

        [HTML](\(copy)page.html?shown=unnamed)

        - Film ![B](\(copy)b.mp4)

        [Link](\(copy)page.html) and [other](/files/tickets/t_1/artifacts/x.html?shown=named)

        ```
        ![C](\(copy)c.png)
        ```
        """
        func name(_ shown: ShownMedia) -> String {
            switch shown {
            case .page(let address, let name): XCTAssertEqual(address, copy + "page.html"); return "page:\(name)"
            case .picture(let picture):
                guard case .folder(let target) = picture.source else { return picture.key }
                return "\(target.path):\(target.title)"
            case .messagePage(let page): return page.key
            }
        }
        let document = ArtifactMarkdownDocument(source: source, baseURL: base, inPlace: true)
        let order = document.blocks.flatMap { block in
            [block.shown.map(name) ?? "\(block.kind)"] + (document.under[block.id] ?? []).map { "under " + name($0) }
        }
        XCTAssertEqual(order, ["paragraph", "filed/s1/a.png:A [1]", "paragraph", "under page:Page (2)", "page:Two", "page:", "page:",
                               "list", "under filed/s1/b.mp4:B", "paragraph", "code"])
        // A document shows its pictures in the same places and runs no page.
        let other = ArtifactMarkdownDocument(source: source, baseURL: base)
        XCTAssertEqual(other.blocks.compactMap(\.shown).map(name) + other.under.values.joined().map(name), ["filed/s1/a.png:A [1]", "filed/s1/b.mp4:B"])
        // Words that hold the name of a picture stand over it, so the picture says no name again.
        func caption(_ shown: ShownMedia) -> String? { if case .picture(let picture) = shown { picture.caption } else { nil } }
        XCTAssertEqual(other.blocks.compactMap(\.shown).map(caption) + other.under.values.joined().map(caption), ["A [1]", ""])
        // The home sends each live page of a message as a link in a paragraph of its own.
        let kept = "/api/conversation/conversations/c_1/files/"
        let answer = "Two:\n\n[Pick \\[1\\].html](\(kept)page_12_0)\n\nSee [Page.html](\(kept)page_12_1).\n\n[Page.html](\(kept)page_12_1)\n\n[a.pdf](\(kept)f_1)"
        let live = ArtifactMarkdownDocument(source: answer, baseURL: base, livePages: true)
        XCTAssertEqual(live.blocks.map { $0.shown.map(name) ?? "words" }, ["words", "12:0", "words", "12:1", "words"])
        XCTAssertEqual(live.blocks.compactMap { if case .messagePage(let page) = $0.shown { page.name } else { nil } }, ["Pick [1]", ""])
        XCTAssertTrue(ArtifactMarkdownDocument(source: answer, baseURL: base).blocks.allSatisfy { $0.shown == nil })
        for (text, words) in [("Hi\n<div class=\"a\">x", "Hi\n"), ("Hi\n```\n<div>\n```\n<svg", "Hi\n```\n<div>\n```\n"), ("Hi <b>x</b>\n<3\n\n    <p>", nil)] as [(String, String?)] {
            let arriving = ArrivingReply.words(text)
            XCTAssertEqual(arriving.hasPage, words != nil, text)
            XCTAssertEqual(arriving.words, words ?? text)
        }
        // A block of a Manager's page is live only when it is the marked link and nothing else.
        for holder in ["/files/chief/filed/s1/a%20b.html", "/files/managers/m_1/filed/s1/page.html"] {
            func block(_ text: String) -> String? { ShownMedia.holderPage(text, baseURL: base).map { "\($0.address) \($0.name)" } }
            XCTAssertEqual(block(#"[A \[1\] *b*](\#(holder)?shown=named)"#), holder + " A [1] *b*")
            XCTAssertEqual(block("[HTML](\(holder)?shown=unnamed)"), holder + " ")
            for text in ["[A](\(holder))", "See [A](\(holder)?shown=named)", "[A](\(copy)page.html?shown=named)"] { XCTAssertNil(block(text), text) }
        }
    }

    func testCodeInAQuoteKeepsItsLines() throws {
        let source = "> Run:\n> ```sh\n> git fetch\n>\n>   git *merge*\n> ```\n> Then `stop`."
        let document = ArtifactMarkdownDocument(source: source, baseURL: base)
        XCTAssertEqual(document.blocks.map(\.kind), [.quote])
        let text = try XCTUnwrap(document.inline[0])
        XCTAssertEqual(String(text.characters), "Run:\n\ngit fetch\n\n  git *merge*\n\nThen stop.")
        XCTAssertEqual(text.runs.filter { $0.inlinePresentationIntent == .code }.map { String(text[$0.range].characters) },
                       ["git fetch\n\n  git *merge*", "stop"])
        XCTAssertEqual(CardMarkdownHTML.blocks(source),
                       "<blockquote><p>Run:</p><pre><code>git fetch\n\n  git *merge*</code></pre><p>Then <code>stop</code>.</p></blockquote>")
    }

#if canImport(UIKit)
    // Risk: chat reserves a height for a quote or a table that differs from the height it draws.
    @MainActor func testChatMeasuresAQuoteAndATableAtTheirDrawnHeight() async throws {
        let source = "> One line that is long enough to wrap in a narrow bubble\n>\n> two\n\n| A | B |\n| --- | --- |\n| a \\| b | c |"
        let request = FocusReplyLayouts.Request(sources: [source], baseURL: base, conversationID: "c", width: 390, scale: 1)
        let prepared = await FocusReplyLayouts().prepare(request, layout: ConversationThreadLayout(rows: [], lens: .focus))
        let document = try XCTUnwrap(prepared?.documents[source])
        let table = try XCTUnwrap(document.measuredTables[1])
        XCTAssertEqual(table.map(\.count), [2, 2])
        for slice in [try XCTUnwrap(document.measured[0])] + table.joined() {
            let view = UITextView()
            view.isScrollEnabled = false; view.textContainerInset = .zero; view.textContainer.lineFragmentPadding = 0
            view.attributedText = slice.text
            let drawn = view.sizeThatFits(CGSize(width: slice.size.width, height: .greatestFiniteMagnitude))
            XCTAssertEqual(drawn.height, slice.size.height, accuracy: 1)
        }
    }
#endif

    // Risk: a chart the web would leave as code (or the reverse) draws differently on the phone.
    private let chartSpec = #"{"kind":"bar","title":"Merged PRs","stacked":true,"format":{"prefix":"$","decimals":2},"series":[{"name":"Regular Staff","points":[{"label":"Week 1","value":-2.5},{"label":"Week 2","value":null}]},{"name":"Regular Staff","points":[{"label":"Week 3","value":4},{"label":"Week 1","value":1500}]}]}"#

    func testOnlyAClosedChartFenceWithAValidSpecBecomesAChart() throws {
        let fence = "```regular-staff-chart\n" + chartSpec + "\n```"
        let chart = try XCTUnwrap(ArtifactMarkdownBlock.parse("Before\n\n" + fence).last?.chart)
        XCTAssertEqual(chart.series.map(\.key), ["actual", "inline-1"])
        XCTAssertTrue(chart.stacked)
        // Saved messages keep the earlier name.
        XCTAssertNotNil(ArtifactMarkdownBlock.parse(fence.replacingOccurrences(of: "regular-staff-chart", with: "panels-chart")).last?.chart)
        for source in [fence.replacingOccurrences(of: "regular-staff-chart", with: "regular-staff-chart extra"),
                       fence.replacingOccurrences(of: "regular-staff-chart", with: " regular-staff-chart"),
                       fence.replacingOccurrences(of: "regular-staff-chart", with: "json"),
                       String(fence.dropLast()), fence.replacingOccurrences(of: "\n```", with: "\n~~~"),
                       "~~~~regular-staff-chart\n" + chartSpec + "\n~~~~"] {
            let blocks = ArtifactMarkdownBlock.parse(source)
            XCTAssertEqual(blocks.map(\.kind), [.code], source)
            XCTAssertEqual(blocks.first?.chart == nil, !source.hasPrefix("~~~~"), source)
        }
        let line = #"{"kind":"line","series":[{"name":"A","points":[{"label":"a","value":1}]}]}"#
        XCTAssertEqual(ArtifactChart(source: line)?.isLine, true)
        let invalid = [#"{"#, "null", "[]", #"{"kind":"gauge","series":[{"name":"A","points":[{"label":"a","value":1}]}]}"#,
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"line","stacked":false"#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","stacked":1"#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","title":null"#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","measure_id":"x""#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","format":{"decimals":21}"#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","format":{"decimals":1.5}"#),
                       line.replacingOccurrences(of: #""kind":"line""#, with: #""kind":"bar","format":{"suffix":4}"#),
                       line.replacingOccurrences(of: #""name":"A""#, with: #""name":"A","color":"red""#),
                       line.replacingOccurrences(of: #","value":1"#, with: ""),
                       line.replacingOccurrences(of: #""value":1"#, with: #""value":true"#),
                       line.replacingOccurrences(of: #""value":1"#, with: #""value":"1""#),
                       line.replacingOccurrences(of: #""value":1"#, with: #""value":1e999"#),
                       line.replacingOccurrences(of: #""value":1"#, with: #""value":9007199254740992"#),
                       line.replacingOccurrences(of: #"{"label":"a","value":1}"#, with: #"{"label":"a","value":1},{"label":"a","value":2}"#),
                       line.replacingOccurrences(of: #"{"label":"a","value":1}"#, with: ""),
                       #"{"kind":"line","series":[]}"#]
        for source in invalid { XCTAssertNil(ArtifactChart(source: source), source) }
        let rejected = ArtifactMarkdownBlock.parse("```regular-staff-chart\n" + invalid[5] + "\n```")
        XCTAssertEqual(rejected.map(\.kind), [.code])
        XCTAssertEqual(rejected.first?.text, invalid[5])
    }

    func testChartKeepsLabelOrderNullsAndTheWebsNumberFormats() throws {
        let chart = try XCTUnwrap(ArtifactChart(source: chartSpec))
        XCTAssertEqual(chart.data.map(\.id), ["Week 3", "Week 1", "Week 2"])
        XCTAssertEqual(chart.data.map { $0.values["actual"] }, [nil, -2.5, nil])
        XCTAssertEqual(chart.data.map { $0.values["inline-1"] }, [4, 1500, nil])
        XCTAssertEqual(chart.reading(1500), "$1,500.00")
        XCTAssertEqual(chart.reading(nil), "No reading")
        XCTAssertEqual(chart.tick(1500), "$1.5k")
        let units = try XCTUnwrap(ArtifactChart(source: #"{"kind":"line","unit":"ms","series":[{"name":"A","points":[{"label":"a","value":12.4}]}]}"#))
        XCTAssertEqual(units.title, "Reading")
        XCTAssertEqual([12.4, 0.4, 2, 1234.5, 9_007_199_254_740_991].map(units.reading), ["12.4 ms", "0.4 ms", "2 ms", "1,234.5 ms", "9,007,199,254,740,991 ms"])
        XCTAssertEqual(units.tick(12.5), "12.5")
        let percent = try XCTUnwrap(ArtifactChart(source: #"{"kind":"bar","format":{"suffix":"%","decimals":1},"series":[{"name":"A","points":[{"label":"a","value":50}]}]}"#))
        XCTAssertEqual(percent.reading(50), "50.0%")
        XCTAssertEqual(percent.tick(50), "50%")
    }

    /// Risk: a link to a picture loads it, a file becomes a picture, or code does.
    func testOnlyAnImageShows() {
        func shown(_ source: String) -> [String] {
            let document = ArtifactMarkdownDocument(source: source, baseURL: base)
            return (document.blocks.compactMap(\.shown) + document.under.values.joined()).map { if case .picture(let picture) = $0 { picture.name } else { "page" } }
        }
        let root = "/files/tickets/t_a/artifacts/"
        for file in ["photo.PNG", "photo.tiff", "clip.MOV", "clip.m4v"] { XCTAssertEqual(shown("See ![**It**](\(root)\(file)) here"), ["It"], file) }
        for file in ["a.txt", "a.html", "a.pdf", "a.svg", "a.mp3", "a.zip", "a"] { XCTAssertEqual(shown("![It](\(root)\(file))"), [], file) }
        for source in ["[It](\(root)a.png)", "`![It](\(root)a.png)`", "```\n![It](\(root)a.png)\n```", "![It](https://elsewhere.example\(root)a.png)"] {
            XCTAssertEqual(shown(source), [], source)
        }
        XCTAssertEqual(shown("One ![It](\(root)a.png) and ![It](\(root)a.png)"), ["It"])
    }

    /// Risk: a picture that leaves the words takes a word with it, or leaves the reader without its place.
    /// `web/tests/message-pieces.test.ts` has the same cases.
    func testAMessageGivesItsPicturesToTheStrip() {
        let root = "/files/tickets/t_a/artifacts/"
        func read(_ source: MessagePictures.Source) -> [String] {
            let held = MessagePictures(source)
            return held.parts.map { switch $0 { case .words(let text): text; case .file(let at): "file \(at)" } } + [held.pictures.map(\.name).joined(separator: ",")]
        }
        func lifted(_ text: String) -> [String] { read(.init(text: text, conversationID: "c", baseURL: base)) }
        func picture(_ name: String) -> String { "![\(name)](\(root)\(name.lowercased()).png)" }
        func link(_ words: String, _ name: String? = nil) -> String { "[\(words)](<\(root)\((name ?? words).lowercased()).png>)" }
        for (text, words) in [
            ("**1. Radio**\n\n\(picture("Radio"))\n\nFrom 1958.\n\n**2. a harp**\n\n\(picture("Harp"))", "**1. \(link("Radio"))**\n\nFrom 1958.\n\n**2. a \(link("harp"))**"),
            ("Radios and `Radio`:\n\(picture("Radio"))\nDone.", "Radios and `Radio`:\n\n\(link("Radio"))\n\nDone."),
            ("\(picture("Radio"))\nThe radio.", "The radio."),
            ("See \(picture("Radio")) here.", "See \(link("Radio")) here."),
            ("- One\n- \(picture("Radio"))", "- One\n- \(link("Radio"))"),
            ("| a |\n| - |\n| \(picture("Radio")) |", "| a |\n| - |\n| \(link("Radio")) |"),
            ("[![Badge](\(root)radio.png)](https://example.com)", "[Badge](https://example.com)"),
        ] { XCTAssertEqual(lifted(text).first, words, text) }
        XCTAssertEqual(lifted(picture("Radio")), ["Radio"])
        for text in ["[A picture](\(root)a.png)", "```\n\(picture("Radio"))\n```"] { XCTAssertEqual(lifted(text), [text, ""]) }

        let photo = ConversationBody.Piece(piece: "image", text: nil, fileName: "photo.png", storedFileId: "i1", mediaType: "image/png")
        let csv = ConversationBody.Piece(piece: "file", text: nil, fileName: "export.csv", storedFileId: "f1", mediaType: "text/csv")
        func words(_ text: String) -> ConversationBody.Piece { .init(piece: "text", text: text, fileName: nil) }
        let place = "[Picture 1](</api/conversation/conversations/c/files/i1>)"
        XCTAssertEqual(read(.init(pieces: [words("Before."), photo, words("After.")], conversationID: "c", baseURL: base)), ["Before.\n\n\(place)", "After.", "photo.png"])
        // A large second picture arrives as a file. A final unpaired picture must still show.
        var before = photo
        before.caption = "Compare before"
        let after = ConversationBody.Piece(piece: "file", text: nil, fileName: "next.png", storedFileId: "i2", caption: "Compare after", mediaType: "image/png")
        let pairs = MessagePictures(.init(pieces: [before, after, before, after, before], conversationID: "c", baseURL: base))
        let groups = PictureGroup.groups(pairs.pictures)
        XCTAssertEqual(groups.map(\.comparison), [true, true, false])
        XCTAssertEqual(groups.map(\.range), [0..<2, 2..<4, 4..<5])
        let content = [words("Use these."), photo, csv]
        XCTAssertEqual(read(.init(pieces: content, conversationID: "c", baseURL: base)), ["Use these.\n\n\(place)", "file 2", "photo.png"])
        XCTAssertEqual(read(.init(pieces: content, own: true, conversationID: "c", baseURL: base)), ["file 2", "Use these.", "photo.png"])
    }

    /// Risk: pictures that end exactly at the edge look like the whole row, or all of them load.
    func testTheEdgeCutsAPictureAndOnlyTheNextOneLoads() {
        let shapes = [(1600, 1000), (1170, 2532), (1200, 800), (1000, 1000), (2400, 600)].map { CGSize(width: $0.0, height: $0.1) }
        for from in shapes.indices { for clip in stride(from: CGFloat(240), through: 1000, by: 1) {
            let sizes = Array(shapes[from...] + shapes[..<from]), boxes = PictureBox.strip(sizes, column: clip, clip: clip)
            XCTAssertEqual(Set(boxes.map(\.height)).count, 1)
            var start: CGFloat = 0, isCut = false, inView = 0
            for box in boxes {
                if start < clip { inView += 1 }
                isCut = isCut || (clip - start >= 20 && box.width - (clip - start) >= 20)
                start += box.width + PictureBox.gap
            }
            XCTAssertTrue(isCut || start - PictureBox.gap <= clip, "\(from) at \(clip)")
            XCTAssertEqual(PictureBox.loads(boxes, from: 0, clip: clip), 0..<min(inView + 1, boxes.count), "\(from) at \(clip)")
        } }
        let phone = CGSize(width: 540, height: 960), wide = CGSize(width: 960, height: 540)
        XCTAssertEqual(PictureBox.strip([phone, phone], column: 700, clip: 700).map(\.height), [240, 240])
        XCTAssertEqual(PictureBox.strip([phone, nil], column: 700, clip: 700).map(\.height), [160, 160])
        XCTAssertEqual(PictureBox.strip([wide, phone], column: 250, clip: 250, wraps: true).map(\.height), [141, 141])
        XCTAssertEqual(PictureBox.strip([wide, CGSize(width: 64, height: 64)], column: 700, clip: 700).map(\.height), [160, 64])
        let long = PictureBox(CGSize(width: 1000, height: 5000), column: 700)
        XCTAssertEqual([long.width, long.height], [101, 240]); XCTAssertTrue(long.cut)
        XCTAssertEqual(PictureBox(CGSize(width: 64, height: 64), column: 700).size, CGSize(width: 64, height: 64))
        XCTAssertEqual(PictureBox(CGSize(width: 1200, height: 800), column: 700).size, CGSize(width: 240, height: 160))
    }

    @MainActor func testReaderKeepsCopiesPerServerAndDrawsOnlyChangedFiles() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, ArtifactFileProtocol.self]
        let session = URLSession(configuration: configuration)
        let client = APIClient(baseURL: URL(string: "https://artifact-test-a.example")!, session: session)
        let other = APIClient(baseURL: URL(string: "https://artifact-test-b.example")!, session: session)
        let target = ArtifactTarget(owner: .init(kind: .ticket, id: "t_copy\(UUID().uuidString.prefix(6))"), path: "artifacts/plan.md", title: "Plan")
        ArtifactFileProtocol.body = "# First"
        ArtifactFileProtocol.bodies = [:]; ArtifactFileProtocol.failing = []; ArtifactFileProtocol.conditionalReads = 0
        ArtifactFileProtocol.missing = []; ArtifactFileProtocol.declaredLength = [:]
        let read = try await client.artifactDocument(target)
        XCTAssertEqual(read.text, "# First")

        let savedCopy = await client.savedArtifactDocument(target)
        let saved = try XCTUnwrap(savedCopy, "An opened file keeps a copy")
        XCTAssertEqual(saved.text, "# First")
        XCTAssertNotEqual(saved.localURL, read.localURL, "Each document owns its own temporary file")
        let savedNil = await other.savedArtifactDocument(target)
        XCTAssertNil(savedNil, "Another server has no copy")

        let unchanged = try await client.refreshedArtifactDocument(target, shown: saved)
        XCTAssertNil(unchanged)
        XCTAssertEqual(ArtifactFileProtocol.conditionalReads, 1, "The copy's version asks for a 304")

        ArtifactFileProtocol.body = "# Second"
        let changed = try await client.refreshedArtifactDocument(target, shown: saved)
        XCTAssertEqual(changed?.text, "# Second")
        let replaced = await client.savedArtifactDocument(target)
        XCTAssertEqual(replaced?.text, "# Second", "The new file replaces the copy")

        for name in ["scan.tiff", "scan.tif", "demo.gif", "photo.heic", "intro.pdf", "config.toml"] {
            XCTAssertTrue(ArtifactCopies.keeps(name), name)
        }
        XCTAssertFalse(ArtifactCopies.keepsPageFile("sound.ogg"))
        let video = ArtifactTarget(owner: target.owner, path: "artifacts/clip.mp4", title: "Clip")
        _ = try await client.artifactDocument(video)
        let videoCopy = await client.savedArtifactDocument(video)
        XCTAssertNil(videoCopy, "Video is not kept")
    }

    func testTextPreviewNeverExportsAPartialFileAsTheOriginal() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, ArtifactFileProtocol.self]
        let client = APIClient(baseURL: URL(string: "https://artifact-test-preview.example")!, session: URLSession(configuration: configuration))
        let target = ArtifactTarget(owner: .init(kind: .ticket, id: "t_preview"), path: "artifacts/source.yaml", title: "Source")
        let url = try client.artifactURL(target)
        let limit = 256 * 1024
        ArtifactFileProtocol.undeclaredSize = [url.path: limit + 1]
        defer { ArtifactFileProtocol.undeclaredSize = [:] }

        let preview = try await client.refreshedArtifactDocument(target, shown: nil)
        XCTAssertEqual(preview?.previewOnly, true)
        let saved = await client.savedArtifactDocument(target)
        XCTAssertEqual(saved?.previewOnly, true, "The offline copy must still ask for the whole file on Share")
        let whole = try await client.artifactDocument(target)
        XCTAssertEqual(try Data(contentsOf: whole.localURL).count, limit + 1)

        ArtifactFileProtocol.undeclaredSize = [:]
        let prefix = String(repeating: "a", count: limit - 1)
        ArtifactFileProtocol.bodies[url.path] = prefix + "😀"
        defer { ArtifactFileProtocol.bodies[url.path] = nil }
        for name in ["notes.md", "sheet.csv", "source.yaml"] {
            let message = try await client.chatFilePreview(url, fileName: name)
            XCTAssertEqual(message.text, prefix, name)
            XCTAssertEqual(message.fullDownload, url, name)
        }
    }

    /// A file on screen is the view's own fact, so here a late file is a read that still accepts
    /// an answer after the message.
    func testFileWaitShowsTheRingThenTheMessageAndStartsAgain() async throws {
        let start = ContinuousClock.now
        var wait = FileWait()
        func place(after seconds: Double, from start: ContinuousClock.Instant) -> FileWait.Place? {
            wait.update(at: start + .seconds(seconds)); return wait.place
        }
        wait.start(at: start)
        XCTAssertNil(place(after: 0.9, from: start), "A fast file shows no ring")
        XCTAssertEqual(place(after: 1, from: start), .ring)
        XCTAssertEqual(place(after: 29.9, from: start), .ring)
        XCTAssertEqual(place(after: 30, from: start), .noAnswer)

        let again = start + .seconds(40), load = wait.load
        wait.start(at: again)
        XCTAssertNotEqual(wait.load, load, "Try again starts the view's timer again")
        XCTAssertNil(wait.place)
        XCTAssertNil(place(after: 0.9, from: again))
        XCTAssertEqual(place(after: 1, from: again), .ring)

        wait.fail(URLError(.cannotConnectToHost))
        XCTAssertEqual(wait.place, .failed(reason: nil), "A server that cannot be reached ends the wait")
        XCTAssertEqual(place(after: 30, from: again), .failed(reason: nil), "The time does not replace a failure")
        wait.fail(APIError(status: 503, message: "Busy"))
        XCTAssertEqual(wait.place, .failed(reason: "Busy"))
        wait.fail(APIError(status: 404, message: "Gone"))
        XCTAssertEqual(wait.place, .notServed)

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, ArtifactFileProtocol.self]
        let client = APIClient(baseURL: URL(string: "https://artifact-test-late.example")!, session: URLSession(configuration: configuration))
        ArtifactFileProtocol.body = "# Late"
        _ = try await client.artifactDocument(ArtifactTarget(owner: .init(kind: .ticket, id: "t_late"), path: "artifacts/late.md", title: "Late"))
        XCTAssertGreaterThan(ArtifactFileProtocol.lastTimeout, 30, "The read goes on after the message")
    }

    func testFileWaitLeavesTheReasonToTheConnectionBanner() {
        func shown(_ place: FileWait.Place?, loss: Bool = true, quiet: Bool = false) -> FileWait.Place? {
            FileWait.shown(place, duringLoss: loss, quiet: quiet)
        }
        for place in [FileWait.Place.failed(reason: "Busy"), .failed(reason: nil), .noAnswer] {
            XCTAssertEqual(shown(place), .lost)
            XCTAssertNil(shown(place, quiet: true), "A picture in a text shows nothing")
            XCTAssertEqual(shown(place, loss: false), place, "The reason and Try again come back after the loss")
            XCTAssertEqual(shown(place, loss: false, quiet: true), place)
        }
        XCTAssertEqual(shown(.ring), .ring)
        XCTAssertEqual(shown(.notServed), .notServed)
    }

    @MainActor func testFileWaitKeepsAReadThatArrives() async throws {
        let start = ContinuousClock.now
        var wait = FileWait()
        wait.start(at: start)
        wait.update(at: start + .seconds(30)); XCTAssertEqual(wait.place, .noAnswer)
        wait.answer(load: wait.load - 1); XCTAssertEqual(wait.place, .noAnswer, "Bytes of an older load do not count")
        wait.answer(load: wait.load); XCTAssertEqual(wait.place, .ring)
        wait.update(at: start + .seconds(90)); XCTAssertEqual(wait.place, .ring)

        let read = wait.read
        wait.returned(); XCTAssertEqual(wait.read, read, "A read that runs goes on")
        XCTAssertTrue(wait.fail(URLError(.networkConnectionLost)), "It failed after the return, so it is read once more")
        XCTAssertEqual(wait.read, read + 1); XCTAssertEqual(wait.place, .ring)
        wait.start(at: start)
        XCTAssertFalse(wait.fail(URLError(.networkConnectionLost)), "The next failure shows")
        XCTAssertEqual(wait.place, .failed(reason: nil))
        wait.returned(); XCTAssertEqual(wait.read, read + 2, "A failed file is read again")

        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, ArtifactFileProtocol.self]
        let client = APIClient(baseURL: URL(string: "https://artifact-test-arrives.example")!, session: URLSession(configuration: configuration))
        ArtifactFileProtocol.body = "# Arrives"
        let arrived = expectation(description: "The download reports its first bytes")
        _ = try await client.refreshedArtifactDocument(ArtifactTarget(owner: .init(kind: .ticket, id: "t_arrives"), path: "artifacts/a.md", title: "A"),
                                                       shown: nil) { arrived.fulfill() }
        await fulfillment(of: [arrived], timeout: 5)
    }

    @MainActor func testPageCopyKeepsOwnFilesAndADeletedArtifactLosesItsCopy() async throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [CurrentHomeStub.self, ArtifactFileProtocol.self]
        let base = URL(string: "https://artifact-test-page.example")!
        let client = APIClient(baseURL: base, session: URLSession(configuration: configuration))
        let server = LocalStore.server(base)
        let owner = "t_page\(UUID().uuidString.prefix(6))"
        let target = ArtifactTarget(owner: .init(kind: .ticket, id: owner), path: "artifacts/report.html", title: "Report")
        let pagePath = "/files/tickets/\(owner)/artifacts/report.html"
        let shot = base.appendingPathComponent("files/tickets/\(owner)/artifacts/shots/a.png")
        let big = base.appendingPathComponent("files/tickets/\(owner)/artifacts/shots/big.png")
        ArtifactFileProtocol.bodies = [pagePath: "<img src=shots/a.png>", shot.path: "A", big.path: "B"]
        ArtifactFileProtocol.failing = []; ArtifactFileProtocol.missing = []
        ArtifactFileProtocol.declaredLength = [big.path: ArtifactCopies.fileLimit + 1]
        let loaded = [shot, big, URL(string: "https://elsewhere.example/files/tickets/\(owner)/x.png")!,
                      base.appendingPathComponent("files/tickets/t_other/x.png"), base.appendingPathComponent("files/tickets/\(owner)/clip.mp4")]
        let first = await client.refreshPageCopy(target, files: loaded)
        XCTAssertEqual(first, true)
        let entry = await ArtifactCopies.shared.open(server: server, id: target.id)
        XCTAssertEqual(Set(entry?.files.keys.map { $0 } ?? []), [pagePath, shot.path],
                       "Only the page and its own owner's files join the copy; video, other hosts and a file over the limit do not")
        let unchanged = await client.refreshPageCopy(target, files: [shot])
        XCTAssertEqual(unchanged, false, "Every saved file answers 304")
        ArtifactFileProtocol.failing = [shot.path]
        let partial = await client.refreshPageCopy(target, files: [shot])
        XCTAssertNil(partial, "A file that could not be read leaves the refresh unfinished")
        ArtifactFileProtocol.failing = []
        ArtifactFileProtocol.bodies[shot.path] = "B"
        let changed = await client.refreshPageCopy(target, files: [shot])
        XCTAssertEqual(changed, true)
        let saved = await ArtifactCopies.shared.data(server: server, id: target.id, path: shot.path)
        XCTAssertEqual(saved, Data("B".utf8))

        ArtifactFileProtocol.undeclaredSize = [shot.path: ArtifactCopies.fileLimit + 1]
        let grown = await client.refreshPageCopy(target, files: [shot])
        XCTAssertEqual(grown, false)
        let grownCopy = await ArtifactCopies.shared.location(server: server, id: target.id, path: shot.path)
        XCTAssertNil(grownCopy, "A file that outgrows the limit without a Content-Length is not kept")
        ArtifactFileProtocol.undeclaredSize = [:]

        ArtifactFileProtocol.missing = [pagePath]
        _ = await client.refreshPageCopy(target, files: [shot])
        let deletedPage = await ArtifactCopies.shared.open(server: server, id: target.id)
        XCTAssertNil(deletedPage, "A page the server no longer has loses its copy")

        let note = ArtifactTarget(owner: target.owner, path: "artifacts/note.md", title: "Note")
        let notePath = "/files/tickets/\(owner)/artifacts/note.md"
        ArtifactFileProtocol.bodies[notePath] = "# Note"
        _ = try await client.artifactDocument(note)
        ArtifactFileProtocol.missing = [notePath]
        let shown = await client.savedArtifactDocument(note)
        do { _ = try await client.refreshedArtifactDocument(note, shown: shown); XCTFail("A deleted artifact reads as 404") }
        catch { XCTAssertEqual((error as? APIError)?.status, 404) }
        let deletedNote = await client.savedArtifactDocument(note)
        XCTAssertNil(deletedNote, "The server's 404 removes the copy, so the viewer shows the server's answer")
        ArtifactFileProtocol.missing = []; ArtifactFileProtocol.declaredLength = [:]; ArtifactFileProtocol.undeclaredSize = [:]
    }

    func testCopiesLeaveBySizeAndAge() async throws {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("copies-\(UUID().uuidString)")
        defer { try? FileManager.default.removeItem(at: folder) }
        let clock = TestClock()
        let copies = ArtifactCopies(directory: folder, byteLimit: 250, maximumAge: 100, now: { clock.now })
        let sources = folder.appendingPathExtension("sources")
        defer { try? FileManager.default.removeItem(at: sources) }
        func file(_ bytes: Int) throws -> URL {
            let url = sources.appendingPathComponent(UUID().uuidString)
            try FileManager.default.createDirectory(at: sources, withIntermediateDirectories: true)
            try Data(repeating: 1, count: bytes).write(to: url)
            return url
        }
        await copies.save(server: "s", id: "page", main: "/page.html", path: "/page.html", file: try file(50), etag: nil)
        await copies.save(server: "s", id: "page", main: "/page.html", path: "/shot.png", file: try file(50), etag: nil)
        await copies.save(server: "s", id: "loose", main: "/a.html", path: "/stray.png", file: try file(50), etag: nil)
        let stray = await copies.location(server: "s", id: "loose", path: "/stray.png")
        XCTAssertNil(stray, "A page's file joins only a copy that exists")
        clock.now += 10
        await copies.save(server: "s", id: "note", main: "/note.md", path: "/note.md", file: try file(100), etag: nil)
        clock.now += 10
        _ = await copies.open(server: "s", id: "page")
        clock.now += 10
        await copies.save(server: "s", id: "photo", main: "/photo.png", path: "/photo.png", file: try file(100), etag: nil)
        let note = await copies.open(server: "s", id: "note")
        XCTAssertNil(note, "The least recently opened copy leaves first")
        let shot = await copies.location(server: "s", id: "page", path: "/shot.png")
        XCTAssertNotNil(shot, "A recently opened page keeps its files")
        let total = await copies.totalBytes
        XCTAssertEqual(total, 200)

        let kept = await copies.save(server: "s", id: "page", main: "/page.html", path: "/shot.png", file: try file(220), etag: nil)
        XCTAssertFalse(kept, "A page's file that would take its copy over the total is not kept")
        let oldShot = await copies.location(server: "s", id: "page", path: "/shot.png")
        XCTAssertNil(oldShot, "Its older version leaves too, so the page reads the server's")
        let pageCopy = await copies.open(server: "s", id: "page")
        XCTAssertNotNil(pageCopy, "The page keeps its copy")

        let pageFolder = folder.appendingPathComponent(ArtifactCopies.key("s", "page"))
        try Data("stray".utf8).write(to: pageFolder.appendingPathComponent("left.saving"))
        let relaunched = ArtifactCopies(directory: folder, byteLimit: 250, maximumAge: 100, now: { clock.now })
        let afterRelaunch = await relaunched.totalBytes
        XCTAssertEqual(afterRelaunch, 150, "The index on disk matches what is left: the page and the photo")
        XCTAssertEqual(try FileManager.default.contentsOfDirectory(atPath: pageFolder.path).count, 1,
                       "A file the index does not name leaves at the next launch")

        clock.now += 101
        let aged = await relaunched.open(server: "s", id: "photo")
        XCTAssertNil(aged, "A copy not opened within the age limit leaves")
        let afterAge = await relaunched.totalBytes
        XCTAssertEqual(afterAge, 0)

        // Risk: a read that ends after the erase puts its file back on a removed iPhone.
        try await copies.eraseAll()
        let late = await copies.save(server: "s", id: "late", main: "/late.png", path: "/late.png", file: try file(50), etag: nil)
        XCTAssertFalse(late)
        XCTAssertFalse(FileManager.default.fileExists(atPath: folder.path))
        await copies.acceptSaves()
        let afterStartAgain = await copies.save(server: "s", id: "new", main: "/new.png", path: "/new.png", file: try file(50), etag: nil)
        XCTAssertTrue(afterStartAgain)
    }
}

private final class TestClock: @unchecked Sendable { var now = Date(timeIntervalSince1970: 1_000) }

private final class ArtifactFileProtocol: URLProtocol, @unchecked Sendable {
    nonisolated(unsafe) static var body = ""
    nonisolated(unsafe) static var bodies: [String: String] = [:]
    nonisolated(unsafe) static var failing: Set<String> = []
    nonisolated(unsafe) static var missing: Set<String> = []
    nonisolated(unsafe) static var declaredLength: [String: Int] = [:]
    nonisolated(unsafe) static var undeclaredSize: [String: Int] = [:]
    nonisolated(unsafe) static var conditionalReads = 0
    nonisolated(unsafe) static var lastTimeout: TimeInterval = 0
    override class func canInit(with request: URLRequest) -> Bool { request.url?.host?.hasPrefix("artifact-test") == true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        Self.lastTimeout = request.timeoutInterval
        if Self.failing.contains(request.url!.path) { client?.urlProtocol(self, didFailWithError: URLError(.networkConnectionLost)); return }
        let data = Self.undeclaredSize[request.url!.path].map { Data(repeating: 7, count: $0) }
            ?? Data((Self.bodies[request.url!.path] ?? Self.body).utf8)
        let etag = "\"\(data.hashValue)\""
        let conditional = request.value(forHTTPHeaderField: "If-None-Match")
        if conditional != nil { Self.conditionalReads += 1 }
        let path = request.url!.path
        let status = Self.missing.contains(path) ? 404 : conditional == etag ? 304 : 200
        var headers = ["ETag": etag]
        if let length = Self.declaredLength[path] { headers["Content-Length"] = String(length) }
        else if Self.undeclaredSize[path] == nil { headers["Content-Length"] = String(data.count) }
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: headers)!, cacheStoragePolicy: .notAllowed)
        if status == 200 { client?.urlProtocol(self, didLoad: data) }
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
