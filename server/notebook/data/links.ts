/** The links that stand in fields. Each one is stored once, also if it shows on both sides. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { ThingAddress } from '../../shared/thing_address.ts';

export interface SavedLink {
  readonly field_id: string;
  /** The page of the field that links, and what stands in it. */
  readonly page_id: string;
  readonly to: ThingAddress;
  /** In seconds. */
  readonly since: number;
}
interface LinkRow {
  field_id: string;
  page_id: string;
  to_kind: string;
  to_id: string;
  to_part: string;
  since: number;
}
const LINK =
  'SELECT l.field_id,l.page_id,l.to_kind,l.to_id,l.to_part,l.since FROM notebook_links l';
/** In the order in which somebody made them. */
const links = (sql: ReadSql, where: string, parameters: readonly string[]): SavedLink[] =>
  sql
    .all<LinkRow>(`${LINK} WHERE ${where} ORDER BY l.number`, parameters)
    .map(({ field_id, page_id, to_kind, to_id, to_part, since }) => ({
      field_id,
      page_id,
      to: { kind: to_kind, id: to_id, part: to_part || null },
      since,
    }));
const AMONG = 'IN (SELECT value FROM json_each(?))';

/** Null asks for all pages. */
export const links_of_field = (
  sql: ReadSql,
  field_id: string,
  page_ids: readonly string[] | null,
): SavedLink[] =>
  page_ids
    ? links(sql, `l.field_id=? AND l.page_id ${AMONG}`, [field_id, JSON.stringify(page_ids)])
    : links(sql, 'l.field_id=?', [field_id]);
/** For a long list: each link with the place of its page in this JSON list of ids. */
export const links_at = (
  sql: ReadSql,
  field_id: string,
  page_ids: string,
): { at: number; to: ThingAddress }[] =>
  sql
    .all<Pick<LinkRow, 'to_kind' | 'to_id' | 'to_part'> & { at: number; number: number }>(
      `SELECT i.key AS at,l.number,l.to_kind,l.to_id,l.to_part
       FROM json_each(?) i CROSS JOIN notebook_links l ON l.field_id=? AND l.page_id=i.value`,
      [page_ids, field_id],
    )
    .sort((one, other) => one.number - other.number)
    .map(({ at, to_kind, to_id, to_part }) => ({
      at,
      to: { kind: to_kind, id: to_id, part: to_part || null },
    }));
/** With a list: only from pages that stand in it. */
export function links_to_pages(
  sql: ReadSql,
  field_id: string,
  page_ids: readonly string[] | null,
  list_id: string | null,
): SavedLink[] {
  const parameters = [field_id];
  let where = `l.field_id=? AND l.to_kind='page'`;
  if (page_ids) {
    where += ` AND l.to_id ${AMONG}`;
    parameters.push(JSON.stringify(page_ids));
  }
  if (list_id !== null) {
    where += ` AND EXISTS (SELECT 1 FROM notebook_rows r WHERE r.list_id=? AND r.page_id=l.page_id)`;
    parameters.push(list_id);
  }
  return links(sql, where, parameters);
}
export const links_from_page = (sql: ReadSql, page_id: string): SavedLink[] =>
  links(sql, 'l.page_id=?', [page_id]);
export const links_to_page = (sql: ReadSql, page_id: string): SavedLink[] =>
  links(sql, `l.to_kind='page' AND l.to_id=?`, [page_id]);
export const field_has_links = (sql: ReadSql, field_id: string): boolean =>
  sql.get('SELECT 1 FROM notebook_links WHERE field_id=? LIMIT 1', [field_id]) !== undefined;

const key = (field_id: string, page_id: string, { kind, id, part }: ThingAddress): string[] => [
  field_id,
  page_id,
  kind,
  id,
  part ?? '',
];
/** False if it stood there already. */
export const add_link = (
  tx: TransactionSql,
  field_id: string,
  page_id: string,
  to: ThingAddress,
  since: number,
): boolean =>
  tx.run(
    `INSERT OR IGNORE INTO notebook_links(field_id,page_id,to_kind,to_id,to_part,since)
     VALUES (?,?,?,?,?,?)`,
    [...key(field_id, page_id, to), since],
  ).changes > 0;
/** False if it did not stand there. */
export const take_link_out = (
  tx: TransactionSql,
  field_id: string,
  page_id: string,
  to: ThingAddress,
): boolean =>
  tx.run(
    `DELETE FROM notebook_links
     WHERE field_id=? AND page_id=? AND to_kind=? AND to_id=? AND to_part=?`,
    key(field_id, page_id, to),
  ).changes > 0;
/** Before a field goes for good. */
export const drop_links_of_field = (tx: TransactionSql, field_id: string): void =>
  void tx.run('DELETE FROM notebook_links WHERE field_id=?', [field_id]);
/** Before a page goes for good. */
export function drop_links_of_page(tx: TransactionSql, page_id: string): void {
  tx.run('DELETE FROM notebook_links WHERE page_id=?', [page_id]);
  tx.run(`DELETE FROM notebook_links WHERE to_kind='page' AND to_id=?`, [page_id]);
}
