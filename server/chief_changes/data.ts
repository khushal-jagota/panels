import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

export interface ChiefChange {
  readonly changed_at: number;
  readonly method: string;
  /** Without the query and the body, because both can hold a key. */
  readonly path: string;
}

/** These name their sender in their own record, change nothing, or are the daily work of The Boss. */
const RECORDED_ELSEWHERE =
  /^\/api\/(messages|message-attachments|recap-requests|tickets|collections|subagents|memory\/(commands|past-work)|navigation|client-events|previews|vps-metrics|datasets|measures|work-moves|test|github\/check-waits|connections\/(run|files|sign-in-requests|waits)|conversation\/(attachment-uploads|usage|voice-transcriptions)|credentials\/requests$|agent-accounts\/refresh|managers\/[^/]+\/(page|package$))(\/|$)/;

export const is_chief_change = (method: string, path: string): boolean =>
  !['GET', 'HEAD', 'OPTIONS'].includes(method) &&
  path.startsWith('/api/') &&
  !RECORDED_ELSEWHERE.test(path);

export function record_chief_change(tx: TransactionSql, change: ChiefChange): void {
  tx.run('INSERT INTO chief_changes(changed_at,method,path) VALUES(?,?,?)', [
    change.changed_at,
    change.method,
    change.path,
  ]);
}

export const list_chief_changes = (sql: ReadSql, limit: number): ChiefChange[] =>
  sql.all<ChiefChange>(
    'SELECT changed_at,method,path FROM chief_changes ORDER BY change_id DESC LIMIT ?',
    [limit],
  );
