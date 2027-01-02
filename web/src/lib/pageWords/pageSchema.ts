import type { AnyExtension, Mark, Node } from "@tiptap/core";
import Blockquote from "@tiptap/extension-blockquote";
import Bold from "@tiptap/extension-bold";
import Code from "@tiptap/extension-code";
import CodeBlock from "@tiptap/extension-code-block";
import Document from "@tiptap/extension-document";
import HardBreak from "@tiptap/extension-hard-break";
import Heading from "@tiptap/extension-heading";
import HorizontalRule from "@tiptap/extension-horizontal-rule";
import Italic from "@tiptap/extension-italic";
import Link from "@tiptap/extension-link";
import { BulletList, ListItem, ListKeymap, OrderedList, TaskItem, TaskList } from "@tiptap/extension-list";
import Paragraph from "@tiptap/extension-paragraph";
import Strike from "@tiptap/extension-strike";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import Text from "@tiptap/extension-text";
import { is_safe_href, page_definition, type PageMarkName, type PageNodeName } from "../../../../server/shared/page_blocks/index.ts";

/** A new block gets its own id from the home, and the next to-do is open. */
const notOnSplit = new Set(["id", "checked"]);

function attributesOf(attrs: Record<string, unknown> = {}) {
  return Object.fromEntries(Object.keys(attrs).map(name => [name, {
    keepOnSplit: !notOnSplit.has(name),
    // The rules of the definition read all attributes. Tiptap would also read an `id` of the pasted page.
    parseHTML: () => null
  }]));
}

/** The commands and keys of Tiptap, with the HTML of our own definition. */
function node(extension: Node<any>): Node {
  const { attrs, parseDOM, toDOM } = page_definition.nodes[extension.name as PageNodeName];
  return extension.extend({
    addAttributes: () => attributesOf(attrs),
    ...(parseDOM && { parseHTML: () => parseDOM }),
    ...(toDOM && { renderHTML: ({ node: { attrs } }: { node: { attrs: Record<string, unknown> } }) => toDOM({ attrs }) })
  } as object);
}
function mark(extension: Mark<any>): Mark {
  const { attrs, parseDOM, toDOM } = page_definition.marks[extension.name as PageMarkName];
  return extension.extend({
    addAttributes: () => attributesOf(attrs),
    parseHTML: () => parseDOM,
    renderHTML: ({ mark: { attrs } }: { mark: { attrs: Record<string, unknown> } }) => toDOM({ attrs })
  } as object);
}

/** A wide table scrolls by itself, and the page does not. */
const ScrollingTable = Table.extend({
  addNodeView: () => () => {
    const dom = document.createElement("div");
    dom.className = "table-scroller";
    const contentDOM = dom.appendChild(document.createElement("table")).appendChild(document.createElement("tbody"));
    return { dom, contentDOM };
  }
});

/** All that a page can hold, but things: `thingNodes.ts` adds these. */
export const textExtensions: AnyExtension[] = [
  ...[
    Document, Paragraph, Text, HardBreak, HorizontalRule, Blockquote, CodeBlock,
    Heading.configure({ levels: [1, 2, 3] }),
    BulletList, OrderedList, ListItem, TaskList, TaskItem.configure({ nested: true }),
    ScrollingTable, TableRow, TableHeader, TableCell
  ].map(node),
  ...[Bold, Italic, Strike, Code, Link.configure({ openOnClick: false, defaultProtocol: "https", isAllowedUri: is_safe_href })].map(mark),
  ListKeymap
];
