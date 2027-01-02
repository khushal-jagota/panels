import { Editor, Extension, InputRule } from "@tiptap/core";
import { Dropcursor, Gapcursor, Placeholder, UndoRedo } from "@tiptap/extensions";
import { TextSelection } from "@tiptap/pm/state";
import { page_definition, type PageDocument } from "../../../../server/shared/page_blocks/index.ts";
import type { PageWordsHost } from "./contracts";
import { intake } from "./intake";
import { moveUpOrDown } from "./moveBlock";
import { textExtensions } from "./pageSchema";
import { thingNodes } from "./thingNodes";
import { typedBlocks, type TypedMenu } from "./typedMenu.svelte";

const keys = Extension.create({
  name: "pageKeys",
  // Before the list and the table, which also read Enter.
  priority: 900,
  addKeyboardShortcuts() {
    const { editor } = this;
    const move = (way: -1 | 1) => () => {
      const tr = moveUpOrDown(editor.state, way);
      if (tr) editor.view.dispatch(tr);
      return true;
    };
    return {
      "Alt-ArrowUp": move(-1),
      "Alt-ArrowDown": move(1),
      "Mod-Enter": () => editor.isActive("taskItem") && editor.commands.updateAttributes("taskItem", { checked: !editor.getAttributes("taskItem").checked }),
      // A cell holds one paragraph, so Enter starts a new line in it.
      Enter: () => editor.isActive("table") && editor.commands.setHardBreak()
    };
  },
  addInputRules() {
    // "- " has made a bullet of the line already when "[ ] " follows. The other lines stay bullets.
    return [new InputRule({
      find: /^\[([ xX])\] $/,
      handler: ({ state, range, match }) => {
        if (state.selection.$from.node(-1)?.type.name !== "listItem") return null;
        const { tr } = state;
        const { taskList, taskItem } = state.schema.nodes;
        tr.delete(range.from, range.to);
        const { $from } = tr.selection;
        const list = $from.node(-2);
        const index = $from.index(-2);
        if (index < list.childCount - 1) tr.split($from.after(-1));
        if (index > 0) tr.split($from.before(-1));
        const $line = tr.selection.$from;
        const at = $line.before(-2);
        tr.replaceWith(at, $line.after(-2), taskList!.create(null, taskItem!.create({ checked: match[1] !== " " }, $line.node(-1).content)));
        tr.setSelection(TextSelection.near(tr.doc.resolve(at + 3)));
        if (tr.doc.resolve(at).nodeBefore?.type === taskList) tr.join(at);
      }
    })];
  }
});

export function createEditor({ element, text, editable, host, context, menu }: {
  element: HTMLElement;
  text: PageDocument;
  editable: boolean;
  host: PageWordsHost;
  context: Map<unknown, unknown>;
  menu: TypedMenu;
}): Editor {
  return new Editor({
    element,
    content: text,
    editable,
    injectCSS: false,
    // The home and each window must read the same page.
    schemaSpec: page_definition,
    extensions: [
      ...textExtensions, ...thingNodes(host, context), keys, intake(host), typedBlocks(menu, host),
      UndoRedo, Gapcursor, Dropcursor.configure({ color: "var(--accent-bright)", width: 2 }),
      Placeholder.configure({
        placeholder: ({ node, editor }) => node.type.name === "heading" ? "Heading" : editor.isEmpty ? "Write, or type / for more" : "Type /",
        showOnlyCurrent: true
      })
    ],
    editorProps: {
      attributes: { "aria-label": "Text of the page", "aria-multiline": "true", role: "textbox", spellcheck: "false" },
      handleClickOn: (_view, _pos, _node, _nodePos, event) => openLink(event, host)
    }
  });
}

function openLink(event: MouseEvent, { things, open }: PageWordsHost): boolean {
  const href = (event.target as Element).closest("a[href]")?.getAttribute("href");
  if (!href || event.button !== 0 || event.shiftKey || event.altKey) return false;
  const thing = things.read_address(href);
  if (thing) open(thing);
  else window.open(href, "_blank", "noopener");
  return true;
}
