// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { prepareAgentText } from "../src/lib/markdown/agentText";
import { repairStreamingText } from "../src/lib/markdown/streamingText";
import { parseMarkdown } from "../src/lib/markdownPipeline";
import { createManagedMarkdownSurface } from "../src/lib/managedMarkdown";
import type { MarkdownTreeNode } from "../src/lib/markdown/contracts";
import { isManagedFile, resolveMarkdownHref, targetFromHref } from "../src/lib/filePreview";

function blocks(source: string): MarkdownTreeNode[] {
  return parseMarkdown(prepareAgentText(source)).children.filter((node) => node.type === "element");
}
function text(node: MarkdownTreeNode): string {
  const words = (each: MarkdownTreeNode): string =>
    each.type === "text" ? each.value ?? "" : each.tagName === "br" ? "\n" : (each.children ?? []).map(words).join("");
  return words(node).replace(/\n+/g, "\n").trim();
}
function elements(node: MarkdownTreeNode, tag: string): MarkdownTreeNode[] {
  const found: MarkdownTreeNode[] = [];
  const walk = (each: MarkdownTreeNode) => {
    if (each.tagName === tag) found.push(each);
    (each.children ?? []).forEach(walk);
  };
  (node.children ?? []).forEach(walk);
  return found;
}


function streamed() {
  document.body.insertAdjacentHTML("beforeend", '<div class="chat-thread"><article class="chat-a c2-streaming"><div></div></article></div>');
  const host = document.body.lastElementChild!.querySelector<HTMLElement>("article > div")!;
  const surface = createManagedMarkdownSurface(host, { mode: "read-only", linksStay: true });
  return { host, close: () => { surface.destroy(); host.closest(".chat-thread")!.remove(); }, draw: (source: string) => surface.update({ source, emptyText: "", depth: 0, visited: [] }) };
}
/** Chart and control identities count up for each mount. */
const drawn = (host: HTMLElement) => host.innerHTML.replace(/\b(chat-|bits-|c)\d+\b/g, "$1N");

const PIECES = [
  "The desk counts each box. It writes a list.\nThe list is short\nand clear.\n\n",
  "## Shelf `box_1`\n\n", "### Tight heading\nText under it with src/desk/list.ts:12 in it.\n\n",
  "- one\n- two\n\n", "- three\n\n- four\n\n", "* star\n\n", "1. first\n- inner\n- inner two\n2. second\n\n", "3. third\n\n", "Steps:\n2) two\n\n", "3) three\n\n",
  "12", " boxes left\n\n", "1", ". late item\n\n", "-", " late bullet\n\n", "- item\n\n  its second paragraph\n\n",
  "```ts\nconst a = 1;\n\nconst b = 2;\n```\n\n", "```\nopen fence\n\nText in it\n\n", "~~~\nother\n~~~\n\n", "````\n```\n\nInside\n````\n\n", "    indented code\n\n    more\n\n",
  "| a | b |\n|---|:-:|\n| 1 | long words in a cell |\n\n", "> quoted. Next.\n> more\n\n", "> - quoted item\n\n",
  "<div>\nraw\n</div>\n\n", "<!-- open\n\nstill open\n\n", "-->\n\n", "Title\n===\n\n", "***\n\n",
  "See [the note](https://example.test/a) and **bold", " words** here.\n\n", "A [ref] and a note[^1].\n\n", "[ref]: https://example.test/ref\n\n", "[^1]: The note.\n\n",
  "- [ ] open task\n- [x] done task\n\n", "Look at t_abcd2345 and `t_abcd2345`.\n\n", "\n\n", "\u00a0\nText after a hard space\n\n", "Windows line\r\n\r\nNext line\r\n\r\n",
];

function random(seed: number): () => number {
  return () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
}

describe("line breaks in agent text", () => {
  it("starts a new paragraph after a sentence, and keeps any other line on its own row", () => {
    const drawn = blocks("Made: the Ticket. It finds the video.\nModel: Codex, high.\nFrames:\n/files/tickets/t_dr3z8y22/artifacts/a.png\n/files/tickets/t_dr3z8y22/artifacts/b.png");
    expect(drawn.map((node) => node.tagName)).toEqual(["p", "p", "p"]);
    expect(text(drawn[0])).toBe("Made: the Ticket. It finds the video.");
    expect(text(drawn[2]).split("\n")).toEqual(["Frames:", "/files/tickets/t_dr3z8y22/artifacts/a.png", "/files/tickets/t_dr3z8y22/artifacts/b.png"]);
  });

  it("keeps a line inside its numbered item, and a sentence's next line as its own paragraph there", () => {
    const [list] = blocks("1. \"Know your highs\": adapt it.\n   Route: a design Ticket.\n2. Opening, two parts:\n   a. Polaroids.");
    expect(list.tagName).toBe("ol");
    const items = elements(list, "li");
    expect(items).toHaveLength(2);
    expect(elements(items[0], "p").map(text)).toEqual(["\"Know your highs\": adapt it.", "Route: a design Ticket."]);
    expect(text(items[1])).toBe("Opening, two parts:\na. Polaroids.");
  });

  it("leaves code blocks and written hard breaks as they are", () => {
    const source = "Run:\n\n```\nnpm ci\nnpm test\n```\n\nLine one  \nline two";
    expect(prepareAgentText(source)).toBe(source);
  });
});

