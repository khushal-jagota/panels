import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { WaitingClaimsCard } from './contracts.ts';

export function read_claims_card(sql: ReadSql): WaitingClaimsCard | null {
  const row = sql.get<Omit<WaitingClaimsCard, 'skipped'> & { skipped: number }>(
    'SELECT claims,newest,waiting_since,newest<=skipped_through AS skipped FROM waiting_claims WHERE claims>0',
  );
  return row ? { ...row, skipped: row.skipped === 1 } : null;
}
/** All claims that wait now. */
export function write_claims_card(
  tx: TransactionSql,
  waiting: readonly { readonly id: number; readonly found_at: number }[],
): void {
  tx.run(
    `INSERT INTO waiting_claims(only_row,claims,newest,waiting_since) VALUES(1,?,?,?)
      ON CONFLICT(only_row) DO UPDATE SET claims=excluded.claims,newest=excluded.newest,
        waiting_since=excluded.waiting_since`,
    [
      waiting.length,
      waiting.reduce((newest, { id }) => Math.max(newest, id), 0),
      waiting.reduce((oldest, { found_at }) => Math.min(oldest, found_at), Number.MAX_SAFE_INTEGER),
    ],
  );
}
/** A claim that is newer than the skip brings the card back. */
export function skip_claims_card(tx: TransactionSql, newest: number): void {
  tx.run('UPDATE waiting_claims SET skipped_through=max(skipped_through,?)', [newest]);
}
