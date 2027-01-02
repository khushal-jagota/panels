// @vitest-environment happy-dom
import type { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { page_words, type PageDocument } from "../../server/shared/page_blocks/index.ts";
import type { PageWordsHost } from "../src/lib/pageWords";
import { createEditor } from "../src/lib/pageWords/createEditor";
import { moveBlock } from "../src/lib/pageWords/moveBlock";
import { TypedMenu } from "../src/lib/pageWords/typedMenu.svelte";

const nothing = (() => {}) as unknown as PageWordsHost["ThingLink"] & PageWordsHost["ThingBlock"];
const host: PageWordsHost = {
  things: { name_of: ({ id }) => `Name of ${id}`, address_of: ({ kind, id }) => `#/docs/${kind}/${id}`, read_address: () => null },
  ThingLink: nothing,
  ThingBlock: nothing,
  open() {}
};
let editor: Editor;
const open = (text: PageDocument) => editor = createEditor({ element: document.body, text, editable: true, host, context: new Map(), menu: new TypedMenu() });
afterEach(() => editor.destroy());

const line = (text: string, type = "text") => ({ type: "paragraph", content: [{ type, text }] });
const cell = (text: string, type = "tableCell") => ({ type, content: [line(text)] });
const page = {
  type: "doc",
  content: [
    { type: "heading", attrs: { id: "a", level: 2 }, content: [{ type: "text", text: "Plan" }] },
    { type: "paragraph", attrs: { id: "b" }, content: [
      { type: "text", marks: [{ type: "bold" }], text: "Ask " }, { type: "thing_link", attrs: { kind: "page", thing: "mina", part: null } }
    ] },
    { type: "bulletList", attrs: { id: "c" }, content: [
      { type: "listItem", content: [line("one"), { type: "bulletList", attrs: { id: "d" }, content: [{ type: "listItem", content: [line("in one")] }] }] },
      { type: "listItem", content: [line("two")] }
    ] },
    { type: "taskList", attrs: { id: "e" }, content: [{ type: "taskItem", attrs: { checked: true }, content: [line("done")] }] },
    { type: "blockquote", attrs: { id: "f" }, content: [line("said")] },
    { type: "table", attrs: { id: "g" }, content: [{ type: "tableRow", content: [cell("Who", "tableHeader"), cell("Day", "tableHeader")] }, { type: "tableRow", content: [cell("Mina"), cell("Friday")] }] },
    { type: "codeBlock", attrs: { id: "h" }, content: [{ type: "text", text: "a = 1" }] },
    { type: "horizontalRule", attrs: { id: "i" } },
    { type: "thing_block", attrs: { id: "j", kind: "file", thing: "desk", part: null, description: null } }
  ]
} as unknown as PageDocument;

const blank = { type: "doc", content: [{ type: "paragraph" }] } as PageDocument;
const withoutIds = (text: PageDocument) => JSON.parse(JSON.stringify(text, (key, value: unknown) => key === "id" ? undefined : value)) as unknown;

const words = (text: PageDocument) => page_words(text, host.things.name_of).flatMap(({ text: each }) => each.split(/\s+/)).filter(Boolean).sort();
const now = () => editor.getJSON() as PageDocument;
const cells = () => {
  const found: string[] = [];
  editor.state.doc.descendants(node => { if (node.type.spec.tableRole?.endsWith("cell")) found.push(node.textBetween(0, node.content.size, "|", "|")); });
  return found;
};

describe("the text of a page in a window", () => {
  it("opens a page without a change", () => {
    open(page);
    const opened = editor.schema.nodeFromJSON(page);
    opened.check();
    expect(now()).toEqual(opened.toJSON());
  });

  it("keeps a pasted cell as one cell with all its words", () => {
    open(blank);
    editor.view.pasteHTML("<table><tr><td><p>one</p><p>two</p></td><td><ul><li>x</li><li>y</li></ul></td></tr></table>");
    expect(cells()).toEqual(["one|two", "x|y"]);
  });

  it("keeps a cell of another ProseMirror editor as one cell", () => {
    open(blank);
    editor.view.pasteHTML('<table data-pm-slice="0 0 []"><tbody><tr><td><p>one</p><p>two</p></td><td><p>three</p></td></tr></tbody></table>');
    expect(cells()).toEqual(["one|two", "three"]);
  });

  it("keeps the check of each pasted to-do", () => {
    open(blank);
    editor.view.pasteHTML('<ul><li><input type="checkbox"> open</li><li><input type="checkbox" checked> done</li><li><input type="checkbox"> later</li></ul>');
    const checks: [string, boolean][] = [];
    editor.state.doc.descendants(node => { if (node.type.name === "taskItem") checks.push([node.textContent.trim(), node.attrs.checked]); });
    expect(checks).toEqual([["open", false], ["done", true], ["later", false]]);
  });

  it("gives its own copy back as it was", () => {
    open(page);
    const { dom } = editor.view.serializeForClipboard(editor.state.doc.slice(0, editor.state.doc.content.size));
    const copied = withoutIds(now());
    editor.destroy();
    open(blank);
    editor.view.pasteHTML(dom.innerHTML);
    expect(withoutIds(now())).toEqual(copied);
  });

  it("keeps words in the cell that they are pasted into", () => {
    open({ type: "doc", content: [{ type: "table", content: [{ type: "tableRow", content: [cell("a"), cell("b")] }] }] } as unknown as PageDocument);
    editor.commands.setTextSelection(5);
    const clipboardData = new DataTransfer();
    clipboardData.setData("text/plain", "one\n\ntwo");
    editor.view.pasteText("one\n\ntwo", new ClipboardEvent("paste", { clipboardData }));
    expect(cells()).toEqual(["aone|two", "b"]);
  });

  it("loses no word when a block moves", () => {
    open(page);
    const { state } = editor;
    const blocks: number[] = [];
    const places: number[] = [];
    state.doc.descendants((node, pos, parent) => {
      if (parent === state.doc || node.type.name.endsWith("Item")) { blocks.push(pos); places.push(pos, pos + node.nodeSize); }
    });
    for (const from of blocks) for (const at of places) {
      const moved = moveBlock(state, from, at);
      if (!moved) continue;
      moved.doc.check();
      expect(words(moved.doc.toJSON() as PageDocument), `${from} to ${at}`).toEqual(words(page));
    }
  });
});
