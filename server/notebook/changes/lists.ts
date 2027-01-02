import { randomUUID } from 'node:crypto';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { FieldType, Filter, NewList, ViewSettings } from '../../shared/notebook.ts';
import { fields_of_lists } from '../data/fields.ts';
import { label_with_id } from '../data/labels.ts';
import { add_link, links_of_field } from '../data/links.ts';
import * as data from '../data/lists.ts';
import { copy_values } from '../data/values.ts';
import * as form from '../logic/forms.ts';
import { column_property } from './columns.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';
import { note_rows } from './days.ts';
import { make_field } from './fields.ts';
import { add_first_view, add_view, views_to_copy } from './views.ts';

function require_label(sql: ReadSql, id: string | null): void {
  if (id !== null && !label_with_id(sql, id)) refuse('This label is gone.');
}
/** Without the pages and without the other sides of links, which come and go with other lists. */
function whole(sql: ReadSql, id: string): NewList | null {
  const list = data.list_with_id(sql, id);
  return (
    list && {
      name: list.name,
      new_pages_get: list.new_pages_get,
      fields: fields_of_lists(sql, [id])
        .filter(({ type }) => type.is !== 'link_back')
        .map(({ id: field_id, name, type, choices }) => ({
          id: field_id,
          name,
          type,
          choices: choices.map(({ id: choice_id, name: words, colour, ends_here }) => ({
            id: choice_id,
            name: words,
            colour,
            ends_here,
          })),
        })),
      views: data.views_of(sql, id).map(({ id: view_id, of: _of, order: _order, ...view }) => ({
        id: view_id,
        ...view,
      })),
    }
  );
}
export const list_thing: Made = {
  read(raw) {
    const { copy_of: _copied, ...list } = form.new_list(raw);
    return list;
  },
  now: whole,
  make(writing, id, raw) {
    const { tx, change } = writing;
    const { copy_of, ...wants } = form.new_list(raw);
    if (change.way_back && data.bring_list_back(tx, id)) {
      note_rows(writing, id);
      return { after: { ...whole(tx, id), ...(copy_of === undefined ? {} : { copy_of }) } };
    }
    const of = { kind: 'list', id } as const;
    if (copy_of !== undefined) {
      const from = data.list_with_id(tx, copy_of) ?? refuse('The list to copy is gone.');
      data.add_list(tx, { id, name: wants.name, new_pages_get: from.new_pages_get });
      copy_into(writing, from.id, id);
      return { after: { ...whole(tx, id), copy_of }, also: [{ kind: 'list', id: from.id }] };
    }
    require_label(tx, wants.new_pages_get);
    data.add_list(tx, { id, ...wants });
    for (const { id: field_id, ...field } of wants.fields)
      make_field(writing, field_id ?? randomUUID(), { ...field, list_id: id });
    for (const { id: view_id, ...view } of wants.views)
      add_view(tx, of, view_id ?? randomUUID(), view);
    if (!wants.views.length) add_first_view(tx, of);
    return { after: whole(tx, id) };
  },
  take_away(writing, id) {
    const { tx, change } = writing;
    const { copy_of } = form.new_list(change.saw);
    if (copy_of === undefined && data.list_has_pages(tx, id)) refuse('Pages stand in this list.');
    note_rows(writing, id);
    data.take_list_away(tx, id);
  },
};

/** A copy links to anything, because two fields cannot be the other side of the same one. */
function copy_into(writing: Writing, from: string, to: string): void {
  const { tx } = writing;
  const new_ids = new Map<string, string>();
  const columns = data.columns_of(tx, [from]).get(from) ?? [];
  const own = fields_of_lists(tx, [from]);
  const fields = own.filter(({ deleted, type }) => !deleted && type.is !== 'link_back');
  for (const { id } of fields) new_ids.set(id, randomUUID());
  // A date that follows a link comes after that one.
  const follows = ({ type }: (typeof fields)[number]) => Number(type.is === 'linked_date');
  for (const { id, name, type, choices } of fields.toSorted((a, b) => follows(a) - follows(b))) {
    const field_id = new_ids.get(id)!;
    const chosen = choices.map((choice) => ({ ...choice, old: choice.id, id: randomUUID() }));
    for (const { id: choice_id, old } of chosen) new_ids.set(old, choice_id);
    make_field(writing, field_id, {
      name,
      type: type_in_copy(type, new_ids),
      list_id: to,
      choices: chosen,
    });
    copy_values(
      tx,
      id,
      field_id,
      Object.fromEntries(chosen.map(({ id: choice_id, old }) => [old, choice_id])),
    );
    for (const { page_id, to: thing, since } of links_of_field(tx, id, null))
      add_link(tx, field_id, page_id, thing, since);
    data.hide_column(tx, to, field_id);
  }
  const gone_now = new Set(own.map(({ id }) => id).filter((id) => !new_ids.has(id)));
  const now = (id: string): string => new_ids.get(id) ?? id;
  for (const { field_id, order } of columns)
    if (!gone_now.has(field_id)) data.put_column(tx, to, now(field_id), { order });
  data.copy_rows(tx, from, to);
  note_rows(writing, to);
  for (const view of views_to_copy(tx, from))
    add_view(tx, { kind: 'list', id: to }, randomUUID(), renamed(view, now, gone_now));
}
function type_in_copy(type: FieldType, new_ids: ReadonlyMap<string, string>): FieldType {
  if (type.is === 'link') return { ...type, only: null };
  if (type.is !== 'linked_date') return type;
  return { ...type, field_id: new_ids.get(type.field_id) ?? type.field_id };
}
function renamed(
  view: ViewSettings,
  now: (id: string) => string,
  gone_now: ReadonlySet<string>,
): ViewSettings {
  const filters = view.filters
    .filter(({ field_id }) => !gone_now.has(field_id))
    .map(({ field_id, test, or_empty }): Filter => ({
      field_id: now(field_id),
      test: test?.is === 'one_of' ? { ...test, choice_ids: test.choice_ids.map(now) } : test,
      or_empty,
    }));
  const { by, sort } = view;
  return {
    ...view,
    by: by === null || gone_now.has(by) ? null : now(by),
    sort:
      sort === null || gone_now.has(sort.field_id)
        ? null
        : { ...sort, field_id: now(sort.field_id) },
    filters,
    widths: Object.fromEntries(
      Object.entries(view.widths).map(([field_id, width]) => [now(field_id), width]),
    ),
  };
}

export function change_of_list(writing: Writing, id: string, name: string): Property {
  const { tx, change } = writing;
  const list = data.list_with_id(tx, id) ?? gone();
  const column = id_in(name, 'column');
  if (column !== null) return column_property(writing, { kind: 'list', id }, column) as Property;
  switch (name) {
    case 'name':
      return {
        now: list.name,
        read: form.text,
        write(wants) {
          data.save_list(tx, { ...list, name: wants as string });
          return { after: wants };
        },
      };
    case 'new_pages_get':
      return {
        now: list.new_pages_get,
        // It shows none while the label is deleted, and keeps the id for the undo of that.
        read: (raw) => {
          const has_label = list.new_pages_get && label_with_id(tx, list.new_pages_get);
          return raw === null && !has_label ? list.new_pages_get : form.or_null(form.text)(raw);
        },
        write(wants) {
          if (!change.way_back) require_label(tx, wants as string | null);
          data.save_list(tx, { ...list, new_pages_get: wants as string | null });
          return { after: wants };
        },
      };
    default:
      return unknown_property(name);
  }
}
