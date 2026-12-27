import type { SlotParticipant } from '../measure_sources/participants.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { write_schedule_notice } from '../needs/data.ts';
import { active, details, type ScheduleRow } from './rows.ts';
import { occurrences } from './logic/timing.ts';
import { when } from './logic/display.ts';
import { create_scheduled_ticket } from './tickets.ts';
import type { ScheduleResult } from './contracts.ts';

const due = `FROM manager_schedules s LEFT JOIN managers m ON s.actor_kind='manager' AND m.id=s.actor_id
 WHERE (${active}) AND s.paused_by IS NULL AND s.next_at<=?`;

function failure_reason(error: unknown) {
  if (!(error instanceof PlannerError)) return 'An internal error stopped the run.';
  if (error.code === 'ticket_block_invalid' && error.detail.blocking_ticket_id)
    return 'A Worker that blocks this one no longer exists.';
  const message = error.message.trim();
  return /[.!?]$/.test(message) ? message : message + '.';
}

/** Re-read under the writer lock. Advancing next_at and recording the effect share one commit. */
export function run_due(tx: TransactionSql, id: string, now: number) {
  const row = tx.get<ScheduleRow>('SELECT s.* ' + due + ' AND s.id=?', [now, id]);
  if (!row) return;
  const { ticket, note, timing, name } = details(row);
  const { latest, next } = occurrences(timing, now);
  if (latest === null || latest < row.next_at!) return;
  const actor: Principal = { kind: row.actor_kind, id: row.actor_id };
  let result: ScheduleResult;
  let reason: string | null = null;
  let last = row.last_ticket_id;
  const open =
    ticket &&
    last &&
    tx.get<{ is_backlogged: number }>(
      "SELECT is_backlogged FROM tickets WHERE id=? AND stage!='done'",
      [last],
    );
  if (open) {
    result = 'skipped';
    reason = open.is_backlogged
      ? 'The last Worker is in the backlog.'
      : 'The last Worker is not finished.';
  } else {
    try {
      if (ticket) {
        last = tx.savepoint((scope) => create_scheduled_ticket(scope, actor, ticket, now));
        result = 'created';
      } else {
        const text = `Scheduled wake “${name}”, ${when(latest, timing.zone, 'year')} ${timing.zone}\n${note}`;
        tx.savepoint((scope) =>
          write_schedule_notice(scope, id, actor, text, now, 'schedule_wake'),
        );
        result = 'sent';
      }
    } catch (error) {
      // A refused action still has a durable outcome. A failed commit leaves the slot due.
      result = 'failed';
      reason = failure_reason(error);
      if (!(error instanceof PlannerError)) console.error('Scheduled action failed', id, error);
      const upcoming =
        next === null
          ? 'No further runs.'
          : `The next run is ${when(next, timing.zone, 'year')} ${timing.zone}.`;
      const action = ticket ? 'create the Worker' : 'record the wake';
      write_schedule_notice(
        tx,
        id,
        actor,
        `“${name}” failed on ${when(latest, timing.zone, 'year')} ${timing.zone}. Regular Staff could not ${action}. ${reason} ${upcoming}`,
        now,
        'schedule_failure',
      );
    }
  }
  tx.run(
    'UPDATE manager_schedules SET next_at=?,last_at=?,last_ticket_id=?,result=?,reason=? WHERE id=?',
    [next, latest, last, result, reason, id],
  );
}

export const schedule_clock: SlotParticipant = {
  start() {},
  stop() {},
  async settled() {},
  poll(database, clock) {
    const now = clock.nowUnix();
    const rows = database.read((sql) => sql.all<{ id: string }>('SELECT s.id ' + due, [now]));
    for (const row of rows) {
      try {
        database.write((tx) => run_due(tx, row.id, now));
      } catch (error) {
        console.error('Schedule check failed', row.id, error);
      }
    }
  },
};
