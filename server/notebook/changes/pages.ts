import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Place, PlaceInTree } from '../../shared/notebook.ts';
import { label_with_id } from '../data/labels.ts';
import { drop_links_of_page } from '../data/links.ts';
import * as lists from '../data/lists.ts';
import * as data from '../data/pages.ts';
import { drop_values } from '../data/values.ts';
import * as form from '../logic/forms.ts';
import { note_page, note_rows } from './days.ts';
import { put_value, values_of_page } from './values.ts';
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
const require_list = (sql: ReadSql, id: string): lists.SavedList =>
  lists.list_with_id(sql, id) ?? refuse('This list is gone.');
/** Null if somebody deleted that label. */
export const label_for_new_pages = (
  sql: ReadSql,
  { new_pages_get }: Pick<lists.SavedList, 'new_pages_get'>,
): string | null =>
  new_pages_get !== null && label_with_id(sql, new_pages_get) ? new_pages_get : null;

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
      in_lists: lists
        .lists_of_pages(sql, [id])
        .map(({ list_id, order }) => ({ list_id, place: { order } })),
      values: values_of_page(sql, id),
    };
  },
  make(writing, id, raw) {
    const { tx, now } = writing;
    const wants = form.new_page(raw);
    const [first] = wants.in_lists.map(({ list_id }) => require_list(tx, list_id));
    const { parent_id } = wants.place;
    const label_id =
      wants.label_id !== undefined ? wants.label_id : first ? label_for_new_pages(tx, first) : null;
    if (!writing.change.way_back) require_label(tx, label_id);
    require_parent(tx, id, parent_id);
    const order = data.order_in_tree(tx, wants.place);
    data.add_page(tx, {
      page_id: id,
      name: wants.name,
      label_id,
      parent_id,
      place: order,
      made_at: now,
    });
    for (const { list_id, place } of wants.in_lists) lists.put_in_list(tx, list_id, id, place);
    const also = wants.in_lists.map(({ list_id }) => ({ kind: 'list', id: list_id }));
    for (const [field_id, value] of Object.entries(wants.values))
      for (const line of put_value(writing, id, field_id, null, value)) also.push(...line.about);
    return { after: page_thing.now(tx, id), also };
  },
  take_away(writing, id) {
    const { tx } = writing;
    if (data.pages_inside(tx, [id]).length) refuse('Pages stand in this page.');
    note_page(writing, id);
    take_page_away(tx, id);
  },
};
export function take_page_away(tx: TransactionSql, id: string): void {
  drop_values(tx, id);
  drop_links_of_page(tx, id);
  lists.take_out_of_all_lists(tx, id);
  data.drop_page(tx, id);
}

export function change_of_page(writing: Writing, id: string, name: string): Property {
  const { tx, change } = writing;
  const page = data.page_with_id(tx, id) ?? gone();
  const has_label = page.label_id !== null && label_with_id(tx, page.label_id) !== null;
  const list_id = id_in(name, 'list');
  if (list_id !== null) return row_property(writing, id, list_id) as Property;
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
/** If a page stands in a list, and where. Its values for the list stay when it goes out. */
function row_property(writing: Writing, page_id: string, list_id: string): Property<Place | null> {
  const { tx } = writing;
  require_list(tx, list_id);
  const ids = data.with_old_ids(tx, [page_id]);
  const order = ids.map((id) => lists.row_order(tx, list_id, id)).find((one) => one !== null);
  return {
    now: order === undefined ? null : { order },
    what: order === undefined ? 'made' : 'moved',
    read: form.or_null(form.place),
    write(wants) {
      const also = [{ kind: 'list', id: list_id }];
      if (wants === null || order === undefined) note_rows(writing, list_id, [page_id]);
      // A page that became one with this one can still hold the place.
      for (const id of ids)
        if (wants === null || id !== page_id) lists.take_out_of_list(tx, list_id, id);
      if (wants === null) return { after: null, also };
      return { after: { order: lists.put_in_list(tx, list_id, page_id, wants) }, also };
    },
  };
}
