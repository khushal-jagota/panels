/**
 * The form of pages, labels and lists, for the home and the screens: what stands in the notebook,
 * each change of it, and the calls from a window. `docs/notebook.md` explains it.
 */
import type { Thing, ThingAddress } from './thing_address.ts';

/** In UTC, always in the one form `2027-01-12T10:42:00Z`, so that two can be compared as text. */
type Instant = string;
/** Such as `2027-01-12`. */
type Day = string;

/**
 * The form of each id here, as `crypto.randomUUID()` makes it. A screen makes the id of what it
 * adds, so the next change can use it at once. For an agent, the home makes it.
 */
export const NOTEBOOK_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// ---- Order -----------------------------------------------------------------------------------

/** Pages in the tree, rows, columns, views and choices stand in the order of this text. */
export interface Ordered {
  readonly order: string;
}
/**
 * To move something, name what comes after it. Null is the end. The home answers with an `order`,
 * and only that one goes back exactly, so it is what stands in `saw` and in the record.
 */
export type Place = Ordered | { readonly before: string | null };
/** Null as the parent is the top. */
export type PlaceInTree = Place & { readonly parent_id: string | null };

// ---- Values ----------------------------------------------------------------------------------

/**
 * What stands in one field of one page. An empty field has no value: null in a change, and left
 * out of an answer. A new type of the field changes no value, so an old one can be of any form.
 */
export type Value =
  /**
   * Text, a number, money, a date, a mail address or a number to call, as somebody wrote it. A
   * screen sends a date as `2027-01-12`, because "friday" means another day next week.
   */
  | { readonly is: 'written'; readonly words: string }
  | { readonly is: 'choice'; readonly choice_id: string }
  /** A box that is not checked is empty. */
  | { readonly is: 'checked' }
  /** At least one. Things gives the live names. */
  | { readonly is: 'links'; readonly to: readonly ThingAddress[] };
/** How the type of the field reads a value. A screen shows this, and the home sorts by it. */
export type Meaning =
  | { readonly is: 'text'; readonly text: string }
  | { readonly is: 'number'; readonly number: number }
  | { readonly is: 'day'; readonly day: Day }
  /** Only from another part, such as the start of an event. */
  | { readonly is: 'moment'; readonly at: Instant }
  | { readonly is: 'choice'; readonly choice_id: string }
  | { readonly is: 'checked' }
  | { readonly is: 'links'; readonly to: readonly ThingAddress[] }
  /** It stays and shows as it was written. */
  | { readonly is: 'does_not_fit'; readonly words: string };
export interface ReadValue {
  readonly means: Meaning;
  /** What a change gives back as `saw`. Null if nobody can change it here. */
  readonly value: Value | null;
}

// ---- Fields ----------------------------------------------------------------------------------

export type FieldType =
  | { readonly is: 'text' | 'number' | 'choice' | 'check' | 'mail' | 'phone' }
  | {
      readonly is: 'money';
      /**
       * An ISO code, such as `EUR`. Words with the sign of another currency do not fit, so they
       * show as written and no sum counts them.
       */
      readonly currency: string;
    }
  | {
      readonly is: 'date';
      /** Such as a birthday: it is sorted and shown without its year. */
      readonly every_year: boolean;
      readonly remind_on_the_day: boolean;
    }
  /** The date of what stands in this field that links, such as an event. Only to read. */
  | { readonly is: 'linked_date'; readonly field_id: string }
  | {
      readonly is: 'link';
      /** With a list, that list gets a field `link_back`, and the home makes it. Null: any thing. */
      readonly only:
        | { readonly is: 'kind'; readonly kind: string }
        | { readonly is: 'list'; readonly list_id: string }
        | null;
      /**
       * The mail of the people in this field shows on the page of the row. The notebook only keeps
       * it, and People reads it. Null: nobody chose.
       */
      readonly brings_messages: boolean | null;
    }
  /**
   * The other side of a field that links: the same links, stored once. A value of it changes like
   * any other. A person can name, move or hide the field, and not change or delete it. Without a
   * name of its own, it has the live name of `list_id`.
   */
  | {
      readonly is: 'link_back';
      readonly field_id: string;
      /** The list of the field that links. Only its pages stand here. Null: that field is a fact. */
      readonly list_id: string | null;
    };
