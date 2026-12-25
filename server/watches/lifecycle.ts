import type { TransactionSql } from '../core/database/contracts.ts';
import type { WatchOwner } from './contracts.ts';

/** The scripts go with the Manager or the Ticket that owns them. */
export function remove_watches(tx: TransactionSql, owner: WatchOwner): void {
  tx.run('DELETE FROM watch_scripts WHERE actor_kind=? AND actor_id=?', [owner.kind, owner.id]);
}
