import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { PlaceInTree } from '../../shared/notebook.ts';
import { order_between } from '../logic/order.ts';

export interface SavedPage {
  readonly page_id: string;
  readonly name: string;
  readonly label_id: string | null;
  readonly parent_id: string | null;
  /** Its order beside the other pages with this parent. */
  readonly place: string;
  /** In seconds. */
  readonly made_at: number;
}
const COLUMNS = 'p.page_id,p.name,p.label_id,p.parent_id,p.place,p.made_at';
/** Two pages became one. `old` has no place any more, and its inner pages stand in the other one. */
const MERGED = `merged(old,stays) AS MATERIALIZED (
  SELECT thing_id,leads_to FROM thing_state WHERE kind='page')`;

/** A deleted label. Its pages keep the id and show none. */
const NO_LABEL = `no_label(id) AS (SELECT label_id FROM notebook_labels WHERE deleted=1)`;

/** For each id the one that stays after all merges. */
export function pages_that_stay(sql: ReadSql, ids: readonly string[]): (id: string) => string {
  const merged = new Map(
    sql
      .all<{ old: string; stays: string }>(
        `WITH ${MERGED} SELECT old,stays FROM merged WHERE old IN (SELECT value FROM json_each(?))`,
        [JSON.stringify(ids)],
      )
      .map(({ old, stays }) => [old, stays]),
  );
  return (id) => merged.get(id) ?? id;
}
/** Each page that became one with another, and the one that stays. */
export const merged_pages = (sql: ReadSql): Map<string, string> =>
  new Map(
    sql
      .all<{ old: string; stays: string }>(`WITH ${MERGED} SELECT old,stays FROM merged`)
      .map(({ old, stays }) => [old, stays]),
  );
/** These pages, and those that became one with them. */
export const with_old_ids = (sql: ReadSql, ids: readonly string[]): string[] => {
  const asked = new Set(ids);
  const old = [...merged_pages(sql)].filter(([, stays]) => asked.has(stays)).map(([id]) => id);
  return [...new Set([...ids, ...old])];
};
/** By name without capital letters, the oldest first. */
export const names_of_pages = (sql: ReadSql): { page_id: string; name: string }[] =>
  sql.all(
    `WITH ${MERGED} SELECT page_id,name FROM notebook_pages
     WHERE page_id NOT IN (SELECT old FROM merged) ORDER BY made_at,page_id`,
  );
export const pages_with_ids = (sql: ReadSql, ids: readonly string[]): SavedPage[] =>
  sql.all(
    `SELECT ${COLUMNS} FROM notebook_pages p
     WHERE p.page_id IN (SELECT value FROM json_each(?))`,
    [JSON.stringify(ids)],
  );
/** The name at each place of a JSON list of ids. */
export function names_at(sql: ReadSql, page_ids: string): string[] {
  const names: string[] = [];
  const rows = sql.all<{ at: number; name: string }>(
    `SELECT i.key AS at,p.name FROM json_each(?) i
     CROSS JOIN notebook_pages p ON p.page_id=i.value`,
    [page_ids],
  );
  for (const { at, name } of rows) names[at] = name;
  return names;
}
export const page_with_id = (sql: ReadSql, id: string): SavedPage | null =>
  pages_with_ids(sql, [id])[0] ?? null;

/** The pages that hold this one, from the top down. */
export function pages_above(sql: ReadSql, page: SavedPage): SavedPage[] {
  const above: SavedPage[] = [];
  const seen = new Set([page.page_id]);
  for (let { parent_id } = page; parent_id !== null; parent_id = above[0]!.parent_id) {
    const id = pages_that_stay(sql, [parent_id])(parent_id);
    const parent = seen.has(id) ? null : page_with_id(sql, id);
    // Two pages that became one can hold each other.
    if (!parent) break;
    seen.add(id);
    above.unshift(parent);
  }
  return above;
}
/**
 * In the order of the tree: the top, and what stands in each of these pages. A page at the top with
 * no pages inside stands only in its lists, or in the one of its label. There can be very many of
 * them, so the question does not visit them.
 */