export interface ChoiceSettings {
  /** No two choices of a field have the same one. */
  readonly name: string;
  /** A chart color of the app, such as `sky`. */
  readonly colour: string;
  /** "It ends here", such as Won and Lost. */
  readonly ends_here: boolean;
}
export interface Choice extends ChoiceSettings, Ordered {
  readonly id: string;
}
export interface FieldSettings {
  readonly name: string;
  readonly type: FieldType;
}
export interface Field extends FieldSettings {
  /** Random, or the fixed name of a field from another part, such as `people.last_contact`. */
  readonly id: string;
  /** The only list that has it. Null: a fact of the page, which each list can show. */
  readonly list_id: string | null;
  /** They stay when the type changes. */
  readonly choices: readonly Choice[];
  /**
   * The writer to which a change of its values goes. It is `notebook`, or the part that gives the
   * values, and both take a `ValueChange`. Null: only to read.
   */
  readonly writer: string | null;
  /** It keeps its values and can come back. */
  readonly deleted: boolean;
}
/** The labels that a new home has. No code treats them in another way than one of a person. */
export const FIRST_LABELS = {
  person: 'c80ce780-a5f7-4510-adb6-f4fdedf46912',
  company: '597cac47-ec7e-4bee-b1c8-654561ca199f',
} as const;
/** The facts that a new home has. */
export const FIRST_FACTS = {
  mail: 'cff1e712-41cc-4465-8d70-6cfdeb553c06',
  phone: 'd1500a0e-d70c-4cda-9b03-8787e318b7ce',
  birthday: 'a89a8007-87ef-4774-856f-e2d26928d120',
  city: '189bda2a-0389-4759-9200-443601cfed7e',
} as const;
/** What a new field of the type money starts with. */
export const FIRST_CURRENCY = 'EUR';
/** Stands in place of a field id in a filter and a sort. */
export const NAME_OF_PAGE = 'name';

// ---- Labels, lists and views -----------------------------------------------------------------

export interface LabelSettings {
  readonly name: string;
  /** The name of an icon of the app. Each page with this label has it. */
  readonly icon: string;
  /** The fields that a page with this label shows from the start, in this order. */
  readonly facts: readonly string[];
}
export interface ListSettings {
  /** Can be empty. */
  readonly name: string;
  /** The label that a new page in this list gets. */
  readonly new_pages_get: string | null;
}
/** What has rows: a list, or a label with all its pages. Both have columns and views. */
export type RowSource = Thing & { readonly kind: 'list' | 'label' };
/** A field that shows, beside the name of the page. All views of a list have the same ones. */
export interface Column extends Ordered {
  readonly field_id: string;
}
export interface Label extends LabelSettings {
  readonly id: string;
  readonly columns: readonly Column[];
}
export interface List extends ListSettings {
  readonly id: string;
  readonly columns: readonly Column[];
  readonly in_bin: boolean;
}

export interface Sort {
  readonly field_id: string;
  readonly down: boolean;
}
/** A row passes with `test` or with `or_empty`. Of several filters, it must pass each one. */
export interface Filter {
  readonly field_id: string;
  readonly test: FilterTest | null;
  readonly or_empty: boolean;
}
export type FilterTest =
  /** For a number to call, it compares the digits. */
  | { readonly is: 'has_words'; readonly words: string }
  /** Both ends are part of it, and null is open. */
  | { readonly is: 'numbers'; readonly from: number | null; readonly to: number | null }
  | { readonly is: 'days'; readonly from: Day | null; readonly to: Day | null }
  | { readonly is: 'one_of'; readonly choice_ids: readonly string[] }
  | { readonly is: 'checked'; readonly checked: boolean }
  | { readonly is: 'links_to'; readonly things: readonly ThingAddress[] };
