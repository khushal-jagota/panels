/** What a part hands in to show its kind of thing, and what it can call. `docs/things-on-the-screen.md` explains it. */
import type { CreateQueryOptions } from "@tanstack/svelte-query";
import type { Component } from "svelte";
import type { Act, ActAnswer, Change, Stopped } from "../../../../server/things/contracts";
import type { Thing, ThingAddress, ThingKind } from "../../../../server/shared/thing_address";

export type { Thing, ThingAddress, ThingKind };

// ---- What is handed in when the window starts ---------------------------------------------------

/** The half of a kind that stands on the screen. */
export interface ThingScreen {
  /** As it stands in a sentence, such as "event". */
  readonly name: string;
  readonly view: () => Promise<{ default: Component<ThingViewProps> }>;
}
/** A kind that does not open here. It holds the reason. */
export interface NoScreen {
  readonly no: string;
}

/** What a view gets. Its column is as wide as that of the app, `--page-measure`. The same view stays when only `part`, `readOnly` or `version` changes. */
export interface ThingViewProps {
  id: string;
  /** The place to open, such as one day of a repeating event. If it is gone, show the whole thing. */
  part: string | null;
  /** Takes no changes: it is in the Bin, or `version` shows an older state. */
  readOnly: boolean;
  /** An older state to show, as it was after the line of the record with this number. Null is now. */
  version: number | null;
}

/** What the home says about a thing. */
export type ThingState =
  | { readonly is: "there"; readonly name: string; readonly line: string }
  | { readonly is: "in_bin"; readonly name: string; readonly line: string; readonly putBack: () => Promise<unknown> }
  | { readonly is: "gone" };

/** What stands beside an opened thing. It loads when it is opened. */
export interface RightPlace {
  /** In the top line. */
  readonly button: Component<{ thing: Thing; open: boolean; toggle: () => void }>;
  /** `show` puts an older state into the view. */
  readonly panel: Component<{ thing: Thing; version: number | null; show: (version: number | null) => void; close: () => void }>;
}

export interface ThingParts {
  /** The build fails if a kind is missing. */
  readonly screens: { readonly [Kind in ThingKind]: ThingScreen | NoScreen };
  /** One query for the name and the state of a thing. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- each query keeps its own stored form.
  readonly describe: (thing: Thing) => CreateQueryOptions<any, Error, ThingState, any>;
  readonly right?: RightPlace;
  /** Under an opened thing. */
  readonly below?: Component<{ address: ThingAddress }>;
}

// ---- Not sent yet: the form only, the code comes with the next pull request -----------------------

/** The home knows who did it from the request. */
export type WindowAct = Omit<Act, "by">;
export type WindowChange<Data = unknown> = Omit<Change<Data>, "way_back">;

/**
 * Keeps the changes in this browser, also over a reload, and brings them to the home in the order in
 * which they came. It settles when the home has answered each of them, and it does not fail without a
 * connection. The same act and number again takes the place of a change that waits or was stopped,
 * such as words that were joined with newer ones, and the older form does not go out any more. While
 * a change is on its way, wait for its answer first.
 */
export type Send = (act: WindowAct, changes: readonly WindowChange[], options?: {
  /** `send` does not say `did`: the caller says it, such as an open text, or the act is an undo itself. */
  readonly did?: false;
}) => Promise<ActAnswer>;

export interface UnsentChange<Data = unknown> {
  readonly act: WindowAct;
  readonly change: WindowChange<Data>;
  readonly state:
    | { readonly is: "waits" }
    | { readonly is: "on_its_way" }
    /** It stays here until it is sent again or thrown away. Nothing of a thing goes out before the change that makes it. */
    | { readonly is: "stopped"; readonly answer: Stopped<Data> };
}
/** What the home does not have yet, oldest first. Without an id: of all things of this kind. It is live in a component. */
export type Unsent = (of: { readonly kind: string; readonly id?: string }) => readonly UnsentChange[];
export type ThrowAwayUnsent = (thing: Thing) => void;

// ---- Your last changes: the form only, the code comes with ⌘Z --------------------------------------

/**
 * Says that the person did this act in this window, so that ⌘Z takes it back in its turn. `send` says
 * it by itself. An editor says it once for each piece of typing, with `text`, and sends with
 * `did: false`.
 */
export type Did = (act: string, text?: OpenText) => void;
/**
 * Null if the open text does not have this act, or is not open any more. The home then does it. If the
 * act went back already, such as with "Undo" of the Edit menu, it is a promise, so that the home does
 * not do it again.
 */
export interface OpenText {
  readonly takeBack: (act: string) => Promise<void> | null;
  readonly doAgain: (act: string) => Promise<void> | null;
}