export function pages_in_tree(
  sql: ReadSql,
  open: readonly string[],
): (SavedPage & { has_pages_inside: boolean })[] {
  return sql
    .all<SavedPage & { stays: string | null; has_pages_inside: 0 | 1 }>(
      `WITH ${MERGED}, open(id) AS MATERIALIZED (
         SELECT value FROM json_each(?)
         UNION SELECT old FROM merged WHERE stays IN (SELECT value FROM json_each(?))
       ), ${NO_LABEL}, shown(id) AS MATERIALIZED (
         SELECT page_id FROM notebook_pages
           WHERE parent_id IS NULL AND label_id IS NULL AND in_list=0
         UNION SELECT page_id FROM notebook_pages
           WHERE parent_id IS NULL AND in_list=0 AND label_id IN (SELECT id FROM no_label)
         UNION SELECT parent_id FROM notebook_pages WHERE parent_id IS NOT NULL
         UNION SELECT stays FROM merged
         UNION SELECT page_id FROM notebook_pages WHERE parent_id IN (SELECT id FROM open)
       )
       SELECT ${COLUMNS},m.stays,EXISTS (
         SELECT 1 FROM notebook_pages c WHERE c.page_id NOT IN (SELECT old FROM merged)
           AND c.page_id<>p.page_id AND (c.parent_id=p.page_id
             OR c.parent_id IN (SELECT old FROM merged WHERE stays=p.page_id))
       ) AS has_pages_inside
       FROM shown JOIN notebook_pages p ON p.page_id=shown.id
       LEFT JOIN merged m ON m.old=p.parent_id
       WHERE p.page_id NOT IN (SELECT old FROM merged)
         AND (has_pages_inside OR p.parent_id IS NOT NULL OR (p.in_list=0 AND
           (p.label_id IS NULL OR p.label_id IN (SELECT id FROM no_label))))
       ORDER BY p.place,p.page_id`,
      [JSON.stringify(open), JSON.stringify(open)],
    )
    .map(({ stays, has_pages_inside, ...page }) => {
      const parent_id = stays ?? page.parent_id;
      return {
        ...page,
        // A page that became one with the page that held it stands at the top.
        parent_id: parent_id === page.page_id ? null : parent_id,
        has_pages_inside: has_pages_inside === 1,
      };
    })
    .filter(({ parent_id }) => parent_id === null || open.includes(parent_id));
}
/** All pages inside these, at each depth, and not these themselves. */
export const pages_inside = (sql: ReadSql, ids: readonly string[]): string[] =>
  sql
    .all<{ id: string }>(
      `WITH RECURSIVE ${MERGED}, inside(id) AS (
         SELECT value FROM json_each(?)
         UNION SELECT old FROM inside JOIN merged ON stays=inside.id
         UNION SELECT p.page_id FROM inside JOIN notebook_pages p ON p.parent_id=inside.id
       ) SELECT id FROM inside WHERE id NOT IN (SELECT value FROM json_each(?))`,
      [JSON.stringify(ids), JSON.stringify(ids)],
    )
    .map(({ id }) => id);

/** The order for this place. To stand before a page that is not there is to stand at the end. */
export function order_in_tree(sql: ReadSql, place: PlaceInTree): string {
  if ('order' in place) return place.order;
  const { parent_id, before } = place;
  const next = before === null ? null : page_with_id(sql, before);
  const high = next !== null && next.parent_id === parent_id ? next.place : null;
  const low = sql.get<{ place: string | null }>(
    `SELECT max(place) AS place FROM notebook_pages
     WHERE parent_id IS ? AND (? IS NULL OR place<?)`,
    [parent_id, high, high],
  )!;
  return order_between(low.place, high);
}
export function add_page(tx: TransactionSql, page: SavedPage): void {
  tx.run(
    `INSERT INTO notebook_pages(page_id,name,label_id,parent_id,place,made_at)
     VALUES (?,?,?,?,?,?)`,
    [page.page_id, page.name, page.label_id, page.parent_id, page.place, page.made_at],
  );
}
export function save_page(tx: TransactionSql, page: SavedPage): void {
  tx.run('UPDATE notebook_pages SET name=?,label_id=?,parent_id=?,place=? WHERE page_id=?', [
    page.name,
    page.label_id,
    page.parent_id,
    page.place,
    page.page_id,
  ]);
}
export const drop_page = (tx: TransactionSql, id: string): void =>
  void tx.run('DELETE FROM notebook_pages WHERE page_id=?', [id]);
