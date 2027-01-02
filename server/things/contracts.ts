/**
 * The form of the shared record of changes. A part, such as the calendar, hands in a `Kind` and a
 * `Writer`. Each change then goes through `change` or `apply`, and the part notes nothing itself.
 * `docs/things.md` explains it.
 */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Asker, Person } from '../shared/identity.ts';
import type { Thing } from '../shared/thing_address.ts';

export type { Asker, Person, Thing };

/** In place of a line that a kind or a writer cannot answer. It holds the reason. */
export interface No {
  readonly no: string;
}

// ---- Who ------------------------------------------------------------------------------------

/** Who looks. Each read takes one. */
export type Viewer = Asker;
/** Who made a change. */
export type Author =
  | Asker
  /** An outside service, such as "Google", when it does not say which person it was. */
  | { readonly kind: 'outside'; readonly service: string }
  /** The home itself, because of a thing, such as the mail that made the page of a new person. */
  | { readonly kind: 'home'; readonly because_of: Thing };
export interface By {
  readonly who: Author;
  /** The person for whom an agent acted. */
  readonly for_whom: Person | null;
}

// ---- A change -------------------------------------------------------------------------------

/** Changes that belong together. They can go back as one. */
export interface Act {
  /** Random, from whoever starts the act. A call that comes twice has the same one. */
  readonly id: string;
  readonly by: By;
  /** An import has many short writes. The act stays open until a write without this. */
  readonly more_comes?: true;
}
/** What a change is about. `field` is null for the whole thing. */
export interface About extends Thing {
  readonly field: string | null;
}
/** As `About`. The id is null for a new thing, and then its writer makes the id. */
export interface AboutNew extends Omit<About, 'id'> {
  readonly id: string | null;
}
export interface Change<Data = unknown> {
  /** Its place in the act, from 0. A number that the act has already counts once. */
  readonly number: number;
  /** The name under which the writer is handed in. */
  readonly writer: string;
  /** Mostly one. A tie between two people names both pages. */
  readonly about: readonly AboutNew[];
  /** What stood there when the author looked. Null: nothing. */
  readonly saw: Data | null;
  /** What must stand there. Null: nothing, so this deletes. */
  readonly wants: Data | null;
  /** Words that the writer asked for with `choose`, such as the account or the days of a series. */
  readonly words?: Readonly<Record<string, string>>;
  /** Changes of one act and one writer with the same name here go in and back only together. */
  readonly together?: string;
  /** Only Things sets it. The writer can need it to find what to take out of a text. */
  readonly way_back?: WayBack;
}
export type WayBack =
  /** Takes back what this act wrote, and leaves what came later. */
  | { readonly is: 'undo'; readonly act: string }
  /** Brings an older state back, also over later changes. */
  | { readonly is: 'restore' };

// ---- The answers of a writer -----------------------------------------------------------------

/** Nothing was written for this change. */
export type Stopped<Data = unknown> =
  | { readonly is: 'choose'; readonly question: string; readonly choices: readonly Choice[] }
  | { readonly is: 'changed_since'; readonly now: Data | null }
  /** Restore leaves this, such as the name of a page. */
  | { readonly is: 'stays'; readonly why: string }
  | { readonly is: 'refused'; readonly why: string };
export interface Choice {
  /** One line that tells this choice from the others. */
  readonly line: string;
  /** The same change with these two is clear. */
  readonly about: readonly AboutNew[];
  readonly words: Readonly<Record<string, string>>;
}
export type Checked<Data = unknown> =
  | { readonly is: 'clear' }
  /** The permissions of this account ask the User first. `tools` are the ones that it uses. */
  | { readonly is: 'needs_yes'; readonly account_id: string; readonly tools: readonly string[] }
  | Stopped<Data>;

