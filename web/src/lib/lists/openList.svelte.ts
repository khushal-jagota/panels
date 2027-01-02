import type { CreateQueryResult } from "@tanstack/svelte-query";
import type { Field, Filter, ListAnswer, NotebookChange, RowsAnswer, RowsQuestion, RowSource, Sort, View, ViewSettings } from "../../../../server/shared/notebook.ts";
import { NAME_OF_PAGE } from "../../../../server/shared/notebook.ts";
import { createQuery } from "../createQuery";
import { createDateSettings } from "../dates/dateSettings.svelte";
import { queryClient } from "../queryClient";
import type { ListsHost, ValueHost } from "./contracts";
import { lastViewQuery, notebookQuery, saveLastView } from "./home";
import { act, change, isOnItsWayToTheBin, sendFrom, toTheBin, waitingIn } from "./waiting.svelte";
import { listWith, rowsWith, type ShownRow } from "./withChanges";

/** The home sends this many rows at a time, and some more than the screen shows. */
const STEP = 50, MARGIN = 25;
/** A value can move on while the computer sleeps, and a timer then stands still. So the clock is looked at this often. */
const LOOK_AT_CLOCK_MS = 5_000;

export const NAME_FIELD: Field = { id: NAME_OF_PAGE, name: "Name", type: { is: "text" }, list_id: null, choices: [], writer: null, deleted: false };
export const isSet = ({ test, or_empty }: Filter): boolean => {
  if (or_empty) return true;
  if (!test) return false;
  if (test.is === "has_words") return test.words.trim() !== "";
  if (test.is === "numbers" || test.is === "days") return test.from !== null || test.to !== null;
  return test.is === "checked" || (test.is === "one_of" ? test.choice_ids : test.things).length > 0;
};

interface Given {
  readonly of: RowSource;
  readonly place: string;
  readonly host: ListsHost;
}
interface Answered { readonly key: string; readonly from: number; readonly answer: RowsAnswer }

/** One list on the screen: what it shows, and all that a person does to it. */
export class OpenList {
  readonly #given: () => Given;
  readonly #settings = createDateSettings();
  readonly #listQuery!: CreateQueryResult<ListAnswer, Error>;
  readonly #viewQuery!: CreateQueryResult<{ view_id: string | null }, Error>;
  readonly #rowsQuery!: CreateQueryResult<RowsAnswer, Error>;
  /** The one that somebody chose here, until the list goes. */
  #chosenView = $state<string | null>(null);
  /** A filter that somebody works on. It counts at once, and goes to the home when its card closes. */
  draft = $state.raw<Filter | null>(null);
  /** The rows that the screen shows now. */
  #from = $state(0); #count = $state(2 * STEP);
  /** The pointer or the keyboard is in the rows, so none of them moves. */
  resting = $state(false);
  /** Why the home did not take the last act. */
  problem = $state<string | null>(null);
  #last: Answered | null = null;
  #kept: { readonly key: string; readonly rows: readonly ShownRow[] } | null = null;
  /** Rows that came in here. They show although the others keep their places. */
  readonly #mine = new Set<string>();

