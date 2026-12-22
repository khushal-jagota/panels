import type { TransactionSql } from '../core/database/contracts.ts';
import { withdraw_schedule_wake } from '../needs/data.ts';
import { occurrences } from './logic/timing.ts';
import type { SavedTicket, Timing } from './contracts.ts';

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
    'SELECT id,timing ' + owned + ' AND next_at<=?',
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

/** A Manager lost its project. The scheduled Tickets that got it from the Manager keep it. */
export function keep_scheduled_project(tx: TransactionSql, manager: string, project_id: string) {
  for (const row of tx.all<{ id: string; actor_id: string; ticket: string }>(
    'SELECT id,actor_id,ticket FROM manager_schedules WHERE ticket IS NOT NULL',
  )) {
    const ticket = JSON.parse(row.ticket) as SavedTicket;
    const holder = ticket.input.manager as { id: string } | undefined;
    if ((holder?.id ?? row.actor_id) !== manager || ticket.input.project_id != null) continue;
    ticket.input.project_id = project_id;
    tx.run('UPDATE manager_schedules SET ticket=? WHERE id=?', [JSON.stringify(ticket), row.id]);
  }
}