describe("lists in agent text", () => {
  it("keeps a list's start number and starts a list under a label whatever its number", () => {
    const drawn = blocks("After the paywall\n5. The kite is off-centre.\n6. The placeholder.\nIdeas\n8. Charts against episodes.");
    expect(drawn.map((node) => node.tagName)).toEqual(["p", "ol", "p", "ol"]);
    expect(drawn[1].properties?.start).toBe(5);
    expect(drawn[3].properties?.start).toBe(8);
  });

  it("nests bullets written right under a numbered item, so the numbers run on", () => {
    const drawn = blocks("1. New Ticket.\n- Recording.\n- Review.\n\n2. The old Ticket.\n\n3. Up the chain:\n- one;\n- two.");
    expect(drawn.map((node) => node.tagName)).toEqual(["ol"]);
    const items = (drawn[0].children ?? []).filter((node) => node.tagName === "li");
    expect(items).toHaveLength(3);
    expect(elements(items[0], "ul")).toHaveLength(1);
    expect(elements(items[2], "li").map(text)).toEqual(["one;", "two."]);
  });

  it("ends a list at a line back at the margin", () => {
    const drawn = blocks("1. Remove only the stop part.\n2. Or revert the whole commit.\nWhich?");
    expect(drawn.map((node) => node.tagName)).toEqual(["ol", "p"]);
    expect(text(drawn[1])).toBe("Which?");
  });
});

