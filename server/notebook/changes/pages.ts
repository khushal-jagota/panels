import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { PlaceInTree, Value } from '../../shared/notebook.ts';
import { field_with_id, type KnownField } from '../data/fields.ts';
import { label_with_id } from '../data/labels.ts';
import * as data from '../data/pages.ts';
import * as values from '../data/values.ts';
import { choice_with_words } from '../../shared/field_types.ts';
import * as form from '../logic/forms.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

function require_label(sql: ReadSql, id: string | null): void {
  if (id !== null && !label_with_id(sql, id)) refuse('This label is gone.');
}
/** A page cannot stand in itself, also not with pages between them. */
function require_parent(sql: ReadSql, page_id: string, parent_id: string | null): void {
  if (parent_id === null) return;
  const parent = data.page_with_id(sql, parent_id) ?? refuse('The page to put it in is gone.');
  const line = [parent, ...data.pages_above(sql, parent)].map((page) => page.page_id);
  if (line.includes(page_id)) refuse('A page cannot stand in itself.');
}
/**
 * Words that name a choice become that choice, so they follow it to a new name. An undo can bring a
 * deleted choice back to a page. It is empty until somebody brings the choice back too.
 */
function ready_value({ change }: Writing, field: KnownField, value: Value | null): Value | null {
  if (field.type.is !== 'choice') return value;
  if (value?.is === 'written') {
    const choice = choice_with_words(field.choices, value.words);
    return choice ? { is: 'choice', choice_id: choice.id } : value;
  }
  if (value?.is === 'choice' && !change.way_back) {
    if (!field.choices.some(({ id }) => id === value.choice_id)) refuse('This choice is gone.');
  }
  return value;
}
const field_of_value = (sql: ReadSql, id: string): KnownField =>
  field_with_id(sql, id) ?? refuse('This field is gone.');

function write_value(
  { tx, act, change, now }: Writing,
  page_id: string,
  field: KnownField,
  value: Value | null,
): void {
  const back = change.way_back?.is === 'undo' ? change.way_back.act : null;
  if (back !== null) values.forget_reached(tx, page_id, field.id, back);
  let since = now;
  if (value?.is === 'choice') {
    const reached = values
      .reached_choices(tx, [page_id])
      .find((one) => one.field_id === field.id && one.choice_id === value.choice_id);
    if (back !== null && reached) since = reached.at;
    else values.note_reached(tx, page_id, field.id, value.choice_id, act.id, now);
  }
  values.save_value(tx, page_id, field, value, since);
}

type WholePage = ReturnType<typeof form.new_page>;
export const page_thing: Made = {
  read: form.new_page,
  now(sql, id): WholePage | null {
    const page = data.page_with_id(sql, id);
    if (!page) return null;
    return {
      name: page.name,
      place: { order: page.place, parent_id: page.parent_id },
      label_id: page.label_id,
      in_lists: [],
      values: Object.fromEntries(
        values.values_of_pages(sql, [id]).map(({ field_id, value }) => [field_id, value]),
      ),
    };
  },
  make(writing, id, raw) {
    const { tx, now } = writing;
    const wants = form.new_page(raw);
    if (wants.in_lists.length) refuse('This list is gone.');
    const { parent_id } = wants.place;
    if (!writing.change.way_back) require_label(tx, wants.label_id);
    require_parent(tx, id, parent_id);
    const order = data.order_in_tree(tx, wants.place);
    data.add_page(tx, {
      page_id: id,
      name: wants.name,
      label_id: wants.label_id,
      parent_id,
      place: order,
      made_at: now,
    });
    for (const [field_id, value] of Object.entries(wants.values)) {
      const field = field_of_value(tx, field_id);
      write_value(writing, id, field, ready_value(writing, field, value));
    }
    return page_thing.now(tx, id);
  },
  take_away({ tx }, id) {
    if (data.pages_inside(tx, [id]).length) refuse('Pages stand in this page.');
    take_page_away(tx, id);
  },
};
export function take_page_away(tx: TransactionSql, id: string): void {
  values.drop_values(tx, id);
  data.drop_page(tx, id);
}

export function change_of_page(writing: Writing, id: string, name: string): Property {
  const { tx, change } = writing;
  const page = data.page_with_id(tx, id) ?? gone();
  const has_label = page.label_id !== null && label_with_id(tx, page.label_id) !== null;
  const field_id = id_in(name, 'value');
  if (field_id !== null) {
    const field = field_of_value(tx, field_id);
    if (
      change.way_back?.is === 'restore' &&
      (field.type.is === 'mail' || field.type.is === 'phone')
    )
      refuse('An older version does not bring an address back.');
    return {
      now: values.value_at(tx, id, field_id),
      read: form.value,
      write(wants) {
        const value = ready_value(writing, field, wants as Value | null);
        write_value(writing, id, field, value);
        return { after: value };
      },
    };
  }
  switch (name) {
    case 'name':
      if (change.way_back?.is === 'restore') refuse('An older version does not change the name.');
      return {
        now: page.name,
        read: form.text,
        write(wants) {
          data.save_page(tx, { ...page, name: wants as string });
          return { after: wants };
        },
      };
    case 'label':
      return {
        now: page.label_id,
        // A page with a deleted label shows none, and keeps the id for the undo of that.
        read: (raw) => (raw === null && !has_label ? page.label_id : form.or_null(form.text)(raw)),
        write(wants) {
          if (!change.way_back) require_label(tx, wants as string | null);
          data.save_page(tx, { ...page, label_id: wants as string | null });
          return { after: wants };
        },
      };
    case 'place':
      return {
        now: { order: page.place, parent_id: page.parent_id },
        what: 'moved',
        read: form.place_in_tree,
        write(wants) {
          const place = wants as PlaceInTree;
          require_parent(tx, id, place.parent_id);
          const order = data.order_in_tree(tx, place);
          data.save_page(tx, { ...page, parent_id: place.parent_id, place: order });
          return { after: { order, parent_id: place.parent_id } };
        },
      };
    default:
      return unknown_property(name);
  }
}
