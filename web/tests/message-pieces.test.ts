import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import MessagePieces from "../src/components/conversation/MessagePieces.svelte";
import { messageParts, type DrawnPiece, type PartsOptions } from "../src/lib/conversation/messageParts";
import { messageMediaFrame } from "../src/lib/mediaFrame";
import { message_pages, words_of_message } from "../../server/shared/message_pages.ts";
import { open_html_start } from "../../server/tickets/logic/proposal_parts/content.ts";

const CHAT_FILE = "/api/conversation/conversations/c/files/0123456789abcdef0123456789abcdef";
const parts = (content: string | DrawnPiece[], options: Partial<PartsOptions> = {}) =>
  messageParts(typeof content === "string" ? [{ piece: "text", text: content }] : content, { conversationId: "c", links: () => null, ...options });
/** Each part in one line: the words, or what stands on its own. */
const read = (content: string | DrawnPiece[], options: Partial<PartsOptions> = {}): string[] =>
  parts(content, options).map(part =>
    part.part === "words" ? part.texts.map(each => each.text).join(" + ")
      : part.part === "media" ? `${part.items.map(item => item.kind).join(",")}: ${part.items.map(item => item.label).join(",")}`
      : part.part === "card" ? `${part.card.icon}: ${part.card.title} | ${part.card.detail}` : part.part);

const csv: DrawnPiece = { piece: "file", stored_file_id: "f1", file_name: "export.csv", media_type: "text/csv", byte_count: 1700 };
const photo: DrawnPiece = { piece: "image", stored_file_id: "i1", file_name: "photo.png", media_type: "image/png", width: 1200, height: 800 };

// Risk: a wrong split breaks a list, a table or code, or takes a link out of its sentence.
describe("the parts of a message", () => {
  it("takes a picture, a file, a link and a live page out of the words when each is alone on its line", () => {
    expect(read([
      "Here it is.",
      "![The page](/files/tickets/t_abcd1234/artifacts/a%20page.png)",
      "![](/files/tickets/t_abcd1234/artifacts/b.png)",
      "",
      "And the rest:",
      "[Load times](/files/tickets/t_abcd1234/artifacts/load.csv)",
      "[Prototype](/files/tickets/t_abcd1234/artifacts/index.html)",
      "[The change](https://example.com/pull/7)",
      "https://example.com/a?b=c"
    ].join("\n"))).toEqual([
      "Here it is.",
      "image,image: The page,b.png",
      "And the rest:",
      "file: Load times | CSV",
      "page: Prototype | Page",
      "web: The change | example.com",
      "web: https://example.com/a?b=c | example.com"
    ]);

    // The live pages of an agent, also a finished one while the reply still arrives.
    const html = "<title>Pick</title>\n<div><b>One</b></div>";
    const text = `Look:\n\n${html}\n\nDone.\n![Plan](/files/tickets/t_abcd1234/artifacts/plan.html)`;
    const pagesOf = (options: Parameters<typeof parts>[1]) => parts(text, options).flatMap((part) => part.part === "page" ? [part.page] : []);
    expect(read(text, { pages: { kept: [0, 1] } })).toEqual(["Look:", "page", "Done.", "page"]);
    expect(pagesOf({ pages: { kept: [0, 1] } })).toEqual([{ name: "Pick", place: 0, html }, { name: "Plan", place: 1 }]);
    // A message from before the kept copies: its link to a file stays a link.
    expect(read(text, { pages: { kept: [] } })).toEqual(["Look:", "page", "Done.", "page: Plan | Page"]);
    expect(read(`Look:\n\n${html}\n\nDone.\n\n<div><b>On`, { pages: { kept: [] }, growing: true })).toEqual(["Look:", "page", "Done.", "coming"]);
    expect(read("```html\n<div>One</div>\n```", { pages: { kept: [] } })).toEqual(["```html\n<div>One</div>\n```"]);
    expect(read(html)).toEqual([html]);
    // The two rules for a code block differ here, and the code stays as written.
    expect(read("- a\n  ```\n<div>One</div>\n  ```", { pages: { kept: [] } })).toEqual(["- a\n  ```\n<div>One</div>\n  ```"]);
    // The home finds the same pages, and previews show words for them.
    const talk = "Look:\n\n<title>Pick</title>\n<form data-answers>\n\n<button name=\"Size\">Small</button></form>\n<script>let a = 1 < 2;</script>\n\nDone **now**.\n<b>Note</b> that this is a sentence."
      + "\n\n```html\n<div>code</div>\n```\nA link ![Plan](/files/tickets/t_a/artifacts/plan.html) in a line.\n![Plan](/files/tickets/t_a/artifacts/plan.html)\n![Other](https://example.com/files/tickets/t_a/artifacts/plan.html)";
    expect(message_pages([talk])).toEqual([{ label: "Pick", html: expect.stringMatching(/^<title>[^]*<\/script>$/) }, { label: "Plan", address: "/files/tickets/t_a/artifacts/plan.html" }]);
    expect(words_of_message(talk)).toMatch(/^Look:\n\nPick\n\nDone \*\*now\*\*\./);
    // A reply that arrives letter by letter never takes a part back and never shows half a page.
    const seen = new Set<string>();
    for (let end = 0, before = ""; end <= talk.length; end += 1) {
      const shown = talk.slice(0, open_html_start(talk.slice(0, end)));
      expect(shown.startsWith(before)).toBe(true);
      before = shown;
      for (const page of message_pages([shown])) if ("html" in page) seen.add(page.html);
    }
    expect(seen.size).toBe(1);
  });

  it("keeps a link in a sentence, a list, a quote, a table and code, and links to places in the app", () => {
    for (const text of [
      "The numbers are in [the file](/files/tickets/t_abcd1234/artifacts/load.csv).",
      "[One](https://example.com) and [two](https://example.org)",
      "- [One](https://example.com)\n- ![](https://example.com/a.png)",
      "> [One](https://example.com)",
      "| a |\n| - |\n| [One](https://example.com) |",
      "```\n[One](https://example.com)\n```",
      "[A Ticket](#/workspace/t_abcd1234)",
      "[![badge](https://example.com/a.png)](https://example.com)"
    ]) expect(parts(text), text).toEqual([{ part: "words", texts: [{ at: 0, text }] }]);
  });

  it("leaves the punctuation after a bare address out of the address", () => {
    for (const end of [".", ",", "!"]) {
      expect(parts(`Read this:\nhttps://example.com/a${end}`)[1], end).toMatchObject({ part: "card", card: { title: "https://example.com/a", open: "https://example.com/a" } });
    }
  });

  it("keeps a link by reference when its definition is on the other side of a picture", () => {
    expect(read("Read [the page][1].\n![](https://example.com/a.png)\nDone.\n\n[1]: https://example.com")).toEqual([
      "Read [the page][1].\n\n[1]: https://example.com", "image: a.png", "Done.\n\n[1]: https://example.com"
    ]);
  });

  it("draws a linked file of a conversation as the server names it, and as a file when it is not a picture", () => {
    const line = `[Walkthrough](${CHAT_FILE})`;
    const video = parts(line, { links: () => ({ kind: "video", width: 640, height: 360 }) })[0];
    expect(video).toMatchObject({ part: "media", items: [{ kind: "video", label: "Walkthrough", size: { width: 640, height: 360 } }] });
    expect(read(line)).toEqual(["file: Walkthrough | File"]);
  });

  it("puts the User's own attachments above the words, and an agent's pieces in their order", () => {
    const content: DrawnPiece[] = [{ piece: "text", text: "Use these." }, photo, csv];
    expect(read(content)).toEqual(["Use these.", "image: photo.png", "file: export.csv | CSV, 1.7 KB"]);
    expect(read(content, { attachmentsFirst: true })).toEqual(["image: photo.png", "file: export.csv | CSV, 1.7 KB", "Use these."]);
  });

  // Risk: words that wait for the whole line make a live reply look stopped.
  it("shows the words of a growing reply at once, and holds back only a line that can become a card", () => {
    expect(read("The next word", { growing: true })).toEqual(["The next word"]);
    expect(read("Look:\n[The pa", { growing: true })).toEqual(["Look:", "unfinished"]);
    expect(read("Look:\n![](https://example.com/a.png)", { growing: true })).toEqual(["Look:", "unfinished"]);
    expect(read("Look:\n[The page](https://example.com) is", { growing: true })).toEqual(["Look:\n[The page](https://example.com) is"]);
    expect(read("Look:\n![](https://example.com/a.png)\n", { growing: true })).toEqual(["Look:", "image: a.png"]);
  });
});

