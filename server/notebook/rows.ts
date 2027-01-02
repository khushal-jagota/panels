/**
 * The rows that a window shows, and a list as a table. All rows take part in the filters, the order
 * and the totals, and only those of the window leave here. A reader thread runs it.
 */
import {
  NAME_OF_PAGE,
  type Field,
  type Meaning,
  type ReadValue,
  type Row,
  type RowGroup,
  type RowOnDay,
  type RowsAnswer,
  type RowsQuestion,
  type RowsShown,
  type Sums,
} from '../shared/notebook.ts';
import { meaning_of } from '../shared/field_types.ts';
import type { ThingAddress } from '../shared/thing_address.ts';
import { all_labels, label_with_id } from './data/labels.ts';
import { list_with_id, pages_of, row_orders } from './data/lists.ts';
import { merged_pages, names_at, page_with_id, pages_with_ids } from './data/pages.ts';
import type { KnownField } from './data/fields.ts';
import {
  many_pages,
  standing_at,
  standing_in,
  type ManyPages,
  type Standing,
} from './data/standing.ts';
import { first_of, handed_in, type Asking, type HandedIn } from './handed_in.ts';
import { columns_shown, fields_for } from './lists.ts';
import * as logic from './logic/rows.ts';
import { csv_line } from './logic/tables.ts';
import { names_of } from './names.ts';

/** By the place of the page in the list, as all rows here. Undefined is empty. */
type Means = readonly (Meaning | undefined)[];
type Window<Is> = Extract<RowsQuestion['window'], { is: Is }>;

class Rows {
  readonly #asking: Asking;
  readonly #sql: Asking['reading']['sql'];
  readonly #question: RowsQuestion;
  readonly #merged: ReadonlyMap<string, string>;
  readonly #fields: ReadonlyMap<string, KnownField>;
  readonly #means = new Map<string, Means>();
  readonly #handed_in = new Map<string, HandedIn | null>();
  /** When a moment is, in the time zone of the question. */
  readonly local: logic.Local;
  /** All pages of the list, in its own order. */
  readonly #all: ManyPages;
  /** Those that pass, in the order of the question. */
  readonly passing: readonly number[];
  readonly columns: readonly KnownField[];

