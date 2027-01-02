import type { Command, Editor, Range } from "@tiptap/core";
import { TextSelection } from "@tiptap/pm/state";
import type { IconName, PageWordsHost } from "./contracts";
import { placeFiles } from "./fileArrivals";
import { thingAttributes } from "./thingNodes";

export interface TypedChoice {
  id: string;
  name: string;
  icon: IconName;
  /** The Markdown sign that does the same while you type. */
  sign?: string;
  /** Stands in a line, so it also fits into a cell. */
  inLine?: boolean;
  run: (editor: Editor, range: Range) => void;
}

function pickFiles(): Promise<File[]> {
  return new Promise(resolve => {
    const input = Object.assign(document.createElement("input"), { type: "file", multiple: true });
    input.onchange = () => resolve([...input.files ?? []]);
    input.click();
  });
}

/** The cursor goes behind a new block, also at the end of the page. */
const writeBelow: Command = ({ tr }) => {
  const { to } = tr.selection;
  if (!tr.doc.resolve(to).nodeAfter) tr.insert(to, tr.doc.type.schema.nodes.paragraph!.create());
  tr.setSelection(TextSelection.near(tr.doc.resolve(to + 1)));
  return true;
};

export function blockChoices({ newPage, newList, keepFile, open }: PageWordsHost): TypedChoice[] {
  const turn = (change: (chain: ReturnType<Editor["chain"]>) => ReturnType<Editor["chain"]>) => (editor: Editor, range: Range) =>
    void change(editor.chain().focus().deleteRange(range)).run();
  return [
    { id: "text", name: "Text", icon: "text", run: turn(chain => chain.setParagraph()) },
    { id: "todo", name: "To-do", icon: "todo", sign: "[ ]", run: turn(chain => chain.toggleTaskList()) },
    { id: "h1", name: "Large heading", icon: "h1", sign: "#", run: turn(chain => chain.setHeading({ level: 1 })) },
    { id: "h2", name: "Heading", icon: "h2", sign: "##", run: turn(chain => chain.setHeading({ level: 2 })) },
    { id: "ul", name: "Bullets", icon: "bullets", sign: "-", run: turn(chain => chain.toggleBulletList()) },
    { id: "ol", name: "Numbers", icon: "numbers", sign: "1.", run: turn(chain => chain.toggleOrderedList()) },
    ...newList ? [{ id: "list", name: "List of pages", icon: "list", run: (editor: Editor, range: Range) => {
      const list = newList();
      editor.chain().focus().deleteRange(range).insertContent({ type: "thing_block", attrs: thingAttributes(list) }).command(writeBelow).run();
    } } as const] : [],
    ...newPage ? [{ id: "page", name: "Page inside this one", icon: "page", inLine: true, run: (editor: Editor, range: Range) => {
      const page = newPage();
      editor.chain().focus().insertContentAt(range, [{ type: "thing_link", attrs: thingAttributes(page) }, { type: "text", text: " " }]).run();
      open(page);
    } } as const] : [],
    ...keepFile ? [{ id: "file", name: "Picture, video or file", icon: "file", run: (editor: Editor, range: Range) => {
      editor.chain().focus().deleteRange(range).run();
      void pickFiles().then(files => {
        const { $from } = editor.state.selection;
        placeFiles(editor.view, files, $from.parent.content.size ? $from.after(1) : $from.before(1), keepFile);
      });
    } } as const] : [],
    { id: "table", name: "Small table", icon: "table", run: turn(chain => chain.insertTable({ rows: 3, cols: 3, withHeaderRow: true })) },
    { id: "quote", name: "Quote", icon: "quote", sign: ">", run: turn(chain => chain.setBlockquote()) },
    { id: "code", name: "Code", icon: "code", sign: "```", run: turn(chain => chain.setCodeBlock()) },
    { id: "line", name: "Line", icon: "line", sign: "---", run: turn(chain => chain.setHorizontalRule()) }
  ];
}
