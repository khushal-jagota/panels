import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WrappedPage } from './contracts.ts';

export function read_page(sql: ReadSql, month: string): WrappedPage | null {
  const row = sql.get<{ page: string | null }>('SELECT page FROM wrapped_months WHERE month=?', [
    month,
  ]);
  return row?.page ? (JSON.parse(row.page) as WrappedPage) : null;
}
export const read_types = (sql: ReadSql): Map<string, string> =>
  new Map(
    sql
      .all<{ month: string; type: string }>(
        `SELECT month,json_extract(page,'$.type.name') AS type FROM wrapped_months
         WHERE page IS NOT NULL`,
      )
      .map(({ month, type }) => [month, type]),
  );
/** A month without its page: an agent writes it, or a restart stopped the agent. */
export const read_unfinished = (sql: ReadSql): string | null =>
  sql.get<{ month: string }>(
    'SELECT month FROM wrapped_months WHERE page IS NULL ORDER BY started_at DESC LIMIT 1',
  )?.month ?? null;
export function save_start(tx: TransactionSql, month: string, started_at: number): void {
  drop_unfinished(tx);
  tx.run('INSERT INTO wrapped_months(month,started_at) VALUES(?,?)', [month, started_at]);
}
export function save_page(
  tx: TransactionSql,
  page: WrappedPage,
  { tokens, model }: { tokens: number; model: string },
): void {
  tx.run('UPDATE wrapped_months SET page=?,tokens=?,model=? WHERE month=?', [
    JSON.stringify(page),
    tokens,
    model,
    page.month,
  ]);
}
export const drop_unfinished = (tx: TransactionSql): void => {
  tx.run('DELETE FROM wrapped_months WHERE page IS NULL');
};
/** The moment of the first message from the person. */
export const first_message_at = (sql: ReadSql): number | null =>
  sql.get<{ at: number | null }>(
    "SELECT min(created_at) AS at FROM conversation_search_documents WHERE kind='prompt' AND sender_kind='owner'",
  )!.at;
