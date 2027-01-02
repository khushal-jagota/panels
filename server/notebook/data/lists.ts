/** Lists and views, the columns of a list or a label, and the pages that stand in a list. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type {
  Column,
  Filter,
  ListSettings,
  Place,
  RowSource,
  Sort,
  View,
  ViewSettings,
} from '../../shared/notebook.ts';
import { order_between } from '../logic/order.ts';

export interface SavedList extends ListSettings {
  readonly id: string;
}
const LIST = 'SELECT list_id AS id,name,new_pages_get FROM notebook_lists WHERE deleted=0';
/** The oldest first. */
export const all_lists = (sql: ReadSql): SavedList[] => sql.all(`${LIST} ORDER BY number`);
export const list_with_id = (sql: ReadSql, id: string): SavedList | null =>
  sql.get<SavedList>(`${LIST} AND list_id=?`, [id]) ?? null;
/** One that was taken away comes back with all that stood in it. False if there was none. */
export function bring_list_back(tx: TransactionSql, id: string): boolean {
  if (!tx.run('UPDATE notebook_lists SET deleted=0 WHERE list_id=?', [id]).changes) return false;
  note_in_lists(tx, 'SELECT page_id FROM notebook_rows WHERE list_id=?', id);
  return true;
}
export function add_list(tx: TransactionSql, { id, name, new_pages_get }: SavedList): void {
  tx.run('INSERT INTO notebook_lists(list_id,name,new_pages_get) VALUES (?,?,?)', [
    id,
    name,
    new_pages_get,
  ]);
}
export function save_list(tx: TransactionSql, { id, name, new_pages_get }: SavedList): void {
  tx.run('UPDATE notebook_lists SET name=?,new_pages_get=? WHERE list_id=?', [
    name,
    new_pages_get,
    id,
  ]);
}
export function take_list_away(tx: TransactionSql, id: string): void {
  tx.run('UPDATE notebook_lists SET deleted=1 WHERE list_id=?', [id]);
  note_in_lists(tx, 'SELECT page_id FROM notebook_rows WHERE list_id=?', id);
}
/** For good. Its pages stay. */
export function drop_list(tx: TransactionSql, id: string): void {
  take_list_away(tx, id);
  tx.run('DELETE FROM notebook_rows WHERE list_id=?', [id]);
  tx.run('DELETE FROM notebook_columns WHERE source_id=?', [id]);
  tx.run('DELETE FROM notebook_views WHERE source_id=?', [id]);
  tx.run('DELETE FROM notebook_lists WHERE list_id=?', [id]);
}

// ---- Things in an order ------------------------------------------------------------------------

/** The order for a place among these. To stand before something that is not there is the end. */
function order_at(
  sql: ReadSql,
  place: Place,
  { table, where, id }: { table: string; where: string; id: string },
  source_id: string,
): string {
  if ('order' in place) return place.order;
  const high =
    place.before === null
      ? null
      : (sql.get<{ place: string }>(`SELECT place FROM ${table} WHERE ${where} AND ${id}=?`, [
          source_id,
          place.before,
        ])?.place ?? null);
  const low = sql.get<{ place: string | null }>(
    `SELECT max(place) AS place FROM ${table} WHERE ${where}${high === null ? '' : ' AND place<?'}`,
    high === null ? [source_id] : [source_id, high],
  )!;
  return order_between(low.place, high);
}

// ---- Pages in a list ---------------------------------------------------------------------------

/** The tree asks it of each page at the top. */
const note_in_lists = (tx: TransactionSql, page_ids: string, parameter: string): void =>
  void tx.run(
    `UPDATE notebook_pages AS p SET in_list=EXISTS (
       SELECT 1 FROM notebook_rows r JOIN notebook_lists l ON l.list_id=r.list_id AND l.deleted=0
       WHERE r.page_id=p.page_id)
     WHERE p.page_id IN (${page_ids})`,
    [parameter],
  );

const ROWS = { table: 'notebook_rows', where: 'list_id=?', id: 'page_id' };
export const row_order = (sql: ReadSql, list_id: string, page_id: string): string | null =>
  sql.get<{ place: string }>('SELECT place FROM notebook_rows WHERE list_id=? AND page_id=?', [
    list_id,
    page_id,
  ])?.place ?? null;