export interface ViewSettings {
  readonly name: string;
  readonly shows: 'table' | 'board' | 'calendar';
  /** The choice that makes the columns of a board, or the date of a calendar. */
  readonly by: string | null;
  /** Without one, rows stand in the order in which somebody put them. */
  readonly sort: Sort | null;
  readonly filters: readonly Filter[];
  /** In pixels, by field. A field that is left out has the usual width. */
  readonly widths: Readonly<Record<string, number>>;
}
/** The same for all. What one person looked at last is not part of it. */
export interface View extends ViewSettings, Ordered {
  readonly id: string;
  readonly of: RowSource;
}

// ---- Changes ---------------------------------------------------------------------------------

/** Null as the id: the home makes it. */
interface WithId {
  readonly id: string | null;
}
/** The page, its rows and its first values go in as one change. */
export interface NewPage {
  readonly name: string;
  readonly place: PlaceInTree;
  /** Left out: the one that the first of its lists gives. */
  readonly label_id?: string | null;
  readonly in_lists: readonly { readonly list_id: string; readonly place: Place }[];
  /** By field, facts and fields of these lists together. */
  readonly values: Readonly<Record<string, Value>>;
}
export interface NewField extends FieldSettings {
  /** The list shows it as its last column. */
  readonly list_id: string | null;
  readonly choices: readonly (ChoiceSettings & WithId)[];
}
export interface NewView extends ViewSettings {
  readonly of: RowSource;
  readonly place: Place;
}
export interface NewList extends ListSettings {
  /** Columns in this order. */
  readonly fields: readonly (Omit<NewField, 'list_id'> & WithId)[];
  /** Empty: the home makes one table. */
  readonly views: readonly (ViewSettings & WithId)[];
  /** Takes the fields, rows, values and views of this list, and only the name from here. */
  readonly copy_of?: string;
}

/**
 * What makes a thing of each kind. A deleted label keeps its pages, and they show none. They have it
 * again when it comes back, but not a page that got another one since.
 */
interface Made {
  readonly page: NewPage;
  readonly list: NewList;
  readonly label: LabelSettings;
  readonly field: NewField;
  readonly view: NewView;
}
/** What a change can change, by the name that stands in `field` of its `about`. */
interface Properties {
  readonly page: {
    readonly name: string;
    /** The id of its label. Facts, links and mail do not go with it. */
    readonly label: string | null;
    readonly place: PlaceInTree;
    /** By list. Null: not in it. Its values for that list stay, and come back with it. */
    readonly [row: `list:${string}`]: Place | null;
    /** By field. */
    readonly [value: `value:${string}`]: Value | null;
  };
  readonly list: ListSettings & Columns;
  readonly label: LabelSettings & Columns;
  readonly field: FieldSettings & {
    /** "Use it in every list" is null here. */
    readonly list_id: string | null;
    readonly deleted: boolean;
    /** By choice. Null deletes it. A page that had it is then empty there. */
    readonly [choice: `choice:${string}`]: ChoiceSettings | null;
    readonly [place: `place_of_choice:${string}`]: Place;
  };
  readonly view: Omit<ViewSettings, 'widths'> & {
    readonly place: Place;
    /** By field. Null is the usual one. */
    readonly [width: `width:${string}`]: number | null;
  };
}
interface Columns {
  /** By field. Null hides it. */
  readonly [column: `column:${string}`]: Place | null;
}
type NotebookKind = keyof Properties;

/** A change of `server/things/`, without its number. */
interface ChangeOf<Kind, Id, Name, Data, Writer = 'notebook'> {
  readonly writer: Writer;
  readonly about: readonly [
    { readonly kind: Kind; readonly id: Id; readonly part: null; readonly field: Name },
  ];
  readonly saw: Data;
  readonly wants: Data;
}
/**
 * To make one, `saw` is null. To take one away, `wants` is null, which is also the undo of making.
 * A person puts a page or a list into the bin instead, a change of Things, and a field has `deleted`.
 */
