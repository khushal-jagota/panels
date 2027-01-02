/**
 * Reads what a window or an agent sent, as a change or a question. A wrong form is a mistake in the
 * code of the caller, so it is an error and not an answer.
 */
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import type {
  BringInTable,
  ChoiceSettings,
  FieldType,
  Filter,
  FilterTest,
  LabelSettings,
  ListQuestion,
  NewField,
  NewList,
  NewPage,
  NewView,
  Place,
  PagesQuestion,
  PlaceInTree,
  RowSource,
  RowsQuestion,
  RowsWindow,
  Sort,
  TreeQuestion,
  Value,
  ViewSettings,
} from '../../shared/notebook.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';
import { is_order } from './order.ts';

export type Form<T> = (raw: unknown) => T;
const wrong = (expected: string): never => {
  throw new PlannerError('validation', `the notebook needs ${expected}`);
};
export const text: Form<string> = (raw) => (typeof raw === 'string' ? raw : wrong('a text'));
export const yes_or_no: Form<boolean> = (raw) =>
  typeof raw === 'boolean' ? raw : wrong('true or false');
export const or_null =
  <T>(form: Form<T>): Form<T | null> =>
  (raw) =>
    raw === null ? null : form(raw);
export const many =
  <T>(form: Form<T>): Form<T[]> =>
  (raw) =>
    Array.isArray(raw) ? raw.map(form) : wrong('a list');
const object = (raw: unknown): Record<string, unknown> =>
  is_record(raw) ? raw : wrong('an object');
/** Takes only the named parts, so two objects can be compared. */
const shape =
  <T>(parts: { readonly [Name in keyof T]-?: Form<T[Name]> }): Form<T> =>
  (raw) => {
    const given = object(raw);
    const names = Object.keys(parts) as (keyof T & string)[];
    return Object.fromEntries(names.map((name) => [name, parts[name](given[name])])) as T;
  };

const order: Form<string> = (raw) => {
  const given = text(raw);
  return is_order(given) ? given : wrong('an order that the home made');
};
export const place: Form<Place> = (raw) => {
  const given = object(raw);
  return given.order === undefined
    ? { before: or_null(text)(given.before) }
    : { order: order(given.order) };
};
export const place_in_tree: Form<PlaceInTree> = (raw) => ({
  ...place(raw),
  parent_id: or_null(text)(object(raw).parent_id),
});

const address: Form<ThingAddress> = shape<ThingAddress>({
  kind: text,
  id: text,
  part: or_null(text),
});
const one_value: Form<Value> = (raw) => {
  const { is, words, choice_id, to } = object(raw);
  if (is === 'written') return { is, words: text(words) };
  if (is === 'choice') return { is, choice_id: text(choice_id) };
  if (is === 'checked') return { is };
  if (is === 'links') return { is, to: many(address)(to) };
  return wrong('a value: written, choice, checked or links');
};
/** Words that hold nothing are no value, and no links are none. */
export const value: Form<Value | null> = (raw) => {
  const given = or_null(one_value)(raw);
  const empty =
    (given?.is === 'written' && !given.words.trim()) || (given?.is === 'links' && !given.to.length);
  return empty ? null : given;
};
const values: Form<Record<string, Value>> = (raw) =>
  Object.fromEntries(
    Object.entries(object(raw)).flatMap(([field_id, one]) => {
      const given = value(one);
      return given === null ? [] : [[field_id, given]];
    }),
  );

const only: Form<Extract<FieldType, { is: 'link' }>['only']> = (raw) => {
  if (raw === null) return null;
  const { is, kind, list_id } = object(raw);
  if (is === 'kind') return { is, kind: text(kind) };
  if (is === 'list') return { is, list_id: text(list_id) };
  return wrong('one kind or one list for a field that links');
};
export const field_type: Form<FieldType> = (raw) => {
  const given = object(raw);
  const { is, currency, every_year, remind_on_the_day } = given;
  switch (is) {
    case 'text':
    case 'number':
    case 'choice':
    case 'check':
    case 'mail':
    case 'phone':
      return { is };
    case 'money':
      return typeof currency === 'string' && /^[A-Z]{3}$/.test(currency)
        ? { is, currency }
        : wrong('a currency such as EUR');
    case 'date':
      return {
        is,
        every_year: yes_or_no(every_year),
        remind_on_the_day: yes_or_no(remind_on_the_day),
      };
    case 'linked_date':
      return { is, field_id: text(given.field_id) };
    case 'link':
      return {
        is,
        only: only(given.only),
        brings_messages: or_null(yes_or_no)(given.brings_messages),
      };
    default:
      return wrong('a type of field that a person can choose');
  }
};
const choice_parts = { name: text, colour: text, ends_here: yes_or_no };
export const choice: Form<ChoiceSettings> = shape<ChoiceSettings>(choice_parts);

