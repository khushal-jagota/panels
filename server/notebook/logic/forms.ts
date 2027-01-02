/**
 * Reads what a window or an agent sent, as a change or a question. A wrong form is a mistake in the code of the
 * caller, so it is an error and not an answer.
 */
import { PlannerError } from '../../core/contracts.ts';
import { is_record } from '../../core/records.ts';
import type {
  ChoiceSettings,
  FieldType,
  LabelSettings,
  NewField,
  NewPage,
  Place,
  PagesQuestion,
  PlaceInTree,
  TreeQuestion,
  Value,
} from '../../shared/notebook.ts';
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

const one_value: Form<Value> = (raw) => {
  const { is, words, choice_id } = object(raw);
  if (is === 'written') return { is, words: text(words) };
  if (is === 'choice') return { is, choice_id: text(choice_id) };
  if (is === 'checked') return { is };
  return wrong('a value: written, choice or checked');
};
/** Words that hold nothing are no value. */
export const value: Form<Value | null> = (raw) => {
  const given = or_null(one_value)(raw);
  return given?.is === 'written' && !given.words.trim() ? null : given;
};
const values: Form<Record<string, Value>> = (raw) =>
  Object.fromEntries(
    Object.entries(object(raw)).flatMap(([field_id, one]) => {
      const given = value(one);
      return given === null ? [] : [[field_id, given]];
    }),
  );

export const field_type: Form<FieldType> = (raw) => {
  const { is, currency, every_year, remind_on_the_day } = object(raw);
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
    default:
      return wrong('a type of field that this home knows');
  }
};
const choice_parts = { name: text, colour: text, ends_here: yes_or_no };
export const choice: Form<ChoiceSettings> = shape<ChoiceSettings>(choice_parts);

export const new_page: Form<Omit<NewPage, 'label_id'> & { label_id: string | null }> = shape({
  name: text,
  place: place_in_tree,
  label_id: (raw) => (raw === undefined ? null : or_null(text)(raw)),
  in_lists: many(shape({ list_id: text, place })),
  values,
});
export const label: Form<LabelSettings> = shape<LabelSettings>({
  name: text,
  icon: text,
  facts: many(text),
});
export const new_field: Form<NewField> = shape<NewField>({
  name: text,
  type: field_type,
  list_id: or_null(text),
  choices: many(shape({ id: or_null(text), ...choice_parts })),
});

export const tree_question: Form<TreeQuestion> = shape<TreeQuestion>({
  open: many(text),
  down_to: or_null(text),
});
export const pages_question: Form<PagesQuestion> = shape<PagesQuestion>({ page_ids: many(text) });
