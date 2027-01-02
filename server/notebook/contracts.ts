/**
 * What other parts of the home call of the notebook, and what they hand in. The pages and lists
 * themselves stand in `server/shared/notebook.ts`. `docs/notebook.md` explains it.
 */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type {
  Choice,
  FieldType,
  Meaning,
  ReadPage,
  RowsAnswer,
  RowsQuestion,
  Value,
} from '../shared/notebook.ts';
import type { Thing, ThingAddress } from '../shared/thing_address.ts';
import type { Viewer } from '../things/index.ts';
import type { Kinds } from './names.ts';

// ---- What others call ------------------------------------------------------------------------

export interface Notebook {
  /**
   * One for each id, in the same order. Null: gone. Without what other parts give, because such a
   * part can ask this itself.
   */
  read(sql: ReadSql, viewer: Viewer, page_ids: readonly string[]): readonly (ReadPage | null)[];
  /**
   * A very long list takes up to half a second. So ask it in a reader thread, as
   * `read_answer(services, 'notebook', { read: 'rows', question, viewer }, 'long')` does.
   * `parts` is `server/notebook_parts.ts`.
   */
  rows(sql: ReadSql, viewer: Viewer, question: RowsQuestion, parts: NotebookParts): RowsAnswer;
  /** Null asks for all pages. Pages in the bin have none. */
  marked_days(
    sql: ReadSql,
    viewer: Viewer,
    page_ids: readonly string[] | null,
  ): readonly MarkedDay[];
  /**
   * In each way of writing it. What is neither an address nor a number, such as
   * `@northlight.example` for a whole company, is compared as text, without capital letters and
   * spaces at the ends. Inside an open write it also sees what that write made.
   */
  pages_with(sql: ReadSql, viewer: Viewer, contact_address: string): readonly PageWithAddress[];
  /** All such links that start at these pages, or that lead to them. */
  message_links(
    sql: ReadSql,
    viewer: Viewer,
    side: 'from' | 'to',
    page_ids: readonly string[],
  ): readonly MessageLink[];
}
/** One link of a field whose mark `brings_messages` is not false. */
export interface MessageLink {
  /** The page of the row, and the page that stands in its field. */
  readonly from: string;
  readonly to: string;
  readonly field_id: string;
  /** Null: nobody chose. */
  readonly brings_messages: true | null;
}
/** A date with "Remind me on the day". */
export interface MarkedDay {
  readonly page_id: string;
  readonly field_id: string;
  readonly field_name: string;
  /** With `every_year`, the one that somebody wrote, such as the day of birth. */
  readonly day: string;
  readonly every_year: boolean;
}
export interface PageWithAddress {
  readonly page_id: string;
  readonly field_id: string;
  readonly in_bin: boolean;
}

// ---- What Things will ask ---------------------------------------------------------------------

/**
 * About one kind of thing. A `Kind` of Things takes each of them when the code that reads it comes.
 * An id that is gone is left out.
 */
export interface ThingAnswers {
  /** What an agent reads, as Markdown. The text of a page is not in it. */
  read(sql: ReadSql, viewer: Viewer, ids: readonly string[]): ReadonlyMap<string, string>;
  preview(sql: ReadSql, viewer: Viewer, ids: readonly string[]): ReadonlyMap<string, Preview>;
  /** For the search index. */
  words(sql: ReadSql, ids: readonly string[]): ReadonlyMap<string, SearchWords>;
  /** What goes into the bin with these things, and is not one of them. */
  goes_with(sql: ReadSql, ids: readonly string[]): readonly Thing[];
  /** Deletes for good. */
  forget(tx: TransactionSql, ids: readonly string[]): void;
}
export interface Preview {
  readonly name: string;
  readonly lines: readonly { readonly name: string; readonly words: string }[];
}
export interface SearchWords {
  readonly name: string;
  /** Mail addresses and numbers, as somebody wrote them. */
  readonly other_names: readonly string[];
  /** Of each number, to find it in every way of writing it. */
  readonly digits: readonly string[];
  readonly text: readonly string[];
}

// ---- What others hand in ---------------------------------------------------------------------

export interface NotebookParts {
  /** As Things has them. They give the names of linked things, for the order. */
  readonly kinds: Kinds;
  readonly given_fields: readonly GivenField[];
  /** By the kind of thing that has dates, such as `event`. */
  readonly linked_dates: Readonly<Record<string, LinkedDates>>;
  /**
   * Called in the same write when a marked day or a mark changed, or a page left a list or came
   * back. Ask `marked_days` for these pages again.
   */
  readonly days_changed: (tx: TransactionSql, page_ids: readonly string[]) => void;
}

/** A fact of pages whose values another part gives, such as "last contact". */
export interface GivenField {
  /** The part and a name that never changes, such as `people.last_contact`. */
  readonly id: `${string}.${string}`;
  readonly name: string;
  readonly type: FieldType;
  readonly choices: readonly Choice[];
  /** Takes a `ValueChange` of this field. Null: only to read. */
  readonly writer: string | null;
  /** By page. A page that is left out is empty until somebody changes something. */
  values(reading: Reading, page_ids: readonly string[]): ReadonlyMap<string, GivenValue>;
  /** Moves when a value changes, also one that no open list shows. */
  revision(sql: ReadSql): number;
}
/** It runs beside the main program, so it can only read the database. */
export interface Reading {
  readonly sql: ReadSql;
  readonly viewer: Viewer;
  readonly now: Date;
}
export interface GivenValue {
  /** Null: empty now, such as "last contact" before the first meeting, which is over on Friday. */
  readonly means: Meaning | null;
  /** What the writer wants back as `saw`. Null if it has none. */
  readonly value: Value | null;
  /** When it moves on though nobody changes anything. Null: never. */
  readonly until: string | null;
}

/** The dates of things that a field can link to. */
export interface LinkedDates {
  /** One for each thing, in the same order. Null: it has no date or is gone. */
  dates(reading: Reading, things: readonly ThingAddress[]): readonly (LinkedDate | null)[];
  revision(sql: ReadSql): number;
}
/** The notebook takes the next one of several, and the last one if all are over. */
export interface LinkedDate {
  /** For a series without a day: the day that runs or comes next, or else its last one. */
  readonly means: Extract<Meaning, { is: 'day' | 'moment' }>;
  /** When this date is over. Null only if it is over already. */
  readonly until: string | null;
}