export const new_page: Form<Omit<NewPage, 'label_id'> & { label_id: string | null | undefined }> =
  shape({
    name: text,
    place: place_in_tree,
    label_id: (raw) => (raw === undefined ? undefined : or_null(text)(raw)),
    in_lists: many(shape({ list_id: text, place })),
    values,
  });
export const label: Form<LabelSettings> = shape<LabelSettings>({
  name: text,
  icon: text,
  facts: many(text),
});
const field_parts = {
  name: text,
  type: field_type,
  choices: many(shape({ id: or_null(text), ...choice_parts })),
};
export const new_field: Form<NewField> = shape<NewField>({
  ...field_parts,
  list_id: or_null(text),
});

// ---- Lists and views ---------------------------------------------------------------------------

const number: Form<number> = (raw) => (Number.isFinite(raw) ? (raw as number) : wrong('a number'));
const count: Form<number> = (raw) =>
  Number.isInteger(raw) && (raw as number) >= 0 ? (raw as number) : wrong('a whole number');
const day: Form<string> = (raw) =>
  /^\d{4}-\d{2}-\d{2}$/.test(text(raw)) ? text(raw) : wrong('a day such as 2027-01-12');
const one_of =
  <T extends string>(...names: readonly T[]): Form<T> =>
  (raw) =>
    names.includes(raw as T) ? (raw as T) : wrong(names.join(', '));

const test: Form<FilterTest> = (raw) => {
  const given = object(raw);
  const { is } = given;
  switch (is) {
    case 'has_words':
      return { is, words: text(given.words) };
    case 'numbers':
      return { is, from: or_null(number)(given.from), to: or_null(number)(given.to) };
    case 'days':
      return { is, from: or_null(day)(given.from), to: or_null(day)(given.to) };
    case 'one_of':
      return { is, choice_ids: many(text)(given.choice_ids) };
    case 'checked':
      return { is, checked: yes_or_no(given.checked) };
    case 'links_to':
      return { is, things: many(address)(given.things) };
    default:
      return wrong('a test that a filter knows');
  }
};
export const filters: Form<Filter[]> = many(
  shape<Filter>({ field_id: text, test: or_null(test), or_empty: yes_or_no }),
);
export const sort: Form<Sort> = shape<Sort>({ field_id: text, down: yes_or_no });
export const shows = one_of<ViewSettings['shows']>('table', 'board', 'calendar');
export const width: Form<number> = number;
const view_parts = {
  name: text,
  shows,
  by: or_null(text),
  sort: or_null(sort),
  filters,
  widths: ((raw) =>
    Object.fromEntries(
      Object.entries(object(raw)).map(([field_id, one]) => [field_id, width(one)]),
    )) as Form<Record<string, number>>,
};
const source: Form<RowSource> = shape<RowSource>({
  kind: one_of<RowSource['kind']>('list', 'label'),
  id: text,
});
export const new_view: Form<NewView> = shape<NewView>({ ...view_parts, of: source, place });
export const new_list: Form<Omit<NewList, 'copy_of'> & { copy_of: string | undefined }> = shape({
  name: text,
  new_pages_get: or_null(text),
  fields: many(shape({ id: or_null(text), ...field_parts })),
  views: many(shape({ id: or_null(text), ...view_parts })),
  copy_of: (raw) => (raw === undefined ? undefined : text(raw)),
});

// ---- Questions ---------------------------------------------------------------------------------

export const tree_question: Form<TreeQuestion> = shape<TreeQuestion>({
  open: many(text),
  down_to: or_null(text),
});
export const pages_question: Form<PagesQuestion> = shape<PagesQuestion>({ page_ids: many(text) });
export const list_question: Form<ListQuestion> = shape<ListQuestion>({ of: source });
const window: Form<RowsWindow> = (raw) => {
  const given = object(raw);
  const { is } = given;
  switch (is) {
    case 'table':
      return { is, from: count(given.from), count: count(given.count) };
    case 'board':
      return {
        is,
        by: text(given.by),
        count: count(given.count),
        columns: many(shape({ choice_id: or_null(text), from: count, count }))(given.columns),
      };
    case 'calendar':
      return {
        is,
        by: text(given.by),
        from: day(given.from),
        to: day(given.to),
        count: count(given.count),
      };
    default:
      return wrong('a window of a table, a board or a calendar');
  }
};
export const rows_question: Form<RowsQuestion> = shape<RowsQuestion>({
  of: or_null(source),
  filters,
  sort: or_null(sort),
  window,
  time_zone: text,
});
export const table_to_bring_in: Form<BringInTable> = shape<BringInTable>({
  act_id: text,
  list_id: text,
  text,
  has_names: yes_or_no,
});