  constructor(asking: Asking, question: RowsQuestion) {
    const { sql } = asking.reading;
    this.#asking = asking;
    this.#sql = sql;
    this.#question = question;
    this.local = logic.local_time(question.time_zone);
    this.#merged = merged_pages(sql);
    const { of } = question;
    const there =
      of === null || (of.kind === 'list' ? list_with_id(sql, of.id) : label_with_id(sql, of.id));
    const fields = fields_for(sql, of, asking.parts);
    this.#fields = new Map(
      fields.filter(({ deleted }) => !deleted).map((field) => [field.id, field]),
    );
    this.#all = many_pages(there ? this.#without_old(pages_of(sql, of)) : []);
    this.columns = of
      ? columns_shown(sql, [of], fields)(of.id).map(({ field_id }) => this.#fields.get(field_id)!)
      : [];
    this.passing = this.#sorted(this.#filtered());
  }
  get left_out(): number {
    return this.#all.ids.length - this.passing.length;
  }
  /** A page that became one with another gives its place to that one. */
  #without_old(pages: readonly string[]): readonly string[] {
    if (!this.#merged.size) return pages;
    const own = new Set(pages);
    const stays = (id: string): string => this.#merged.get(id) ?? id;
    // A label counts only if the page that stays has it.
    const moves = this.#question.of?.kind === 'list';
    return [
      ...new Set(
        pages.filter((id) => !this.#merged.has(id) || (moves && !own.has(stays(id)))).map(stays),
      ),
    ];
  }
  field(id: string): KnownField | undefined {
    return this.#fields.get(id);
  }
  /** How a field reads the value of each page of the list. */
  means(field: KnownField): Means {
    const known = this.#means.get(field.id);
    if (known) return known;
    const read = reader(field);
    const handed = this.#from_others(field);
    const means = handed
      ? handed.values.map((one) => one?.means)
      : this.#standing(field).map((value) => (value && read(value)) ?? undefined);
    this.#means.set(field.id, means);
    return means;
  }
  #standing(field: KnownField) {
    return standing_at(this.#sql, field, this.#all, this.#merged);
  }
  #from_others(field: KnownField): HandedIn | null {
    const known = this.#handed_in.get(field.id);
    if (known !== undefined) return known;
    const handed = handed_in(this.#asking, field, this.#all, (id) => {
      const followed = this.#fields.get(id);
      return followed ? this.#standing(followed) : null;
    });
    this.#handed_in.set(field.id, handed);
    return handed;
  }
  /** The earliest time over all pages, also those that do not pass or show. */
  get holds_until(): string | null {
    return first_of(
      [
        ...this.columns,
        ...fields_asked(this.#question).flatMap((id) => this.#fields.get(id) ?? []),
      ].map((field) => this.#from_others(field)?.until ?? null),
    );
  }
  #filtered(): readonly number[] {
    const tests = this.#question.filters.flatMap((filter) => {
      if (filter.field_id === NAME_OF_PAGE) {
        if (filter.test && filter.test.is !== 'has_words') return [];
        const names = this.page_names();
        const pass = logic.passes(filter, { is: 'text' }, this.local);
        return [(row: number) => pass(named(names[row]))];
      }
      const field = this.#fields.get(filter.field_id);
      if (!field || (filter.test && !logic.can_ask(filter.test, field.type))) return [];
      const means = this.means(field);
      const pass = logic.passes(filter, field.type, this.local);
      return [(row: number) => pass(means[row])];
    });
    const rows = Array.from(this.#all.ids, (_id, row) => row);
    return tests.length ? rows.filter((row) => tests.every((test) => test(row))) : rows;
  }
  #sorted(rows: readonly number[]): readonly number[] {
    const { sort } = this.#question;
    if (!sort) return rows;
    if (sort.field_id === NAME_OF_PAGE) {
      const names = this.page_names();
      const key = logic.sort_key({ type: { is: 'text' }, choices: [] }, () => '', this.local);
      return logic.sorted(rows, (row) => key(named(names[row])), sort.down);
    }
    const field = this.#fields.get(sort.field_id);
    if (!field) return rows;
    const means = this.means(field);
    const key = logic.sort_key(field, this.names(links_in(means)), this.local);
    return logic.sorted(rows, (row) => key(means[row]), sort.down);
  }
  #all_names: readonly string[] | undefined;
  page_names(): readonly string[] {
    if (this.#all_names) return this.#all_names;
    const names: string[] = [];
    for (const { at, name } of names_at(this.#sql, this.#all.sorted))
      names[this.#all.places[at]!] = name;
    return (this.#all_names = names);
  }
  names(things: Iterable<ThingAddress>): (thing: ThingAddress) => string {
    const { reading, parts } = this.#asking;
    return names_of(reading.sql, reading.viewer, parts.kinds, things);
  }

  /** Over all rows that pass. */
  sums(rows: readonly number[]): Sums {
    const sums: Record<string, number> = {};
    for (const field of this.columns) {
      if (field.type.is !== 'number' && field.type.is !== 'money') continue;
      const means = this.means(field);
      let sum = 0;
      for (const row of rows) {
        const one = means[row];
        if (one?.is === 'number') sum += one.number;
      }
      // Cents such as 0.1 and 0.2 leave a rest far behind the point.
      sums[field.id] = Number(sum.toPrecision(15));
    }
    return sums;
  }
  group(
    rows: readonly number[],
    from: number,
    count: number,
  ): Omit<RowGroup, 'rows'> & {
    shown: readonly number[];
  } {
    return { total: rows.length, sums: this.sums(rows), shown: rows.slice(from, from + count) };
  }
  /** All that a screen shows of these pages. Each one is read once, also if it stands twice. */
  shown(rows: readonly number[], more: KnownField | undefined): (row: number) => Row {
    const ids = [...new Set(rows)].map((row) => this.#all.ids[row]!);
    const pages = new Map(pages_with_ids(this.#sql, ids).map((page) => [page.page_id, page]));
    const labels = new Set(all_labels(this.#sql).map(({ id }) => id));
    const { of } = this.#question;
    const orders =
      of?.kind === 'list' ? row_orders(this.#sql, of.id, ids, this.#merged) : new Map();
    const fields = [...new Set([...this.columns, ...(more ? [more] : [])])].map((field) => {
      const handed = this.#from_others(field)?.values;
      return {
        id: field.id,
        on: handed ? (row: number) => handed[row] : this.#written(field, ids),
      };
    });
    return (row) => {
      const id = this.#all.ids[row]!;
      const { name, label_id } = pages.get(id)!;
      const values: Record<string, Row['values'][string]> = {};
      for (const field of fields) {
        const one = field.on(row);
        if (one) values[field.id] = one;
      }
      return {
        page_id: id,
        name,
        label_id: label_id !== null && labels.has(label_id) ? label_id : null,
        order: orders.get(id) ?? null,
        values,
      };
    };
  }
  #written(field: KnownField, ids: readonly string[]): (row: number) => ReadValue | undefined {
    const values = standing_in(this.#sql, field, ids, this.#merged);
    const read = reader(field);
    return (row) => {
      const value = values.get(this.#all.ids[row]!)?.value;
      const means = value && read(value);
      return means ? { means, value } : undefined;
    };
  }
  on_day(row: number, day: string): RowOnDay {
    const page_id = this.#all.ids[row]!;
    return { page_id, name: page_with_id(this.#sql, page_id)!.name, day };
  }
}
/** The fields of its filters, its sort and its window. The columns come from the list. */
export function fields_asked({ filters, sort, window }: RowsQuestion): readonly string[] {
  const by = window.is === 'table' ? [] : [window.by];
  return [...filters.map(({ field_id }) => field_id), ...(sort ? [sort.field_id] : []), ...by];
}
/** Many pages have the same words, such as the name of a city, so each one is read once. */
function reader({ type, choices }: KnownField): (value: Standing['value']) => Meaning | null {
  const known = new Map<string, Meaning | null>();
  return (value) => {
    if (value.is !== 'written') return meaning_of(type, choices, value);
    let means = known.get(value.words);
    if (means === undefined) known.set(value.words, (means = meaning_of(type, choices, value)));
    return means;
  };
}
const named = (text: string | undefined): Meaning | undefined =>
  text ? { is: 'text', text } : undefined;
function* links_in(values: Iterable<Meaning | undefined>): Iterable<ThingAddress> {
  for (const one of values) if (one?.is === 'links') yield* one.to;
}

export function read_rows(asking: Asking, question: RowsQuestion): RowsAnswer {
  const rows = new Rows(asking, question);
  return {
    rows: in_window(rows, question.window),
    total: rows.passing.length,
    left_out: rows.left_out,
    sums: rows.sums(rows.passing),
    holds_until: rows.holds_until,
  };
}
function in_window(rows: Rows, window: RowsQuestion['window']): RowsShown {
  switch (window.is) {
    case 'table': {
      const shown = rows.passing.slice(window.from, window.from + window.count);
      return { is: 'table', rows: shown.map(rows.shown(shown, undefined)) };
    }
    case 'board':
      return on_board(rows, window);
    case 'calendar':
      return in_calendar(rows, window);
  }
}
function on_board(rows: Rows, window: Window<'board'>): RowsShown {
  const field = rows.field(window.by);
  const means = field && rows.means(field);
  const choices: readonly Field['choices'][number][] =
    field?.type.is === 'choice' ? field.choices : [];
  const groups = new Map<string | null, number[]>([
    [null, []],
    ...choices.map(({ id }) => [id, []] as [string, number[]]),
  ]);
  for (const row of rows.passing) {
    const one = means?.[row];
    (groups.get(one?.is === 'choice' ? one.choice_id : null) ?? groups.get(null)!).push(row);
  }
  const columns = [...groups]
    .filter(([choice_id, own]) => choice_id !== null || own.length)
    .map(([choice_id, own]) => {
      const scrolled = window.columns.find((one) => one.choice_id === choice_id);
      const { from, count } = scrolled ?? { from: 0, count: window.count };
      return { choice_id, ...rows.group(own, from, count) };
    });
  const as_row = rows.shown(
    columns.flatMap(({ shown }) => shown),
    field,
  );
  return {
    is: 'board',
    columns: columns.map(({ shown, ...column }) => ({ ...column, rows: shown.map(as_row) })),
  };
}
function in_calendar(rows: Rows, { by, from, to, count }: Window<'calendar'>): RowsShown {
  const field = rows.field(by);
  const means = field && rows.means(field);
  const yearly = field?.type.is === 'date' && field.type.every_year;
  const on_days = new Map<string, number[]>();
  const no_day: number[] = [];
  let before: { row: number; day: string } | null = null;
  let after: { row: number; day: string } | null = null;
  for (const row of rows.passing) {
    const one = logic.day_in(means?.[row], rows.local);
    if (one === null) {
      no_day.push(row);
      continue;
    }
    for (const day of logic.days_in(one, yearly, from, to)) {
      const there = on_days.get(day);
      if (there) there.push(row);
      else on_days.set(day, [row]);
    }
    const earlier = logic.day_outside(one, yearly, 'before', from);
    if (earlier !== null && (!before || earlier > before.day)) before = { row, day: earlier };
    const later = logic.day_outside(one, yearly, 'after', to);
    if (later !== null && (!after || later < after.day)) after = { row, day: later };
  }
  const days = [...on_days]
    .sort(([one], [other]) => (one < other ? -1 : 1))
    .map(([day, own]) => ({ day, ...rows.group(own, 0, count) }));
  const { shown: first, ...rest } = rows.group(no_day, 0, count);
  const as_row = rows.shown([...days.flatMap(({ shown }) => shown), ...first], field);
  return {
    is: 'calendar',
    days: days.map(({ shown, ...one }) => ({ ...one, rows: shown.map(as_row) })),
    no_day: { ...rest, rows: first.map(as_row) },
    before: before && rows.on_day(before.row, before.day),
    after: after && rows.on_day(after.row, after.day),
  };
}

/** All rows of the question as a CSV file, in the form that `bring-in` reads again. */
export function read_table(asking: Asking, question: RowsQuestion): string {
  const rows = new Rows(asking, question);
  const names = rows.page_names();
  const columns = rows.columns.map((field) => ({ field, means: rows.means(field) }));
  const linked = columns.flatMap(({ means }) => [...links_in(means)]);
  const name_of = rows.names(linked);
  const lines = rows.passing.map((row) => [
    names[row]!,
    ...columns.map(({ field, means }) => {
      const one = means[row];
      return one ? said(one, field.choices, name_of, rows.local) : '';
    }),
  ]);
  return [['Name', ...rows.columns.map((field) => field.name)], ...lines].map(csv_line).join('\n');
}
function said(
  means: Meaning,
  choices: Field['choices'],
  name: (thing: ThingAddress) => string,
  local: logic.Local,
): string {
  switch (means.is) {
    case 'text':
      return means.text;
    case 'number':
      return String(means.number);
    case 'day':
      return means.day;
    case 'moment':
      return logic.moment_in_words(means.at, local);
    case 'choice':
      return choices.find(({ id }) => id === means.choice_id)!.name;
    case 'checked':
      return 'yes';
    case 'links':
      return means.to.map(name).filter(Boolean).join(', ');
    case 'does_not_fit':
      return means.words;
  }
}
