import { Extension } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import Suggestion, { type SuggestionProps } from "@tiptap/suggestion";
import { blockChoices, type TypedChoice } from "./blockChoices";
import type { PageWordsHost } from "./contracts";

/** What "/" shows now. The component draws it, and the keys stay in the text. */
export class TypedMenu {
  choices = $state.raw<TypedChoice[]>([]);
  index = $state(0);
  at = $state.raw<(() => DOMRect | null) | null>(null);
  #take: ((choice: TypedChoice) => void) | null = null;

  show({ items, clientRect, command }: SuggestionProps<TypedChoice, TypedChoice>): void {
    this.choices = items;
    this.index = 0;
    this.at ??= clientRect ?? null;
    this.#take = command;
  }
  close(): void { this.choices = []; this.at = null; this.#take = null; }
  take(index = this.index): void { const choice = this.choices[index]; if (choice) this.#take?.(choice); }
  key({ key }: KeyboardEvent): boolean {
    const count = this.choices.length;
    if (!count) return false;
    if (key === "ArrowDown" || key === "ArrowUp") this.index = (this.index + (key === "ArrowDown" ? 1 : count - 1)) % count;
    else if (key === "Enter" || key === "Tab") this.take();
    else if (key === "Escape") this.close();
    else return false;
    return true;
  }
}

/** The rows that fit to the typed letters. A name that starts with them comes first. */
function fitting(choices: TypedChoice[], typed: string): TypedChoice[] {
  const starts = ({ id, name }: TypedChoice) => id.startsWith(typed) || name.toLowerCase().startsWith(typed);
  const has = ({ name }: TypedChoice) => name.toLowerCase().split(/\s+/).some(word => word.startsWith(typed));
  return [...choices.filter(starts), ...choices.filter(choice => !starts(choice) && has(choice))];
}

export const typedBlocks = (menu: TypedMenu, host: PageWordsHost) => Extension.create({
  name: "typedBlocks",
  priority: 1000,
  addProseMirrorPlugins() {
    const choices = blockChoices(host);
    return [Suggestion<TypedChoice, TypedChoice>({
      editor: this.editor,
      char: "/",
      pluginKey: new PluginKey("typedBlocks"),
      allow: ({ state, range }) => !state.doc.resolve(range.from).parent.type.spec.code,
      items: ({ query, editor }) => fitting(choices.filter(choice => choice.inLine || !editor.isActive("table")), query.toLowerCase()),
      command: ({ editor, range, props }) => props.run(editor, range),
      render: () => ({
        onStart: props => menu.show(props),
        onUpdate: props => menu.show(props),
        onExit: () => menu.close(),
        onKeyDown: ({ event }) => menu.key(event)
      })
    })];
  }
});
