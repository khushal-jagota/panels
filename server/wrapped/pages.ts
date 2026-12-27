import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WrappedPage } from './contracts.ts';

export function read_page(sql: ReadSql, month: string): WrappedPage | null {
  const row = sql.get<{ page: string }>('SELECT page FROM wrapped_months WHERE month=?', [month]);
  return row ? (JSON.parse(row.page) as WrappedPage) : null;
}
export const read_types = (sql: ReadSql): Map<string, string> =>
  new Map(
    sql
      .all<{ month: string; type: string }>(
        `SELECT month,json_extract(page,'$.type.name') AS type FROM wrapped_months`,
      )
      .map(({ month, type }) => [month, type]),
  );
export function save_page(
  tx: TransactionSql,
  page: WrappedPage,
  { tokens, model, made_at }: { tokens: number; model: string; made_at: number },
): void {
  tx.run('INSERT INTO wrapped_months(month,page,tokens,model,made_at) VALUES(?,?,?,?,?)', [
    page.month,
    JSON.stringify(page),
    tokens,
    model,
    made_at,
  ]);
}
/** The moment of the first message from the person. */
export const first_message_at = (sql: ReadSql): number | null =>
  sql.get<{ at: number | null }>(
    "SELECT min(created_at) AS at FROM conversation_search_documents WHERE kind='prompt' AND sender_kind='owner'",
  )!.at;
