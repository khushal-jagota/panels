import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { NewView, Place, RowSource, View, ViewSettings } from '../../shared/notebook.ts';
import { label_with_id } from '../data/labels.ts';
import * as data from '../data/lists.ts';
import * as form from '../logic/forms.ts';
import { id_from } from '../logic/ids.ts';
import {
  gone,
  id_in,
  refuse,
  unknown_property,
  type Made,
  type Property,
  type Writing,
} from './contracts.ts';

const settings = ({ name, shows, by, sort, filters, widths }: View): ViewSettings => ({
  name,
  shows,
  by,
  sort,
  filters,
  widths,
});
const whole = (view: View): NewView => ({
  ...settings(view),
  of: view.of,
  place: { order: view.order },
});
/** As the last one. */
export function add_view(
  tx: TransactionSql,
  of: RowSource,
  id: string,
  view: ViewSettings,
  place: Place = { before: null },
): void {
  data.save_view(tx, { ...view, id, of, order: data.order_of_view(tx, of.id, place) });
}
/** What a new list or label shows before somebody makes another view. */
export const add_first_view = (tx: TransactionSql, of: RowSource): void =>
  add_view(tx, of, id_from('first view', of.id), {
    name: 'Table',
    shows: 'table',
    by: null,
    sort: null,
    filters: [],
    widths: {},
  });
export const views_to_copy = (sql: ReadSql, source_id: string): ViewSettings[] =>
  data.views_of(sql, source_id).map(settings);

export const view_thing: Made = {
  read: form.new_view,
  now(sql, id) {
    const view = data.view_with_id(sql, id);
    return view && whole(view);
  },
  make({ tx }, id, raw) {
    const { of, place, ...view } = form.new_view(raw);
    const source = of.kind === 'list' ? data.list_with_id(tx, of.id) : label_with_id(tx, of.id);
    if (!source) refuse('The list of this view is gone.');
    add_view(tx, of, id, view, place);
    return { after: view_thing.now(tx, id), also: [of] };
  },
  take_away: ({ tx }, id) => data.delete_view(tx, id),
};

export function change_of_view({ tx }: Writing, id: string, name: string): Property {
  const view = data.view_with_id(tx, id) ?? gone();
  const also = [view.of];
  const field_id = id_in(name, 'width');
  if (field_id !== null)
    return {
      now: view.widths[field_id] ?? null,
      read: form.or_null(form.width),
      write(wants) {
        const { [field_id]: _old, ...others } = view.widths;
        const widths = wants === null ? others : { ...others, [field_id]: wants as number };
        data.save_view(tx, { ...view, widths });
        return { after: wants, also };
      },
    };
  const property = <Name extends 'name' | 'shows' | 'by' | 'sort' | 'filters'>(
    which: Name,
    read: form.Form<View[Name]>,
  ): Property =>
    ({
      now: view[which],
      read,
      write(wants: View[Name]) {
        data.save_view(tx, { ...view, [which]: wants });
        return { after: wants, also };
      },
    }) as Property;
  switch (name) {
    case 'name':
      return property(name, form.text);
    case 'shows':
      return property(name, form.shows);
    case 'by':
      return property(name, form.or_null(form.text));
    case 'sort':
      return property(name, form.or_null(form.sort));
    case 'filters':
      return property(name, form.filters);
    case 'place':
      return {
        now: { order: view.order },
        what: 'moved',
        read: form.place,
        write(wants) {
          const order = data.order_of_view(tx, view.of.id, wants as Place);
          data.save_view(tx, { ...view, order });
          return { after: { order }, also };
        },
      };
    default:
      return unknown_property(name);
  }
}