/** By page. One that became one with another gives its place to that one. */
export const row_orders = (
  sql: ReadSql,
  list_id: string,
  page_ids: readonly string[],
  merged: ReadonlyMap<string, string>,
): Map<string, string> => {
  const asked = new Set(page_ids);
  const old = [...merged].filter(([, stays]) => asked.has(stays)).map(([id]) => id);
  const rows = sql.all<{ page_id: string; place: string }>(
    `SELECT page_id,place FROM notebook_rows
     WHERE list_id=? AND page_id IN (SELECT value FROM json_each(?))`,
    [list_id, JSON.stringify([...asked, ...old])],
  );
  // The own place of a page comes last, so it is the one that counts.
  const own_last = [...rows].sort(
    (a, b) => Number(asked.has(a.page_id)) - Number(asked.has(b.page_id)),
  );
  return new Map(own_last.map(({ page_id, place }) => [merged.get(page_id) ?? page_id, place]));
};
/** Gives the order that it then has. */
export function put_in_list(
  tx: TransactionSql,
  list_id: string,
  page_id: string,
  place: Place,
): string {
  const order = order_at(tx, place, ROWS, list_id);
  tx.run(
    `INSERT INTO notebook_rows(list_id,page_id,place) VALUES (?,?,?)
     ON CONFLICT(list_id,page_id) DO UPDATE SET place=excluded.place`,
    [list_id, page_id, order],
  );
  note_in_lists(tx, '?', page_id);
  return order;
}
/** Its values for this list stay. */
export function take_out_of_list(tx: TransactionSql, list_id: string, page_id: string): void {
  tx.run('DELETE FROM notebook_rows WHERE list_id=? AND page_id=?', [list_id, page_id]);
  note_in_lists(tx, '?', page_id);
}
export const take_out_of_all_lists = (tx: TransactionSql, page_id: string): void =>
  void tx.run('DELETE FROM notebook_rows WHERE page_id=?', [page_id]);
/** In the order of the list. Null as the kind: all pages, the oldest first. */
export function pages_of(sql: ReadSql, of: RowSource | null): string[] {
  const ids =
    of === null
      ? sql.all<{ page_id: string }>('SELECT page_id FROM notebook_pages ORDER BY made_at,page_id')
      : of.kind === 'list'
        ? sql.all<{ page_id: string }>(
            'SELECT page_id FROM notebook_rows WHERE list_id=? ORDER BY place,page_id',
            [of.id],
          )
        : sql.all<{ page_id: string }>(
            'SELECT page_id FROM notebook_pages WHERE label_id=? ORDER BY made_at,page_id',
            [of.id],
          );
  return ids.map(({ page_id }) => page_id);
}
/** The copy of a list holds the same pages in the same order. */
export function copy_rows(tx: TransactionSql, from: string, to: string): void {
  tx.run(
    `INSERT INTO notebook_rows(list_id,page_id,place)
     SELECT ?,page_id,place FROM notebook_rows WHERE list_id=?`,
    [to, from],
  );
  note_in_lists(tx, 'SELECT page_id FROM notebook_rows WHERE list_id=?', to);
}
export const list_has_pages = (sql: ReadSql, list_id: string): boolean =>
  sql.get('SELECT 1 FROM notebook_rows WHERE list_id=? LIMIT 1', [list_id]) !== undefined;
export const lists_of_pages = (
  sql: ReadSql,
  page_ids: readonly string[],
): { page_id: string; list_id: string; order: string }[] =>
  sql.all(
    `SELECT r.page_id,r.list_id,r.place AS "order" FROM notebook_rows r
     JOIN notebook_lists l ON l.list_id=r.list_id AND l.deleted=0
     WHERE r.page_id IN (SELECT value FROM json_each(?)) ORDER BY l.number`,
    [JSON.stringify(page_ids)],
  );

// ---- Columns -----------------------------------------------------------------------------------

const COLUMNS = { table: 'notebook_columns', where: 'source_id=?', id: 'field_id' };
/** By the id of the list or the label. A field that is deleted now can stand there too. */
export const columns_of = (sql: ReadSql, source_ids: readonly string[]): Map<string, Column[]> =>
  Map.groupBy(
    sql.all<Column & { source_id: string }>(
      `SELECT source_id,field_id,place AS "order" FROM notebook_columns
       WHERE source_id IN (SELECT value FROM json_each(?)) ORDER BY place,field_id`,
      [JSON.stringify(source_ids)],
    ),
    ({ source_id }) => source_id,
  );