/** One line of the record. Things adds who, when and the act. */
export interface Line<Data = unknown> {
  /** The change that it comes from. One change can have several lines, such as one for each field. */
  readonly change: number;
  readonly what: 'made' | 'changed' | 'moved' | 'deleted' | 'brought_back';
  /**
   * Lines of one act and one writer about the same become one line, with the first `before` and
   * the last `after`. Empty for an import that is one line.
   */
  readonly about: readonly About[];
  /**
   * Data of the writer, as JSON. To undo is a change that saw `after` and wants `before`. It names
   * other things by id and never by name.
   */
  readonly before: Data | null;
  readonly after: Data | null;
  /** As in `Change`. A writer also sets it when one change must go back as a whole. */
  readonly together?: string;
  /** Why this can never go back, such as "the mail went out". */
  readonly cannot_go_back?: string;
  /** It goes to an outside service after this time, in which a person can still stop it. */
  readonly goes_out?: { readonly in_seconds: number };
}
export interface Written<Data = unknown> {
  /** Changes that did not go in after all, by number. All others are saved. */
  readonly stopped: ReadonlyMap<number, Stopped<Data>>;
  readonly lines: readonly Line<Data>[];
  /** Each thing that was written, also those of an import that is one line. */
  readonly things: readonly WrittenThing[];
}
export interface WrittenThing extends Thing {
  /** What an outside service calls it: the service, the account and its id there, in one text. */
  readonly outside_id?: string;
}

// ---- What a part hands in ----------------------------------------------------------------------

/** What a thing is. */
export interface Kind {
  /** As a person reads it, such as "Event". */
  readonly name: string;
  /** An answer for each id. */
  describe(sql: ReadSql, viewer: Viewer, ids: readonly string[]): ReadonlyMap<string, Description>;
  /** The ids that this viewer can see. */
  can_see(sql: ReadSql, viewer: Viewer, ids: readonly string[]): ReadonlySet<string>;
}
export type Description =
  /** `line` says one more thing about it, such as the time and the calendar of an event. */
  { readonly is: 'there'; readonly name: string; readonly line: string } | { readonly is: 'gone' };

/** How a change is made. Undo and Restore use the same two functions. */
export interface Writer<Data = unknown> {
  /** Changes nothing and can take its time. One answer for each change, in the same order. */
  check(by: By, changes: readonly Change<Data>[]): Promise<readonly Checked<Data>[]>;
  /**
   * Runs inside an open write, so it is short. It compares with `saw` once more, because time went
   * by since `check`.
   */
  write(tx: TransactionSql, act: Act, changes: readonly Change<Data>[]): Written<Data>;
  readonly outside: OutsideService<Data> | No;
}
/** The two steps for a change that goes out. Things decides when, and keeps the row that waits. */
export interface OutsideService<Data = unknown> {
  /** Brings the service to what stands in these things now. */
  send(out: Outgoing<Data>): Promise<Sent>;
  /** After a break, and only for a change whose sending started. */
  is_it_there(out: Outgoing<Data>): Promise<IsItThere>;
}
/** One entry of the row. Changes to one thing that wait together are one entry. */
export interface Outgoing<Data = unknown> {
  /** The same each time that this entry is tried. */
  readonly id: string;
  readonly things: readonly Thing[];
  /** All lines that it brings out, oldest first. */
  readonly lines: readonly Line<Data>[];
}
/** The new ids that the service gave. */
interface WithOutsideIds {
  readonly outside_ids: readonly Required<WrittenThing>[];
}
export type Sent =
  | ({ readonly is: 'done' } & WithOutsideIds)
  /** The writer made our copy show again what the service has, before it says this. */
  | { readonly is: 'refused'; readonly why: string }
  /** Nothing left the home, such as without a connection. The entry waits and goes out later. */
  | { readonly is: 'not_sent' }
  /** It left, and no clear answer came. */
  | { readonly is: 'not_known' };
export type IsItThere =
  | ({ readonly is: 'yes' } & WithOutsideIds)
  | { readonly is: 'no' }
  | { readonly is: 'cannot_tell' };

// ---- The way in ----------------------------------------------------------------------------------

export type ChangeAnswer =
  | { readonly is: 'saved'; readonly things: readonly Thing[] }
  /** Waits for the User. It goes in as a part of the same act after the yes. */
  | { readonly is: 'waits_for_yes'; readonly card_id: string }
  | Stopped;
/** The answer to each change, by its number. */
export type ActAnswer = ReadonlyMap<number, ChangeAnswer>;

export interface WayIn {
  /** For screens and agents. Checks, asks for a yes where one is needed, and writes the others. */
  change(act: Act, changes: readonly Change[]): Promise<ActAnswer>;
  /** The last step alone, for work that runs by itself inside a write that is open already. */
  apply(tx: TransactionSql, act: Act, changes: readonly Change[]): ActAnswer;
}
