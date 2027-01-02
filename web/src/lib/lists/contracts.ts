import type { Component } from "svelte";
import type { FieldType } from "../../../../server/shared/notebook.ts";
import type { ThingAddress } from "../../../../server/shared/thing_address.ts";
import type { Act, ActAnswer, Change } from "../../../../server/things/contracts.ts";

export type WindowChange = Omit<Change, "way_back">;
/** Settles when the home has answered each change. A second call with the same act and number tries that change again. */
export type Send = (act: Omit<Act, "by">, changes: readonly WindowChange[]) => Promise<ActAnswer>;

/** One kind, one list, or null for any thing. */
export type LinkOnly = Extract<FieldType, { is: "link" }>["only"];
export interface FoundThing {
  thing: ThingAddress;
  name: string;
  /** One more thing about it, such as "Page". */
  line: string;
}

/** What stands around a list or a value hands this in. So this module asks no other part for a name or a thing. */
export interface ListsHost {
  send: Send;
  /** The live name, also of a page that this window made a moment ago. */
  nameOf(thing: ThingAddress): string;
  /** The live name as a link. It opens the thing by itself. */
  ThingLink: Component<{ thing: ThingAddress }>;
  open(thing: ThingAddress): void;
  /** Things by name, best first. Without words, those that a person most likely wants. */
  find(words: string, only: LinkOnly): Promise<readonly FoundThing[]>;
}