export const column_order = (sql: ReadSql, source_id: string, field_id: string): string | null =>
  sql.get<{ place: string }>(
    'SELECT place FROM notebook_columns WHERE source_id=? AND field_id=?',
    [source_id, field_id],
  )?.place ?? null;
export function put_column(
  tx: TransactionSql,
  source_id: string,
  field_id: string,
  place: Place,
): string {
  const order = order_at(tx, place, COLUMNS, source_id);
  tx.run(
    `INSERT INTO notebook_columns(source_id,field_id,place) VALUES (?,?,?)
     ON CONFLICT(source_id,field_id) DO UPDATE SET place=excluded.place`,
    [source_id, field_id, order],
  );
  return order;
}
export const hide_column = (tx: TransactionSql, source_id: string, field_id: string): void =>
  void tx.run('DELETE FROM notebook_columns WHERE source_id=? AND field_id=?', [
    source_id,
    field_id,
  ]);

/** Before a field goes for good. */
export const drop_columns_of_field = (tx: TransactionSql, field_id: string): void =>
  void tx.run('DELETE FROM notebook_columns WHERE field_id=?', [field_id]);

// ---- Views -------------------------------------------------------------------------------------

interface ViewRow {
  view_id: string;
  source_kind: RowSource['kind'];
  source_id: string;
  name: string;
  shows: View['shows'];
  by_field: string | null;
  sort: string | null;
  filters: string;
  widths: string;
  place: string;
}
const VIEW = `SELECT view_id,source_kind,source_id,name,shows,by_field,sort,filters,widths,place
  FROM notebook_views WHERE deleted=0`;
const view_from = (row: ViewRow): View => ({
  id: row.view_id,
  of: { kind: row.source_kind, id: row.source_id },
  name: row.name,
  shows: row.shows,
  by: row.by_field,
  sort: row.sort === null ? null : (JSON.parse(row.sort) as Sort),
  filters: JSON.parse(row.filters) as Filter[],
  widths: JSON.parse(row.widths) as Record<string, number>,
  order: row.place,
});
export const views_of = (sql: ReadSql, source_id: string): View[] =>
  sql.all<ViewRow>(`${VIEW} AND source_id=? ORDER BY place,view_id`, [source_id]).map(view_from);
export function view_with_id(sql: ReadSql, id: string): View | null {
  const row = sql.get<ViewRow>(`${VIEW} AND view_id=?`, [id]);
  return row ? view_from(row) : null;
}
export const order_of_view = (sql: ReadSql, source_id: string, place: Place): string =>
  order_at(
    sql,
    place,
    { table: 'notebook_views', where: 'deleted=0 AND source_id=?', id: 'view_id' },
    source_id,
  );
/** Also brings back one that was deleted. */
export function save_view(tx: TransactionSql, view: View): void {
  tx.run(
    `INSERT INTO notebook_views
       (view_id,source_kind,source_id,name,shows,by_field,sort,filters,widths,place)
     VALUES (?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(view_id) DO UPDATE SET name=excluded.name,shows=excluded.shows,
       by_field=excluded.by_field,sort=excluded.sort,filters=excluded.filters,
       widths=excluded.widths,place=excluded.place,deleted=0`,
    [
      view.id,
      view.of.kind,
      view.of.id,
      view.name,
      view.shows,
      view.by,
      view.sort === null ? null : JSON.stringify(view.sort),
      JSON.stringify(view.filters),
      JSON.stringify(view.widths),
      view.order,
    ],
  );
}
export const delete_view = (tx: TransactionSql, id: string): void =>
  void tx.run('UPDATE notebook_views SET deleted=1 WHERE view_id=?', [id]);
export const view_settings = ({ name, shows, by, sort, filters, widths }: View): ViewSettings => ({
  name,
  shows,
  by,
  sort,
  filters,
  widths,
});
export const FIRST_VIEW: ViewSettings = {
  name: 'Table',
  shows: 'table',
  by: null,
  sort: null,
  filters: [],
  widths: {},
};

// ---- When to read again ------------------------------------------------------------------------

export const note_change = (tx: TransactionSql): void =>
  void tx.run('UPDATE notebook_changes_made SET number=number+1');
/** Moves with each change of the notebook, and when two pages become one. */
export const changes_made = (sql: ReadSql): string =>
  sql.get<{ state: string }>(
    `SELECT (SELECT number FROM notebook_changes_made) || ' ' ||
       (SELECT coalesce(group_concat(thing_id || leads_to),'') FROM thing_state WHERE kind='page')
       AS state`,
  )!.state;