type MakeOne<Kind extends NotebookKind> = ChangeOf<Kind, string | null, null, Made[Kind] | null>;
type ChangeOne<Kind extends NotebookKind> = {
  [Name in keyof Properties[Kind]]: ChangeOf<Kind, string, Name, Properties[Kind][Name]>;
}[keyof Properties[Kind]];
/** Each change that the notebook takes. One change changes one property of one thing. */
export type NotebookChange = {
  [Kind in NotebookKind]: MakeOne<Kind> | ChangeOne<Kind>;
}[NotebookKind];
/** `writer` is the one that the field names. */
export type ValueChange = ChangeOf<'page', string, `value:${string}`, Value | null, string>;

// ---- What a window asks, and the answers -----------------------------------------------------

/** What the list of pages and the menus need. */
export interface Overview {
  readonly labels: readonly Label[];
  /** Without those in the bin, oldest first. */
  readonly lists: readonly List[];
  /** The fields of all pages, also those that another part gives. */
  readonly facts: readonly Field[];
}

export interface TreeQuestion {
  /** The pages whose inner pages show. */
  readonly open: readonly string[];
  /** Also opens the tree down to this page. */
  readonly down_to: string | null;
}
export interface PageInTree extends Ordered {
  readonly id: string;
  readonly name: string;
  readonly label_id: string | null;
  readonly parent_id: string | null;
  readonly has_pages_inside: boolean;
}
export interface TreeAnswer {
  /**
   * A page at the top that stands in a list or has a label, and has none inside, is left out. It
   * stands in that list, or in the one of its label.
   */
  readonly pages: readonly PageInTree[];
}

export interface PagesQuestion {
  readonly page_ids: readonly string[];
}
export interface PagesAnswer {
  /** One for each id of the question, in the same order. Null: gone. */
  readonly pages: readonly (ReadPage | null)[];
  /** The fields and lists that these pages name. */
  readonly fields: readonly Field[];
  readonly lists: readonly List[];
}
export interface ReadPage extends Ordered {
  /** After two pages became one, the id of the one that stays. */
  readonly id: string;
  readonly name: string;
  readonly label_id: string | null;
  readonly made_at: Instant;
  /** From the top down to the page that holds this one. */
  readonly inside: readonly { readonly id: string; readonly name: string }[];
  /** The facts to show, in order: first those of its label, then each other one with a value. */
  readonly facts: readonly string[];
  readonly in_lists: readonly (Ordered & { readonly list_id: string })[];
  /** By field: its facts, and the fields of its lists. */
  readonly values: Readonly<Record<string, PageValue>>;
  readonly in_bin: boolean;
}
export interface PageValue extends ReadValue {
  /** Null if another part gives it. */
  readonly since: Instant | null;
  /** For a choice, by its id: when the page reached it last. An undo of that takes it back. */
  readonly reached?: Readonly<Record<string, Instant>>;
}

export interface ListQuestion {
  readonly of: RowSource;
}
export interface ListAnswer {
  /** Null: gone. */
  readonly list: List | Label | null;
  /** All that it can show: its own, also the deleted ones, and the facts of pages. */
  readonly fields: readonly Field[];
  readonly views: readonly View[];
}

/** It names the filters and not a view, so a screen can ask before a change of the view is saved. */
export interface RowsQuestion {
  /** Null: all pages. */
  readonly of: RowSource | null;
  readonly filters: readonly Filter[];
  readonly sort: Sort | null;
  readonly window: RowsWindow;
  /** An IANA name, such as `Europe/London`. It says on which day a moment is. */
  readonly time_zone: string;
}
/** The rows that the screen shows now. */
export type RowsWindow =
  | { readonly is: 'table'; readonly from: number; readonly count: number }
  | {
      readonly is: 'board';
      readonly by: string;
      /** From the start of each column. */
      readonly count: number;
      /** In place of that for a column that somebody scrolled. */
      readonly columns: readonly {
        readonly choice_id: string | null;
        readonly from: number;
        readonly count: number;
      }[];
    }
  | {
      readonly is: 'calendar';
      readonly by: string;
      /** Both are part of it. */
      readonly from: Day;
      readonly to: Day;
      /** On each day, and of the pages with no day. */
      readonly count: number;
    };
