import type { Component } from "svelte";
import type { Field, FieldType } from "../../../../server/shared/notebook.ts";
import type { Thing, ThingAddress } from "../../../../server/shared/thing_address.ts";
import type { Act, ActAnswer, Change, Stopped } from "../../../../server/things/contracts.ts";

export type WindowChange = Omit<Change, "way_back">;
/** Settles when the home has answered each change. A second call with the same act and number tries that change again. */
export type Send = (act: Omit<Act, "by">, changes: readonly WindowChange[]) => Promise<ActAnswer>;
export interface UnsentChange {
  readonly act: Omit<Act, "by">;
  readonly change: WindowChange;
  readonly state: { readonly is: "waits" | "on_its_way" } | { readonly is: "stopped"; readonly answer: Stopped };
}

/** One kind, one list, or null for any thing. */
export type LinkOnly = Extract<FieldType, { is: "link" }>["only"];
export interface FoundThing {
  thing: ThingAddress;
  name: string;
  /** One more thing about it, such as "Page". */
  line: string;
}
/** A line that another part adds to a menu. */
export interface MenuLine {
  readonly name: string;
  readonly checked: boolean;
  readonly run: () => void;
}

/** What one value needs of the place around it. So this module asks no other part for a name or a thing. */
export interface ValueHost {
  send: Send;
  /** The live name, also of a page that this window made a moment ago. */
  nameOf(thing: ThingAddress): string;
  /** The live name as a link. It opens the thing by itself. */
  ThingLink: Component<{ thing: ThingAddress }>;
  open(thing: ThingAddress): void;
  /** Things by name, best first. Without words, those that a person most likely wants. */
  find(words: string, only: LinkOnly): Promise<readonly FoundThing[]>;
}
/** What a list needs besides. */
export interface ListsHost extends ValueHost {
  /** What the home does not have yet, oldest first. Without an id: of all things of this kind. It is live in a component. */
  unsent(of: { readonly kind: string; readonly id?: string }): readonly UnsentChange[];
  /** So that a row opens in a new tab, and becomes a link where somebody drops it. */
  hrefOf(thing: ThingAddress): string;
  /** The icon that the label gives to a page. */
  PageIcon: Component<{ labelId: string | null }>;
  /** The kinds to which a field can be narrowed, with names such as "Workers". */
  kinds: readonly { readonly kind: string; readonly name: string }[];
  moveToBin(things: readonly Thing[]): Promise<unknown>;
  /** The place for "brings messages" in the menu of a field that links. Null: no line for this field. */
  linkFieldLine?: (field: Field) => MenuLine | null;
}