// Risk: a frame that changes when the picture loads moves the conversation under the reader.
describe("the frame of a picture", () => {
  const frame = (width: number, height: number) => {
    const { kind, style, cut, seeAll } = messageMediaFrame({ width, height });
    return [kind, style, cut, seeAll];
  };
  it("keeps the shape between 3:4 and 2:1, cuts the rest, and is never larger than the picture", () => {
    expect(frame(1200, 800)).toEqual(["sized", "--media-w: 1200px; --media-shape: 1.5", null, false]);
    expect(frame(1170, 2532)).toEqual(["sized", "--media-w: 1170px; --media-shape: 0.75", "tall", true]);
    expect(frame(700, 1000)).toEqual(["sized", "--media-w: 700px; --media-shape: 0.75", "tall", false]);
    expect(frame(1200, 200)).toEqual(["sized", "--media-w: 400px; --media-shape: 2", "wide", true]);
    expect(frame(64, 96)).toEqual(["small", `--media-w: 64px; --media-shape: ${64 / 96}`, null, false]);
    expect(messageMediaFrame(null).kind).toBe("fixed");
  });

  it("is there before the picture loads, and the picture that is sending shows its percent on it", () => {
    const draw = (content: DrawnPiece[]) => render(MessagePieces, { props: { bubble: true, conversationId: "c", content } }).body;
    const stored = draw([photo]);
    const sending = draw([{ piece: "local_media", kind: "image", url: "blob:photo", name: "photo.png", size: { width: 1200, height: 800 }, progress: 40 }]);
    for (const html of [stored, sending]) expect(html).toContain("--media-w: 1200px; --media-shape: 1.5");
    expect(sending).toMatch(/role="progressbar"[^>]*>40%</);
  });
});