describe("links in agent text", () => {
  it("opens disk links and Ticket addresses through Regular Staff, and links bare paths and Ticket ids", () => {
    const prepared = prepareAgentText([
      "Linking [design.html](file:///home/vps/Deployments/Panels/current/data/files/tickets/t_j9qwxwff/artifacts/design.html).",
      "Also [clip](file:///Users/someone/Library/Application%20Support/Panels/executor-typescript/artifacts/tickets/t_e33faqfu/artifacts/clip.mp4).",
      "Study: [How creators show apps](/tickets/t_3jx9ezjx), made as t_k8hwjfv9 and `t_f5u31k39`.",
      "Fixes are at the bottom: /files/tickets/t_d8pebrx5/artifacts/what-changes.html",
    ].join("\n\n"));
    expect(prepared).toContain("[design.html](/files/tickets/t_j9qwxwff/artifacts/design.html)");
    expect(prepared).toContain("[clip](/files/tickets/t_e33faqfu/artifacts/clip.mp4)");
    expect(prepared).toContain("[How creators show apps](#/workspace/t_3jx9ezjx)");
    expect(prepared).toContain("[t_k8hwjfv9](#/workspace/t_k8hwjfv9)");
    expect(prepared).toContain("[`t_f5u31k39`](#/workspace/t_f5u31k39)");
    expect(prepared).toContain("[/files/tickets/t_d8pebrx5/artifacts/what-changes.html](#/preview?");
  });

  it("makes a bare file path a plain link in its line, never a preview, whether the file is a picture or gone", () => {
    const paths = ["/files/tickets/t_dr3z8y22/artifacts/kite.png", "/files/tickets/t_dr3z8y22/artifacts/deleted-long-ago.mov"];
    const [paragraph] = blocks(`Frames:\n${paths.join("\n")}`);
    const links = elements(paragraph, "a");
    expect(links.map(text)).toEqual(paths);
    for (const [index, link] of links.entries()) {
      const href = String(link.properties?.href);
      expect(href).toMatch(/^#\/preview\?source=ticket&/);
      expect(href).toContain(encodeURIComponent(paths[index].split("/artifacts/")[1]));
      expect(isManagedFile(targetFromHref(resolveMarkdownHref(href)))).toBe(false);
    }
    expect(prepareAgentText("[the kite](/files/tickets/t_dr3z8y22/artifacts/kite.png)")).toBe("[the kite](/files/tickets/t_dr3z8y22/artifacts/kite.png)");
  });

  it("reads a link to a file Regular Staff cannot open as the file's name, and leaves ids inside paths and code, and ordinary words, alone", () => {
    const prepared = prepareAgentText("See [ChartEditor.swift](file:///Users/someone/repo/ChartEditor.swift) and `cat t_aaaaaaaa.log` in /tmp/t_bbbbbbbb/x.");
    expect(prepared).toBe("See `ChartEditor.swift` and `cat t_aaaaaaaa.log` in /tmp/t_bbbbbbbb/x.");

    // Ordinary words never become Ticket links (#1679). The server's IDs are eight characters and never hold the letters i, l or o.
    const words = "Set `t_position` and t_variable, then t_note, t_schedules, [notes](/tickets/t_politics) and t_k8hwjfv9x.";
    expect(prepareAgentText(words)).toBe(words);
    expect(isManagedFile(targetFromHref("/files/tickets/t_politics/artifacts/a.html"))).toBe(false);
    expect(isManagedFile(targetFromHref("/files/tickets/t_dr3z8y22/artifacts/a.html"))).toBe(true);
  });
});

describe("text still arriving", () => {
  it("closes what is open for now, so it reads as it will", () => {
    expect(repairStreamingText("- **Lost draft")).toBe("- **Lost draft**");
    expect(repairStreamingText("Run `npm")).toBe("Run `npm`");
    expect(repairStreamingText("Open [the design](/files/tick")).toBe("Open the design");
    expect(repairStreamingText("| a | b |\n|---|---|\n| 1 | 2 |\n| 3 ")).toBe("| a | b |\n|---|---|\n| 1 | 2 |");
    expect(repairStreamingText("```ts\nconst a = 1;")).toBe("```ts\nconst a = 1;\n```");
    // Risk: the blocks that stay in the page differ from the text drawn whole, for example a list that goes on after a blank line.
    for (let seed = 1; seed <= 12; seed++) {
      const next = random(seed * 7919);
      const source = Array.from({ length: 14 }, () => PIECES[Math.floor(next() * PIECES.length)]).join("");
      const live = streamed();
      for (let end = 0; end < source.length;) {
        end = Math.min(source.length, end + 1 + Math.floor(next() * 24));
        live.draw(source.slice(0, end));
        const whole = streamed();
        whole.draw(source.slice(0, end));
        expect(drawn(live.host), JSON.stringify(source.slice(0, end))).toBe(drawn(whole.host));
        whole.close();
      }
      live.close();
    }
    // Risk: a move of a new block into the page takes the colours off its code.
    const colours = new Map<string, Set<Range>>();
    vi.stubGlobal("Highlight", class extends Set<Range> {});
    vi.stubGlobal("CSS", { highlights: colours });
    // A browser empties a range when its block leaves its parent. This DOM does not, so note the parent.
    const parentOf = (node: Node) => node.parentElement!.closest("[data-markdown-code]")!.parentNode;
    const placedIn = new Map<Range, Node | null>();
    vi.spyOn(document, "createRange").mockImplementation(() => {
      const range = new Range();
      const setStart = range.setStart.bind(range);
      range.setStart = (node, at) => { placedIn.set(range, parentOf(node)); setStart(node, at); };
      return range;
    });
    const { host, draw, close } = streamed();
    draw("- one\n\n- two\n\n```ts\nconst a = 1;\n```\n\n* three\n* four\n\nLast words\nare");
    const kept = [host.querySelector("ul"), host.querySelector("pre")];
    draw("- one\n\n- two\n\n```ts\nconst a = 1;\n```\n\n* three\n* four\n\nLast words\nare here.");
    expect(host.querySelector("ul") === kept[0] && host.querySelector("pre") === kept[1]).toBe(true);
    expect([...host.querySelectorAll("ul")].map((list) => list.classList.contains("cv-list-spaced"))).toEqual([true, false]);
    const coloured = (kind: string) => [...colours.get(`panels-code-${kind}`) ?? []]
      .map((range) => parentOf(range.startContainer) === placedIn.get(range) ? range.toString() : "");
    draw("- one\n\n- two\n\n```ts\nconst a = 1;\n```\n\n* three\n* four\n\nLast words\nare here.\n\n```ts\nconst b = 2");
    expect(coloured("number")).toEqual(["1", "2"]);
    draw("- one\n\n- two\n\n```ts\nconst a = 1;\n```\n\n* three\n* four\n\nLast words\nare here.\n\n```ts\nconst b = 23;\n```\n\nEnd.");
    expect(coloured("number")).toEqual(["1", "23"]);
    expect(coloured("keyword")).toEqual(["const", "const"]);
    draw("- one\n\n- two\n\n```ts\nconst a = 1;\n```\n\n* three\n* four\n\nLast words\nare here.\n\n```ts\nconst b = 23;\n```\n\nEnd.\n\n> ```ts\n> const c = 4;\n> ```\n\n- five\n\n  ```ts\n  const d = 5;\n  ```");
    expect(coloured("number")).toEqual(["1", "23", "4", "5"]);
    draw("Other words.\n\nLast words\n");
    expect(host.textContent).toBe("Other words.\nLast words");
    close();
  }, 30_000);

  it("drops a bold mark with nothing in it yet, which would otherwise draw a rule", () => {
    expect(repairStreamingText("- **")).toBe("- ");
    expect(repairStreamingText("Done **well** now")).toBe("Done **well** now");
  });
});
