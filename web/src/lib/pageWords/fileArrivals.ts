import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type { PageThing } from "./contracts";
import { thingAttributes } from "./thingNodes";

interface Change { add?: Decoration; remove?: string }
const key = new PluginKey<DecorationSet>("fileArrivals");
const find = (state: EditorState, id: string) => key.getState(state)!.find(undefined, undefined, spec => spec.id === id)[0];

/** A file stands in the page as a line with its name until the home has it. This line is not in the saved text. */
export const fileArrivals = (): Plugin<DecorationSet> => new Plugin({
  key,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, held) {
      const set = held.map(tr.mapping, tr.doc);
      const change = tr.getMeta(key) as Change | undefined;
      if (change?.add) return set.add(tr.doc, [change.add]);
      if (change?.remove) return set.remove(set.find(undefined, undefined, spec => spec.id === change.remove));
      return set;
    }
  },
  props: { decorations: state => key.getState(state) }
});

function arrivalLine(name: string) {
  const line = document.createElement("div");
  line.className = "file-arrival";
  const title = line.appendChild(document.createElement("b"));
  title.textContent = name;
  const note = line.appendChild(document.createElement("span"));
  note.setAttribute("role", "status");
  note.textContent = "Saving the file";
  return { line, note };
}

/** Files go below the block with the cursor, or above it if it is an empty line. */
export function placeAtCursor({ selection: { $from } }: EditorState): number {
  if (!$from.depth) return $from.pos;
  return $from.depth === 1 && !$from.parent.content.size ? $from.before() : $from.after(1);
}

/** Puts files into the page at one place, in their order. `keep` gives them to the home. */
export function placeFiles(view: EditorView, files: readonly File[], pos: number, keep: (file: File) => Promise<PageThing>): void {
  let before = Promise.resolve();
  for (const file of files) {
    const id = crypto.randomUUID();
    const { line, note } = arrivalLine(file.name);
    const spec = { id, side: 1, key: id, ignoreSelection: true };
    view.dispatch(view.state.tr.setMeta(key, { add: Decoration.widget(pos, line, spec) } satisfies Change));
    const kept = keep(file);
    const earlier = before;
    before = kept.then(async thing => {
      await earlier;
      const place = view.isDestroyed ? undefined : find(view.state, id);
      if (!place) return;
      const block = view.state.schema.nodes.thing_block!.create(thingAttributes(thing));
      view.dispatch(view.state.tr.insert(place.from, block).setMeta(key, { remove: id } satisfies Change));
    }).catch((error: unknown) => {
      note.textContent = error instanceof Error ? error.message : "This file could not be saved.";
      const close = line.appendChild(document.createElement("button"));
      close.type = "button";
      close.textContent = "Remove";
      close.onclick = () => view.dispatch(view.state.tr.setMeta(key, { remove: id } satisfies Change));
    });
  }
}