  /** Call it while a component starts. */
  constructor(given: () => Given) {
    this.#given = given;
    this.#listQuery = createQuery(() => notebookQuery("list", { of: this.of }));
    this.#viewQuery = createQuery(() => lastViewQuery(this.#placeKey));
    this.#rowsQuery = createQuery(() => ({ ...notebookQuery("rows", this.#windowed), enabled: this.view !== null }));
    $effect(() => { this.#last = this.#answered; });
    $effect(() => { this.#kept = this.resting && this.#answered ? { key: this.#answered.key, rows: this.rows } : null; });
    $effect(() => {
      const until = this.#answered?.answer.holds_until;
      return until ? this.#askAgainAt(Date.parse(until)) : undefined;
    });
  }
  #askAgainAt(time: number): () => void {
    let timer: ReturnType<typeof setTimeout>;
    const look = () => {
      clearTimeout(timer);
      if (Date.now() >= time) void this.#rowsQuery.refetch();
      timer = setTimeout(look, Math.max(1_000, Math.min(time - Date.now(), LOOK_AT_CLOCK_MS)));
    };
    timer = setTimeout(look, Math.max(0, Math.min(time - Date.now(), LOOK_AT_CLOCK_MS)));
    const seen = () => { if (document.visibilityState === "visible") look(); };
    document.addEventListener("visibilitychange", seen);
    window.addEventListener("focus", seen);
    return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", seen); window.removeEventListener("focus", seen); };
  }

  get of(): RowSource { return this.#given().of; }
  get host(): ListsHost { return this.#given().host; }
  get #placeKey(): string { return `${this.of.id}@${this.#given().place}`; }
  /** For the values in the cells: their changes also show here until the answer holds them. */
  readonly valueHost: ValueHost = $derived({ ...this.host, send: sendFrom(this.host) });

  // ---- The list, its fields and its views --------------------------------------------------------

  readonly #waiting = $derived.by(() => waitingIn(this.host));
  readonly #shown = $derived(this.#listQuery.data ? listWith(this.#listQuery.data, this.of, this.#waiting) : null);
  /** Undefined until the home answers, and null if it is gone. */
  get list() { return this.#shown ? this.#shown.list : undefined; }
  get error(): Error | null { return this.#listQuery.error ?? this.#rowsQuery.error; }
  get name(): string { const list = this.list; return list?.name || "Untitled list"; }
  readonly #fields = $derived(new Map(this.#shown?.fields.map((field) => [field.id, field])));
  get fields(): readonly Field[] { return this.#shown?.fields ?? []; }
  field(id: string): Field | undefined { return id === NAME_OF_PAGE ? NAME_FIELD : this.#fields.get(id); }
  /** The fields that show, in their order. */
  readonly columns = $derived((this.list?.columns ?? []).flatMap(({ field_id }) => { const field = this.#fields.get(field_id); return field && !field.deleted ? [field] : []; }));
  get views(): readonly View[] { return this.#shown?.views ?? []; }
  readonly view = $derived.by((): View | null => {
    if (!this.#chosenView && this.#viewQuery.isPending) return null;
    const last = this.#chosenView ?? this.#viewQuery.data?.view_id;
    return this.views.find(({ id }) => id === last) ?? this.views[0] ?? null;
  });
  /** Also the one that somebody works on. */
  readonly filters = $derived.by((): readonly Filter[] => {
    const saved = this.view?.filters ?? [], { draft } = this;
    const all = !draft ? saved : saved.some(({ field_id }) => field_id === draft.field_id) ? saved.map((one) => (one.field_id === draft.field_id ? draft : one)) : [...saved, draft];
    return all.filter(({ field_id }) => this.#isThere(field_id));
  });
  readonly sort = $derived(this.view?.sort && this.#isThere(this.view.sort.field_id) ? this.view.sort : null);
  #isThere(id: string): boolean { const field = this.field(id); return field !== undefined && !field.deleted; }

  // ---- Rows --------------------------------------------------------------------------------------

  readonly #question = $derived({ of: this.of, filters: this.filters.filter(isSet), sort: this.sort, time_zone: this.#settings.zone });
  readonly #windowed: RowsQuestion = $derived({ ...this.#question, window: { is: "table", from: this.#from, count: this.#count } });
  readonly #answered = $derived.by((): Answered | null => {
    const answer = this.#rowsQuery.data;
    return answer ? { key: JSON.stringify(this.#windowed), from: this.#from, answer } : this.#last;
  });
  readonly #next = $derived.by(() => {
    const answer = this.#answered?.answer, { list } = this;
    const rows = answer?.rows.is === "table" ? answer.rows.rows : [];
    const next = rowsWith(rows, this.of, this.fields, this.#waiting, list && "new_pages_get" in list ? list.new_pages_get : null, (id) => this.host.nameOf({ kind: "page", id, part: null }));
    return { ...next, rows: next.rows.filter(({ page_id }) => !isOnItsWayToTheBin(page_id)) };
  });
  /** Those of the window. While the pointer is over them, each one stays where it is and only its values change. */
  readonly rows = $derived.by((): readonly ShownRow[] => {
    const { rows, added, gone } = this.#next, kept = this.#kept;
    if (!this.resting || kept?.key !== this.#answered?.key || !kept) return [...rows, ...added];
    const now = new Map([...rows, ...added].map((row) => [row.page_id, row])), stood = new Set(kept.rows.map(({ page_id }) => page_id));
    return [
      ...kept.rows.filter(({ page_id }) => !gone.has(page_id) && !isOnItsWayToTheBin(page_id)).map((row) => now.get(row.page_id) ?? row),
      ...[...rows, ...added].filter(({ page_id }) => !stood.has(page_id) && this.#mine.has(page_id))
    ];
  });
  /** How many rows stand over those of the window. */
  get from(): number { return this.#answered?.from ?? 0; }
  /** Null until the home answers. */
  readonly total = $derived(this.#answered ? this.#answered.answer.total + this.#next.added.length - this.#next.gone.size : null);
  get leftOut(): number { return this.#answered?.answer.left_out ?? 0; }
  get sums() { return this.#answered?.answer.sums ?? {}; }

  /** The screen shows the rows from `first` to `last`. */
  look(first: number, last: number): void {
    const from = Math.max(0, Math.floor((first - MARGIN) / STEP) * STEP);
    this.#from = from;
    this.#count = Math.max(2, Math.ceil((last + MARGIN - from) / STEP)) * STEP;
  }
  /** The pages from one row to another one, also those that the screen does not hold. */
  async pagesBetween(one: number, other: number): Promise<readonly string[]> {
    const from = Math.min(one, other), count = Math.abs(one - other) + 1;
    const { body } = await queryClient.fetchQuery(notebookQuery("rows", { ...this.#question, window: { is: "table", from, count } }));
    return body.rows.is === "table" ? body.rows.rows.map(({ page_id }) => page_id) : [];
  }

  // ---- What a person does ------------------------------------------------------------------------

  async #act(...changes: NotebookChange[]): Promise<void> {
    this.problem = null;
    this.problem = await act(this.host, changes);
  }
  show(view: string): void {
    this.#chosenView = view;
    this.draft = null;
    this.look(0, 0);
    void saveLastView(this.#placeKey, view).catch(() => undefined);
  }
  #changeView<Name extends "name" | "shows" | "sort" | "filters">(name: Name, wants: View[Name]): void {
    const view = this.view!;
    if (JSON.stringify(view[name]) !== JSON.stringify(wants)) void this.#act({ writer: "notebook", about: [{ kind: "view", id: view.id, part: null, field: name }], saw: view[name], wants } as NotebookChange);
  }
  nameView(name: string): void { this.#changeView("name", name); }
  sortBy(sort: Sort | null): void { this.#kept = null; this.#changeView("sort", sort); }
  setFilters(filters: readonly Filter[]): void { this.#changeView("filters", filters.filter(isSet)); }
  /** The filter that somebody worked on goes to the home. */
  keepDraft(): void {
    const { filters } = this;
    this.draft = null;
    this.setFilters(filters);
  }
  addView(settings: ViewSettings, before: string | null = null): string {
    const id = crypto.randomUUID();
    void this.#act(change({ writer: "notebook", about: [{ kind: "view", id, part: null, field: null }], saw: null, wants: { ...settings, of: this.of, place: { before } } }));
    this.show(id);
    return id;
  }
  copyView(): void {
    const { name, shows, by, sort, filters, widths, id } = this.view!;
    const after = this.views[this.views.findIndex((view) => view.id === id) + 1]?.id ?? null;
    this.addView({ name: `${name} copy`, shows, by, sort, filters, widths }, after);
  }
  deleteView(): void {
    const { id, order, ...settings } = this.view!;
    void this.#act(change({ writer: "notebook", about: [{ kind: "view", id, part: null, field: null }], saw: { ...settings, place: { order } }, wants: null }));
    this.show(this.views.find((view) => view.id !== id)!.id);
  }
  moveView(id: string, before: string | null): void {
    const view = this.views.find((one) => one.id === id)!;
    void this.#act(change({ writer: "notebook", about: [{ kind: "view", id, part: null, field: "place" }], saw: { order: view.order }, wants: { before } }));
  }
  setWidth(field: string, width: number | null): void {
    const view = this.view!;
    void this.#act(change({ writer: "notebook", about: [{ kind: "view", id: view.id, part: null, field: `width:${field}` }], saw: view.widths[field] ?? null, wants: width }));
  }

  #column(field: string, wants: { readonly before: string | null } | null): NotebookChange {
    const order = this.list!.columns.find(({ field_id }) => field_id === field)?.order;
    return { writer: "notebook", about: [{ kind: this.of.kind, id: this.of.id, part: null, field: `column:${field}` }], saw: order === undefined ? null : { order }, wants } as NotebookChange;
  }
  isShown(field: string): boolean { return this.list?.columns.some(({ field_id }) => field_id === field) ?? false; }
  showField(field: string): void { void this.#act(this.#column(field, { before: null })); }
  hideField(field: string): void { void this.#act(this.#column(field, null)); }
  moveField(field: string, before: string | null): void { void this.#act(this.#column(field, { before })); }
  /** A new one belongs to this list. In a list of a label, it is a fact of each page. */
  addField(name: string, type: Field["type"]): string {
    const id = crypto.randomUUID(), list_id = this.of.kind === "list" ? this.of.id : null;
    void this.#act(change({ writer: "notebook", about: [{ kind: "field", id, part: null, field: null }], saw: null, wants: { name, type, list_id, choices: [] } }), ...(list_id ? [] : [this.#column(id, { before: null })]));
    return id;
  }
  changeField<Name extends "name" | "type" | "list_id">(field: Field, name: Name, wants: Field[Name]): void {
    if (JSON.stringify(field[name]) !== JSON.stringify(wants)) void this.#act({ writer: "notebook", about: [{ kind: "field", id: field.id, part: null, field: name }], saw: field[name], wants } as NotebookChange);
  }
  deleteField(field: Field): void { void this.#act(change({ writer: "notebook", about: [{ kind: "field", id: field.id, part: null, field: "deleted" }], saw: false, wants: true })); }
  putBackField(field: Field): void {
    void this.#act(change({ writer: "notebook", about: [{ kind: "field", id: field.id, part: null, field: "deleted" }], saw: true, wants: false }), ...(this.isShown(field.id) ? [] : [this.#column(field.id, { before: null })]));
  }

  /** A page that exists, or a new one with this name. */
  addRow(page: string | null, name: string): void {
    const id = page ?? crypto.randomUUID(), { kind, id: of } = this.of;
    this.#mine.add(id);
    const at = { before: null }, own = kind === "list";
    if (!page) void this.#act(change({ writer: "notebook", about: [{ kind: "page", id, part: null, field: null }], saw: null, wants: { name, place: { parent_id: null, before: null }, ...(own ? {} : { label_id: of }), in_lists: own ? [{ list_id: of, place: at }] : [], values: {} } }));
    else if (own) void this.#act(change({ writer: "notebook", about: [{ kind: "page", id, part: null, field: `list:${of}` }], saw: null, wants: at }));
  }
  moveRow({ page_id, order }: ShownRow, before: string | null): void {
    this.#kept = null;
    void this.#act(change({ writer: "notebook", about: [{ kind: "page", id: page_id, part: null, field: `list:${this.of.id}` }], saw: order === null ? null : { order }, wants: { before } }));
  }
  async takeOut(pages: readonly string[]): Promise<void> {
    const places = await this.#placesOf(pages);
    void this.#act(...pages.map((id) => change({ writer: "notebook", about: [{ kind: "page", id, part: null, field: `list:${this.of.id}` }], saw: places.get(id) ?? null, wants: null })));
  }
  /** A chosen page can stand outside the rows of the window. */
  async #placesOf(pages: readonly string[]): Promise<ReadonlyMap<string, { readonly order: string }>> {
    const known = new Map(this.rows.flatMap(({ page_id, order }) => (order === null ? [] : [[page_id, { order }] as const])));
    if (pages.every((id) => known.has(id))) return known;
    const { body } = await queryClient.fetchQuery(notebookQuery("pages", { page_ids: pages }));
    return new Map(body.pages.flatMap((page) => { const at = page?.in_lists.find(({ list_id }) => list_id === this.of.id); return page && at ? [[page.id, { order: at.order }] as const] : []; }));
  }
  /** Without a list, into a new one, which then opens. */
  addTo(list: string | null, pages: readonly string[]): void {
    const id = list ?? crypto.randomUUID();
    void this.#act(
      ...(list ? [] : [change({ writer: "notebook", about: [{ kind: "list", id, part: null, field: null }], saw: null, wants: { name: "", new_pages_get: null, fields: [], views: [] } })]),
      ...pages.map((page) => change({ writer: "notebook", about: [{ kind: "page", id: page, part: null, field: `list:${id}` }], saw: null, wants: { before: null } }))
    );
    if (!list) this.host.open({ kind: "list", id, part: null });
  }
  async toTheBin(kind: "page" | "list", ids: readonly string[]): Promise<void> {
    this.problem = null;
    this.problem = await toTheBin(this.host, kind, ids);
  }
  nameList(name: string): void {
    const { id } = this.of;
    if (this.list && this.list.name !== name) void this.#act(change({ writer: "notebook", about: [{ kind: "list", id, part: null, field: "name" }], saw: this.list.name, wants: name }));
  }
  copyList(): void {
    const id = crypto.randomUUID(), list = this.list!;
    void this.#act(change({ writer: "notebook", about: [{ kind: "list", id, part: null, field: null }], saw: null, wants: { name: `${this.name} copy`, new_pages_get: "new_pages_get" in list ? list.new_pages_get : this.of.id, fields: [], views: [], copy_of: this.of.id } }));
    this.host.open({ kind: "list", id, part: null });
  }
}
