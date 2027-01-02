import { Node, type NodeViewRenderer } from "@tiptap/core";
import { mount, unmount } from "svelte";
import { page_definition } from "../../../../server/shared/page_blocks/index.ts";
import type { PageThing, PageWordsHost } from "./contracts";

const attributes = (names: object) => Object.fromEntries(Object.keys(names).map(name => [name, { parseHTML: () => null }]));

export const thingOf = ({ kind, thing, part }: Record<string, any>): PageThing => ({ kind, id: thing, part });
export const thingAttributes = ({ kind, id, part }: PageThing) => ({ kind, thing: id, part });

/** The two places of a thing in a page: a link in a line, and a block. The host draws both. */
export function thingNodes(host: PageWordsHost, context: Map<unknown, unknown>): Node[] {
  const link: NodeViewRenderer = ({ node }) => {
    const dom = document.createElement("span");
    dom.className = "thing-link";
    const view = mount(host.ThingLink, { target: dom, context, props: { thing: thingOf(node.attrs) } });
    return { dom, ignoreMutation: () => true, stopEvent: notDrag, destroy: () => void unmount(view) };
  };
  const block: NodeViewRenderer = ({ node, getPos, editor }) => {
    const dom = document.createElement("div");
    dom.className = "thing-block";
    dom.contentEditable = "false";
    const showAsLink = () => {
      const at = getPos();
      if (at === undefined) return;
      const words = node.attrs.description ? ` ${node.attrs.description}` : " ";
      editor.chain().focus().insertContentAt({ from: at, to: at + node.nodeSize }, {
        type: "paragraph",
        content: [{ type: "thing_link", attrs: thingAttributes(thingOf(node.attrs)) }, { type: "text", text: words }]
      }).run();
    };
    const view = mount(host.ThingBlock, { target: dom, context, props: {
      thing: thingOf(node.attrs), description: node.attrs.description,
      showAsLink: editor.isEditable ? showAsLink : undefined
    } });
    return { dom, ignoreMutation: () => true, stopEvent: notDrag, destroy: () => void unmount(view) };
  };
  return ([["thing_link", link], ["thing_block", block]] as const).map(([name, view]) => {
    const { attrs, parseDOM, toDOM } = page_definition.nodes[name];
    return Node.create({
      name,
      addAttributes: () => attributes(attrs!),
      parseHTML: () => parseDOM as any,
      renderHTML: ({ node }) => toDOM!(node) as any,
      addNodeView: () => view
    });
  });
}

/** A press in a thing is for the thing, and a drag moves it in the text. */
const notDrag = ({ type }: Event) => !/^(drag|drop)/.test(type);
