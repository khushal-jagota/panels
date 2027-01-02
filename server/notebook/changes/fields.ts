import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../../core/database/contracts.ts';
import {
  NOTEBOOK_ID,
  type ChoiceSettings,
  type FieldType,
  type NewField,
  type Place,
} from '../../shared/notebook.ts';
import type { Line } from '../../things/index.ts';
import * as data from '../data/fields.ts';
import { field_has_links } from '../data/links.ts';
import { drop_columns_of_field, list_with_id, put_column } from '../data/lists.ts';
import { names_of_pages } from '../data/pages.ts';
import {
  choice_has_pages,
  field_has_values,
  renew_contact_keys,
  words_in_field,
} from '../data/values.ts';
import { choice_with_words, same_words } from '../../shared/field_types.ts';
import { choice_from_words, MOST_CHOICES_FROM_WORDS } from '../logic/choices.ts';
import * as form from '../logic/forms.ts';
import { order_between } from '../logic/order.ts';
import { only_list, renew_back_side } from './back_sides.ts';
import { note_field } from './days.ts';
import { links_from_words } from './values.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

const settings = ({ name, colour, ends_here }: ChoiceSettings): ChoiceSettings => ({
  name,
  colour,
  ends_here,
});
function require_new_choice(sql: ReadSql, id: string): void {
  if (!NOTEBOOK_ID.test(id)) refuse('This id is not random.');
  if (data.choice_row(sql, id)) refuse('A choice with this id exists.');
}
function require_other_names(name: string, others: readonly { readonly name: string }[]): void {
  if (!name.trim()) refuse('A choice needs a name.');
  if (others.some((other) => same_words(other.name, name)))
    refuse(`This field has the choice "${name}" already.`);
}

/** The lists that show a field as a part of their own. The history of each one names its changes. */
const lists_with = ({ list_id, type }: Pick<data.KnownField, 'list_id' | 'type'>) =>
  [list_id, only_list(type)].flatMap((id) => (id === null ? [] : [{ kind: 'list', id }]));
function require_lists(sql: ReadSql, ids: readonly (string | null)[]): void {
  for (const id of ids) if (id !== null && !list_with_id(sql, id)) refuse('This list is gone.');
}

/** A date that follows a link: that field stands on the same pages. */
function require_followed(
  { tx, change }: Writing,
  { type, list_id }: Pick<data.KnownField, 'type' | 'list_id'>,
): void {
  if (type.is !== 'linked_date' || change.way_back) return;
  const followed = data.field_with_id(tx, type.field_id) ?? refuse('This field is gone.');
  if (followed.type.is !== 'link' && followed.type.is !== 'link_back')
    refuse('A linked date needs a field that links.');
  if (followed.list_id !== null && followed.list_id !== list_id)
    refuse('The field that links belongs to another list.');
}

/** As the last column of its list. */
export function make_field(writing: Writing, id: string, wants: NewField): NewField {
  const { tx, change } = writing;
  const only = only_list(wants.type);
  require_lists(tx, [wants.list_id, change.way_back ? null : only]);
  require_followed(writing, wants);
  const choices = wants.choices.map((choice) => ({ ...choice, id: choice.id ?? randomUUID() }));
  for (const [at, choice] of choices.entries()) {
    require_new_choice(tx, choice.id);
    require_other_names(choice.name, choices.slice(0, at));
  }
  const field = { ...wants, choices };
  data.add_field(tx, id, field);
  if (wants.list_id !== null) put_column(tx, wants.list_id, id, { before: null });
  renew_back_side(tx, null, data.field_with_id(tx, id));
  return field;
}
export const field_thing: Made = {
  read: form.new_field,
  now(sql, id): NewField | null {
    const field = data.field_with_id(sql, id);
    if (!field) return null;
    if (field.type.is === 'link_back') refuse('This field comes and goes with the one that links.');
    const choices = field.choices.map((choice) => ({ id: choice.id, ...settings(choice) }));
    return { name: field.name, type: field.type, list_id: field.list_id, choices };
  },
  make(writing, id, raw) {
    const after = make_field(writing, id, form.new_field(raw));
    return { after, also: lists_with(after) };
  },
  take_away({ tx }, id) {
    if (field_has_values(tx, id) || field_has_links(tx, id))
      refuse('Pages have a value in this field.');
    renew_back_side(tx, data.field_with_id(tx, id), null);
    drop_columns_of_field(tx, id);
    data.drop_field(tx, id);
  },
};

