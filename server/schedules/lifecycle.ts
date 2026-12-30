import type { TransactionSql } from '../core/database/contracts.ts';
import { withdraw_schedule_wake } from '../needs/data.ts';
import { occurrences } from './logic/timing.ts';
import type { Timing } from './contracts.ts';

const owned = "FROM manager_schedules WHERE actor_kind='manager' AND actor_id=?";

/** Only a wake still held by the mover can be withdrawn. */
export function skip_pending_wake(tx: TransactionSql, id: string, reason: string) {
  if (withdraw_schedule_wake(tx, id))
    tx.run("UPDATE manager_schedules SET result='skipped',reason=? WHERE id=? AND result='sent'", [
      reason,
      id,
    ]);
}

/** Pause and resume share the Manager write, even if no clock tick sees the pause. */
export function pause_schedules(tx: TransactionSql, manager: string, from: 'settled' | 'archived') {
  for (const { id } of tx.all<{ id: string }>('SELECT id ' + owned, [manager]))
    skip_pending_wake(tx, id, `The Manager was ${from}.`);
}

export function resume_schedules(
  tx: TransactionSql,
  manager: string,
  now: number,
  from: 'settled' | 'archived',
) {
  const missed = tx.all<{ id: string; timing: string }>(
    'SELECT id,timing ' + owned + ' AND paused_by IS NULL AND next_at<=?',
    [manager, now],
  );
  for (const row of missed) {
    const rule: Timing = JSON.parse(row.timing);
    if ('once' in rule.repeat) {
      // A missed one-time run has no next date to explain what happened.
      tx.run(
        "UPDATE manager_schedules SET last_at=next_at,next_at=NULL,result='skipped',reason=? WHERE id=?",
        [`The Manager was ${from}.`, row.id],
      );
    } else {
      tx.run('UPDATE manager_schedules SET next_at=? WHERE id=?', [
        occurrences(rule, now).next,
        row.id,
      ]);
    }
  }
}

export function remove_schedules(tx: TransactionSql, manager: string) {
  for (const { id } of tx.all<{ id: string }>('SELECT id ' + owned, [manager]))
    withdraw_schedule_wake(tx, id);
  tx.run('DELETE ' + owned, [manager]);
}
