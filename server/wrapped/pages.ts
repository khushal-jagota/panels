import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WrappedChoice, WrappedPage } from './contracts.ts';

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
/** The moment of the first message from the person. It runs on the main line, so it walks the dates
 * and stops at the first match. */
export const first_message_at = (sql: ReadSql): number | null =>
  sql.get<{ at: number }>(
    `SELECT e.created_at AS at FROM conversation_events e INDEXED BY work_turn_dates
     CROSS JOIN conversation_search_documents d USING(conversation_id,sequence)
     WHERE e.kind IN ('prompt','agent_turn_started') AND d.kind='prompt' AND d.sender_kind='owner'
     ORDER BY e.created_at LIMIT 1`,
  )?.at ?? null;

export function read_writer(sql: ReadSql): WrappedChoice | null {
  return (
    sql.get<WrappedChoice>('SELECT backend_key,account_id,model_id FROM wrapped_writer') ?? null
  );
}

export function save_writer(tx: TransactionSql, choice: WrappedChoice) {
  tx.run(
    'INSERT OR REPLACE INTO wrapped_writer(singleton,backend_key,account_id,model_id) VALUES(1,?,?,?)',
    [choice.backend_key, choice.account_id, choice.model_id],
  );
}
