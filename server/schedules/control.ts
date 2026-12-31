import { has_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { TransactionSql } from '../core/database/contracts.ts';
import { control_script } from '../watches/data.ts';
import { control_chart } from './charts.ts';
import { save } from './data.ts';
import { skip_pending_wake } from './lifecycle.ts';
import { occurrences } from './logic/timing.ts';
import { details, type ScheduleRow } from './rows.ts';

export function control(
  tx: TransactionSql,
  actor: Principal,
  body: Record<string, unknown>,
  now: number,
) {
  const { id, kind, on } = body;
  const changes = ['on', 'times', 'every_minutes'].filter((key) => key in body);
  if (
    typeof id !== 'string' ||
    changes.length !== 1 ||
    ('on' in body && typeof on !== 'boolean') ||
    ('once' in body && (!('times' in body) || kind === 'chart')) ||
    ('times' in body && !Array.isArray(body.times))
  )
    throw new PlannerError('validation', 'Choose a schedule and one change to its time or switch.');
  if (kind === 'chart') return control_chart(tx, actor, id, body, now);
  if (kind === 'script') return control_script(tx, actor, id, body, now);
  const row = tx.get<ScheduleRow>('SELECT * FROM manager_schedules WHERE id=?', [id]);
  if (
    !row ||
    (!has_user_rights(actor) && (actor.kind !== row.actor_kind || actor.id !== row.actor_id)) ||
    kind !== (row.note === null ? 'ticket' : 'wake')
  )
    throw new PlannerError('not_found', 'Schedule not found.');
  if ('times' in body) {
    if ('once' in body && !('once' in details(row).timing.repeat))
      throw new PlannerError('validation', 'Only a one-time schedule has a date.');
    save(
      tx,
      { kind: row.actor_kind, id: row.actor_id },
      row.name,
      { times: body.times, ...('once' in body ? { once: body.once } : {}) },
      now,
      true,
    );
    return;
  }
  if (typeof on !== 'boolean')
    throw new PlannerError('validation', 'Supply local times for this schedule.');
  if (!on) {
    if (row.paused_by !== 'owner')
      tx.run('UPDATE manager_schedules SET paused_by=? WHERE id=?', [
        actor.kind === 'owner' ? 'owner' : 'agent',
        id,
      ]);
    skip_pending_wake(tx, id, 'The schedule was paused before delivery.');
  } else if (row.paused_by) {
    if (row.paused_by === 'owner' && !has_user_rights(actor))
      throw new PlannerError(
        'agent_forbidden',
        'Only the User or The Boss can resume this schedule.',
      );
    const { next, latest } = occurrences(details(row).timing, now);
    if (next === null) {
      tx.run(
        "UPDATE manager_schedules SET paused_by=NULL,next_at=NULL,last_at=?,result='skipped',reason=? WHERE id=?",
        [latest, 'The scheduled time passed during the pause.', id],
      );
      return;
    }
    tx.run('UPDATE manager_schedules SET paused_by=NULL,next_at=? WHERE id=?', [next, id]);
  }
}
