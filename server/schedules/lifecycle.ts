import type { TransactionSql } from '../core/database/contracts.ts';
import { withdraw_schedule_wake } from '../needs/data.ts';
import { occurrences } from './logic/timing.ts';

/** Settlement and its time boundary commit together, even if no clock tick sees the pause. */
export function settle_schedules(
  tx: TransactionSql,
  manager: string,
  settled: boolean,
  now: number,
) {
  for (const row of tx.all<{ id: string; timing: string; next_at: number | null }>(
    "SELECT id,timing,next_at FROM manager_schedules WHERE actor_kind='manager' AND actor_id=?",
    [manager],
  )) {
    if (settled) withdraw_schedule_wake(tx, row.id);
    else if (row.next_at !== null)
      tx.run('UPDATE manager_schedules SET next_at=? WHERE id=?', [
        occurrences(JSON.parse(row.timing), now).next,
        row.id,
      ]);
  }
}
export function remove_schedules(tx: TransactionSql, manager: string) {
  settle_schedules(tx, manager, true, 0);
  tx.run("DELETE FROM manager_schedules WHERE actor_kind='manager' AND actor_id=?", [manager]);
}
