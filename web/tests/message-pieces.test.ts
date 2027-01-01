import { render } from "svelte/server";
import { describe, expect, it } from "vitest";
import MessagePieces from "../src/components/conversation/MessagePieces.svelte";
import { messageParts, type DrawnPiece, type PartsOptions } from "../src/lib/conversation/messageParts";
import { pictureBoxes, STRIP_GAP } from "../src/lib/pictureStrip";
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
      `Here it is.

[The page](</files/tickets/t_abcd1234/artifacts/a%20page.png>) · [Picture 2](</files/tickets/t_abcd1234/artifacts/b.png>)

And the rest:`,
      "file: Load times | CSV",
      "page: Prototype | Page",
      "web: The change | example.com",
      "web: https://example.com/a?b=c | example.com",
      "image,image: The page,b.png"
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
      "[A picture](/files/tickets/t_abcd1234/artifacts/a.png)",
      "/files/tickets/t_abcd1234/artifacts/a.mp4",
      "> [One](https://example.com)",
      "| a |\n| - |\n| [One](https://example.com) |",
      "```\n[One](https://example.com)\n![One](https://example.com/a.png)\n```",
      "[A Ticket](#/workspace/t_abcd1234)"
    ]) expect(parts(text), text).toEqual([{ part: "words", texts: [{ at: 0, text }] }]);
  });

  it("leaves the punctuation after a bare address out of the address", () => {
    for (const end of [".", ",", "!"]) {
      expect(parts(`Read this:\nhttps://example.com/a${end}`)[1], end).toMatchObject({ part: "card", card: { title: "https://example.com/a", open: "https://example.com/a" } });
    }
  });

  // Risk: a picture that leaves the words takes a word with it, or leaves the reader without its place.
  it("takes every picture out of the words and keeps its place", () => {
    const picture = (name: string) => `![${name}](https://example.com/${name.toLowerCase()}.png)`;
    const link = (words: string, name = words) => `[${words}](<https://example.com/${name.toLowerCase()}.png>)`;
    for (const [text, words] of [
      // The words just before it name it.
      [`**1. Radio**\n\n${picture("Radio")}\n\nFrom 1958.\n\n**2. a harp**\n\n${picture("Harp")}`, `**1. ${link("Radio")}**\n\nFrom 1958.\n\n**2. a ${link("harp", "Harp")}**`],
      // Another word, a link and code do not name it.
      [`Radios and \`Radio\`:\n${picture("Radio")}\nDone.`, `Radios and \`Radio\`:\n\n${link("Radio")}\n\nDone.`],
      [`${picture("Radio")}\nThe radio.`, "The radio."],
      [`See ${picture("Radio")} here.`, `See ${link("Radio")} here.`],
      [`- One\n- ${picture("Radio")}`, `- One\n- ${link("Radio")}`],
      [`| a |\n| - |\n| ${picture("Radio")} |`, `| a |\n| - |\n| ${link("Radio")} |`],
      ["[![Badge](https://example.com/radio.png)](https://example.com)", "[Badge](https://example.com)"]
    ]) expect(read(text!)[0], text).toBe(words);
    expect(read(picture("Radio"))).toEqual(["image: Radio"]);
    expect(read("Read [the page][1].\n![](https://example.com/a.png)\nDone.\n\n[1]: https://example.com")[0]).toBe(
      "Read [the page][1].\n\n[Picture 1](<https://example.com/a.png>)\n\nDone.\n\n[1]: https://example.com");
    expect(read([{ piece: "text", text: "Before." }, photo, { piece: "text", text: "After." }])).toEqual([
      "Before.\n\n[Picture 1](</api/conversation/conversations/c/files/i1>) + After.", "image: photo.png"
    ]);
  });

  it("draws a linked file of a conversation as the server names it, and as a file when it is not a picture", () => {
    const line = `![Walkthrough](${CHAT_FILE})`;
    const video = parts(line, { links: () => ({ kind: "video", width: 640, height: 360 }) })[0];
    expect(video).toMatchObject({ part: "media", items: [{ kind: "video", label: "Walkthrough", size: { width: 640, height: 360 } }] });
    expect(read(line.slice(1))).toEqual(["file: Walkthrough | File"]);
  });

  it("puts the User's own files above the words, and the pictures of a message in one part", () => {
    const content: DrawnPiece[] = [{ piece: "text", text: "Use these." }, photo, csv];
    expect(read(content)).toEqual(["Use these.\n\n[Picture 1](</api/conversation/conversations/c/files/i1>)", "file: export.csv | CSV, 1.7 KB", "image: photo.png"]);
    expect(read(content, { attachmentsFirst: true })).toEqual(["file: export.csv | CSV, 1.7 KB", "Use these.", "image: photo.png"]);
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

// Risk: pictures that end exactly at the edge look like the whole row.
describe("the boxes of a strip", () => {
  it("shows a part of the next picture at each width, cuts only a very long picture, and makes none larger than itself", () => {
    const shapes = [[1600, 1000], [1170, 2532], [1200, 800], [1000, 1000], [2400, 600]].map(([width, height]) => ({ width: width!, height: height! }));
    for (let from = 0; from < shapes.length; from += 1) for (let clip = 240; clip <= 1000; clip += 1) {
      const sizes = [...shapes.slice(from), ...shapes.slice(0, from)];
      const boxes = pictureBoxes(sizes, clip, clip);
      expect(new Set(boxes.map(box => box.height)).size).toBe(1);
      let start = 0;
      const cut = boxes.some(({ width }) => {
        const seen = clip - start;
        start += width + STRIP_GAP;
        return seen >= 20 && width - seen >= 20;
      });
      expect(cut || start - STRIP_GAP <= clip, `${from} at ${clip}`).toBe(true);
      boxes.forEach((box, at) => expect(Math.abs(box.width / box.height - sizes[at]!.width / sizes[at]!.height)).toBeLessThan(.12));
    }
    const phone = { width: 540, height: 960 };
    const wide = { width: 960, height: 540 };
    expect(pictureBoxes([phone, phone], 700, 700).map(box => box.height)).toEqual([240, 240]);
    expect(pictureBoxes([phone, null], 700, 700).map(box => box.height)).toEqual([160, 160]);
    expect(pictureBoxes([wide, phone], 250, 250, true).map(box => box.height)).toEqual([141, 141]);
    expect(pictureBoxes([wide, { width: 64, height: 64 }], 700, 700).map(box => box.height)).toEqual([160, 64]);
    expect(pictureBoxes([{ width: 1000, height: 5000 }], 700, 700)).toEqual([{ width: 101, height: 240, cut: true }]);
    expect(pictureBoxes([{ width: 64, height: 64 }], 700, 700)).toEqual([{ width: 64, height: 64, cut: false }]);
  });

  it("is there before the picture loads, and the picture that is sending shows its percent on it", () => {
    const draw = (content: DrawnPiece[]) => render(MessagePieces, { props: { bubble: true, conversationId: "c", content } }).body;
    // Keep both pairs independent and leave an unmatched picture available to open.
    const before = { ...photo, caption: "Compare before" };
    const after = { ...csv, media_type: "image/png", file_name: "after.png", caption: "Compare after" };
    const compared = draw([before, after, before, after, before]);
    expect(compared.match(/type="range"/g)).toHaveLength(2);
    expect(compared.replace(/<!--.*?-->/g, "")).toMatch(/<figcaption[^>]*>Compare before/);
    const stored = draw([photo]);
    const sending = draw([{ piece: "local_media", kind: "image", url: "blob:photo", name: "photo.png", size: { width: 1200, height: 800 }, progress: 40 }]);
    for (const html of [stored, sending]) expect(html).toMatch(/<figure[^>]*width: 240px[^]*height: 160px/);
    expect(sending).toMatch(/role="progressbar"[^>]*>40%</);
  });
});