export function change_of_field(writing: Writing, id: string, name: string): Property {
  const { tx } = writing;
  const field = data.field_with_id(tx, id) ?? gone();
  if (field.type.is === 'link_back' && name !== 'name')
    refuse('This is the other side of a field that links. Change that one.');
  const also = lists_with(field);
  /** Gives back what the other side needs too. */
  const save = (after: data.KnownField): void => {
    require_followed(writing, after);
    data.save_field(tx, after);
    renew_back_side(tx, field, after);
    note_field(writing, field, after);
  };
  const choice_id = id_in(name, 'choice');
  if (choice_id !== null) return choice_property(writing, field, choice_id) as Property;
  const placed = id_in(name, 'place_of_choice');
  if (placed !== null) return choice_place(writing, field, placed) as Property;
  switch (name) {
    case 'name':
      return {
        now: field.name,
        read: form.text,
        write(wants) {
          data.name_field(tx, id, wants as string);
          return { after: wants, also };
        },
      };
    case 'deleted':
      return {
        now: field.deleted,
        what: field.deleted ? 'brought_back' : 'deleted',
        read: form.yes_or_no,
        write(wants) {
          save({ ...field, deleted: wants as boolean });
          return { after: wants, also };
        },
      };
    case 'type':
      return {
        now: field.type,
        read: form.field_type,
        write(wants) {
          const type = wants as FieldType;
          const after = { ...field, type };
          if (!writing.change.way_back) require_lists(tx, [only_list(type)]);
          save(after);
          renew_contact_keys(tx, id, field.type, type);
          return {
            after: type,
            more_lines: writing.change.way_back ? [] : from_words(writing, field, after),
            also: [...also, ...lists_with({ list_id: null, type })],
          };
        },
      };
    case 'list_id':
      return {
        now: field.list_id,
        what: 'moved',
        read: form.or_null(form.text),
        write(wants) {
          const list_id = wants as string | null;
          require_lists(tx, [list_id]);
          save({ ...field, list_id });
          return { after: list_id, also: [...also, ...lists_with({ ...field, list_id })] };
        },
      };
    default:
      return unknown_property(name);
  }
}

function choice_property(
  { tx, change }: Writing,
  field: data.KnownField,
  choice_id: string,
): Property<ChoiceSettings | null> {
  const choice = field.choices.find(({ id }) => id === choice_id);
  return {
    now: choice ? settings(choice) : null,
    what: choice ? (change.wants === null ? 'deleted' : 'changed') : 'made',
    read: form.or_null(form.choice),
    write(wants) {
      if (wants === null) {
        if (change.way_back && choice_has_pages(tx, field.id, choice_id))
          refuse('Pages have this choice.');
        data.delete_choice(tx, choice_id);
        return { after: null };
      }
      require_other_names(
        wants.name,
        field.choices.filter(({ id }) => id !== choice_id),
      );
      const deleted = data.choice_row(tx, choice_id)?.field_id === field.id;
      if (choice || deleted) data.save_choice(tx, choice_id, wants);
      else {
        require_new_choice(tx, choice_id);
        data.add_choice(tx, field.id, { id: choice_id, ...wants });
      }
      return { after: wants };
    },
  };
}
function choice_place({ tx }: Writing, field: data.KnownField, choice_id: string): Property<Place> {
  const choice = field.choices.find(({ id }) => id === choice_id) ?? gone();
  return {
    now: { order: choice.order },
    what: 'moved',
    read: form.place,
    write(wants) {
      const others = field.choices.filter(({ id }) => id !== choice_id);
      const order = 'order' in wants ? wants.order : order_before(others, wants.before);
      data.place_choice(tx, choice_id, order);
      return { after: { order } };
    },
  };
}
function order_before(
  others: readonly { readonly id: string; readonly order: string }[],
  before: string | null,
): string {
  const high = others.find(({ id }) => id === before)?.order ?? null;
  const low = others.findLast(({ order }) => high === null || order < high)?.order ?? null;
  return order_between(low, high);
}
/** What a new type takes from the words that stand there. An undo brings each line of it back. */
function from_words(writing: Writing, before: data.KnownField, after: data.KnownField): Line[] {
  const { type } = after;
  if (type.is === 'choice') return choices_from_words(writing, before);
  if (type.is !== 'link' || before.type.is === 'link' || type.only?.is === 'kind') return [];
  return links_from_words(writing, after, names_of_pages(writing.tx));
}
/** A new type `choice` makes its choices from the words. No value moves. */
function choices_from_words({ tx, change }: Writing, field: data.KnownField): Line[] {
  const taken: { readonly name: string; readonly made_from?: string | null }[] = [...field.choices];
  const lines: Line[] = [];
  for (const words of words_in_field(tx, field.id)) {
    if (lines.length === MOST_CHOICES_FROM_WORDS) break;
    if (choice_with_words(taken, words)) continue;
    const id = randomUUID();
    const choice = choice_from_words(words, taken.length);
    data.add_choice(tx, field.id, { id, ...choice }, choice.name);
    taken.push({ name: choice.name, made_from: choice.name });
    lines.push({
      change: change.number,
      what: 'made',
      about: [{ kind: 'field', id: field.id, part: null, field: `choice:${id}` }],
      before: null,
      after: choice,
    });
  }
  return lines;
}