export interface RowsAnswer {
  readonly rows: RowsShown;
  /** All rows that pass the filters. */
  readonly total: number;
  /** The rows that do not. */
  readonly left_out: number;
  readonly sums: Sums;
  /**
   * A value moves on by itself then, in this window or outside it. Ask again at this time. Null:
   * only a change can change this answer.
   */
  readonly holds_until: Instant | null;
}
/** By field, over all rows that pass. Only numbers and money have one. */
export type Sums = Readonly<Record<string, number>>;
export type RowsShown =
  | { readonly is: 'table'; readonly rows: readonly Row[] }
  | {
      readonly is: 'board';
      /** All choices in their order. Null stands first, for rows with none of them, if there are any. */
      readonly columns: readonly (RowGroup & { readonly choice_id: string | null })[];
    }
  | {
      readonly is: 'calendar';
      /** Only days with a page. */
      readonly days: readonly (RowGroup & { readonly day: Day })[];
      readonly no_day: RowGroup;
      /** The nearest pages outside the window. */
      readonly before: RowOnDay | null;
      readonly after: RowOnDay | null;
    };
export interface RowGroup {
  readonly total: number;
  readonly sums: Sums;
  readonly rows: readonly Row[];
}
export interface Row {
  readonly page_id: string;
  readonly name: string;
  readonly label_id: string | null;
  /** Null for a page that no one put here: the rows of a label, and all pages. */
  readonly order: string | null;
  /** By field: the columns, and the one of `by`. */
  readonly values: Readonly<Record<string, ReadValue>>;
}
export interface RowOnDay {
  readonly page_id: string;
  readonly name: string;
  readonly day: Day;
}

/** Brings a table into a list that exists. The first column is the name of the page. */
export interface BringInTable {
  /** Random. The whole import is this one act, and a call that comes twice counts once. */
  readonly act_id: string;
  readonly list_id: string;
  /** With commas, semicolons or tabs. */
  readonly text: string;
  /** The first line holds the names of the fields. */
  readonly has_names: boolean;
}
export interface BroughtIn {
  /** The pages that came into the list, also those that existed. */
  readonly page_ids: readonly string[];
}

/** Each read from a window. Who looks comes from the request. */
export interface NotebookReads {
  readonly overview: { readonly question: null; readonly answer: Overview };
  readonly tree: { readonly question: TreeQuestion; readonly answer: TreeAnswer };
  readonly pages: { readonly question: PagesQuestion; readonly answer: PagesAnswer };
  readonly list: { readonly question: ListQuestion; readonly answer: ListAnswer };
  readonly rows: { readonly question: RowsQuestion; readonly answer: RowsAnswer };
  /** All rows of the question as a CSV file. `window` does not count. */
  readonly table: { readonly question: RowsQuestion; readonly answer: string };
}
/** As `fetchJson` of the web app takes it. */
export interface NotebookRequest {
  readonly path: string;
  readonly options: { readonly method?: 'POST'; readonly body?: unknown };
}
/** The revision check takes no longer key than this, and a server refuses a very long address. */
const LONGEST_PATH = 2048;
/** Each read goes through this. The home answers a long question, which stands in the body, the same. */
export function notebook_request<Read extends keyof NotebookReads>(
  read: Read,
  question: NotebookReads[Read]['question'],
): NotebookRequest {
  const start = `/api/notebook/${read}`;
  if (question === null) return { path: start, options: {} };
  const path = `${start}?question=${encodeURIComponent(JSON.stringify(question))}`;
  return path.length <= LONGEST_PATH
    ? { path, options: {} }
    : { path: start, options: { method: 'POST', body: question } };
}
/** For a POST of `BringInTable`. It answers `BroughtIn`. All other changes go through Things. */
export const BRING_IN_PATH = '/api/notebook/bring-in';
