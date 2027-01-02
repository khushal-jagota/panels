import { Extension } from "@tiptap/core";
import { DOMSerializer, Fragment, Slice, type Node, type Schema } from "@tiptap/pm/model";
import { NodeSelection, Plugin, type EditorState } from "@tiptap/pm/state";
import { dropPoint } from "@tiptap/pm/transform";
import type { EditorView } from "@tiptap/pm/view";
import { page_words, write_markdown, type PageDocument } from "../../../../server/shared/page_blocks/index.ts";
import { read_markdown } from "../../../../server/shared/page_blocks/read_markdown.ts";
import { cleanPastedHtml, hasWords } from "./cleanPastedHtml";
import type { PageWordsHost } from "./contracts";
import { fileArrivals, placeFiles } from "./fileArrivals";
import { moveBlock } from "./moveBlock";
import { thingAttributes, thingOf } from "./thingNodes";

const looksLikeMarkdown = (text: string): boolean =>
  /^(#{1,3} |[-*+] |\d+[.)] |> |```|\|.+\|)/m.test(text) || /\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|!?\[[^\]\n]+\]\([^)\s]+\)/.test(text);

const isInCell = ({ selection: { $from } }: EditorState): boolean => $from.node(-1)?.type.spec.tableRole?.endsWith("cell") ?? false;

/** The words of many blocks as the lines of one paragraph, for a cell. */
function oneParagraph(slice: Slice, schema: Schema): Slice {
  const nodes: Node[] = [];
  slice.content.descendants(node => {
    if (!node.isTextblock) return true;
    if (nodes.length) nodes.push(schema.nodes.hardBreak!.create());
    if (!node.type.spec.code) node.content.forEach(child => void nodes.push(child));
    else node.textContent.split("\n").forEach((line, index) => {
      if (index) nodes.push(schema.nodes.hardBreak!.create());
      if (line) nodes.push(schema.text(line));
    });
    return false;
  });
  return new Slice(Fragment.from(nodes), 0, 0);
}

/** The place between two top blocks that is the nearest one to the pointer. */
function edgeAt(view: EditorView, { clientX, clientY }: DragEvent): number {
  const pos = view.posAtCoords({ left: clientX, top: clientY })?.pos ?? view.state.doc.content.size;
  const $pos = view.state.doc.resolve(pos);
  if (!$pos.depth) return pos;
  const box = (view.nodeDOM($pos.before(1)) as HTMLElement).getBoundingClientRect();
  return clientY > (box.top + box.bottom) / 2 ? $pos.after(1) : $pos.before(1);
}

/** What another app gets: the name and the address of each thing, which our page does not hold. */
function copiedHtml(schema: Schema, { things }: PageWordsHost): DOMSerializer {
  const { thing_link, thing_block, ...nodes } = DOMSerializer.nodesFromSchema(schema);
  const named = (node: Node) => {
    const thing = thingOf(node.attrs);
    return ["a", { href: new URL(things.address_of(thing), document.baseURI).href }, things.name_of(thing)] as const;
  };
  return new DOMSerializer({
    ...nodes,
    thing_link: node => { const [, attributes] = thing_link!(node) as any; const [tag, link, name] = named(node); return [tag, { ...attributes, ...link }, name]; },
    thing_block: node => { const [tag, attributes] = thing_block!(node) as any; return [tag, attributes, named(node)]; }
  }, DOMSerializer.marksFromSchema(schema));
}

/** All that comes into the text or leaves it: paste, drop, copy. */
export const intake = (host: PageWordsHost) => Extension.create({
  name: "intake",
  // Before the plugins of Tiptap that also read a paste.
  priority: 1100,
  addProseMirrorPlugins() {
    const { schema } = this.editor;
    const { things, keepFile } = host;

    const asMarkdown = (text: string) => Slice.maxOpen(schema.nodeFromJSON(read_markdown(text, things)).content);
    const insert = (view: EditorView, slice: Slice) => {
      view.dispatch(view.state.tr.replaceSelection(slice).scrollIntoView().setMeta("paste", true).setMeta("uiEvent", "paste"));
      return true;
    };

    return [fileArrivals(), new Plugin({
      props: {
        clipboardSerializer: copiedHtml(schema, host),
        clipboardTextSerializer: slice => page_words({ type: "doc", content: slice.content.toJSON() ?? [] } as PageDocument, things.name_of).map(({ text }) => text).join("\n"),
        transformPastedHTML: html => cleanPastedHtml(html, things),

        handlePaste(view, { clipboardData: data }, slice) {
          const { state } = view;
          if (!data || state.selection.$from.parent.type.spec.code) return false;
          const text = data.getData("text/plain");
          const html = data.getData("text/html");
          const files = [...data.files];
          if (files.length && keepFile && !hasWords(html)) {
            const { $from } = state.selection;
            placeFiles(view, files, $from.depth ? $from.parent.content.size ? $from.after(1) : $from.before(1) : $from.pos, keepFile);
            return true;
          }
          const thing = things.read_address(text.trim());
          if (thing) {
            const { from, to, empty } = state.selection;
            view.dispatch(empty
              ? state.tr.replaceSelectionWith(schema.nodes.thing_link!.create(thingAttributes(thing)), false).scrollIntoView()
              : state.tr.addMark(from, to, schema.marks.link!.create({ href: text.trim() })));
            return true;
          }
          const mode = codeLanguage(data);
          const fromMarkdown = (mode === undefined ? !html : /^(markdown|plaintext|mdx)$/.test(mode)) && looksLikeMarkdown(text);
          const pasted = fromMarkdown ? asMarkdown(text) : slice;
          if (isInCell(state) && !isTable(pasted, html)) return insert(view, oneParagraph(pasted, schema));
          return fromMarkdown && insert(view, pasted);
        },

        handleDrop(view, event, slice, moved) {
          const files = [...event.dataTransfer?.files ?? []];
          if (files.length) {
            if (keepFile) placeFiles(view, files, edgeAt(view, event), keepFile);
            return true;
          }
          const at = view.posAtCoords({ left: event.clientX, top: event.clientY })?.pos;
          if (at === undefined) return false;
          const dragged = moved && view.dragging && (view.dragging as { node?: NodeSelection }).node;
          if (dragged && dragged.node.isBlock) {
            const place = dropPoint(view.state.doc, at, slice);
            const tr = place === null ? null : moveBlock(view.state, dragged.from, place);
            if (tr) view.dispatch(tr.setMeta("uiEvent", "drop"));
            view.focus();
            return true;
          }
          const thing = !view.dragging && things.read_address(event.dataTransfer?.getData("text/uri-list").trim() ?? "");
          if (!thing) return false;
          view.dispatch(view.state.tr.insert(at, [schema.nodes.thing_link!.create(thingAttributes(thing)), schema.text(" ")]).setMeta("uiEvent", "drop"));
          view.focus();
          return true;
        }
      }
    })];
  }
});

// In a cell, ProseMirror also puts plain paragraphs into cells, so the HTML must say it too.
const isTable = ({ content: { firstChild } }: Slice, html: string): boolean => Boolean(firstChild?.type.spec.tableRole) && /<t[dhr]\b/i.test(html);

/** VS Code names the language of the words that it copies. */
function codeLanguage(data: DataTransfer): string | undefined {
  const source = data.getData("vscode-editor-data");
  return source ? (JSON.parse(source) as { mode?: string }).mode ?? "plaintext" : undefined;
}

/** The page for other apps, with its name as the title. */
export function markdownOf(name: string, page: PageDocument, { things }: PageWordsHost): string {
  const title = { type: "heading" as const, attrs: { level: 1 }, content: name ? [{ type: "text" as const, text: name }] : [] };
  return write_markdown({ ...page, content: name ? [title, ...page.content] : page.content }, things);
}
