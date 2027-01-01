import { has_user_rights } from '../core/authority/user_rights.ts';
import { schedule_name_key } from './logic/names.ts';
export { list_schedules, settings } from './read.ts';
import { randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { withdraw_schedule_wake } from '../needs/data.ts';
import { details, schedule_view, type ScheduleRow } from './rows.ts';
import { run_due } from './clock.ts';
import { skip_pending_wake } from './lifecycle.ts';
import { timing, occurrences } from './logic/timing.ts';
import { save_ticket } from './tickets.ts';

export function find(sql: ReadSql, actor: Principal, name: string) {
  return sql.get<ScheduleRow>(
    schedule_view + ' WHERE s.actor_kind=? AND s.actor_id=? AND s.name=?',
    [actor.kind, actor.id, name],
  );
}
export function schedule(sql: ReadSql, actor: Principal, name: string) {
  const row = find(sql, actor, name);
  if (!row) throw new PlannerError('not_found', 'Schedule not found.');
  return row;
}
const fail = (s: string): never => {
  throw new PlannerError('validation', s);
};
export function save(
  tx: TransactionSql,
  actor: Principal,
  name: string,
  body: Record<string, unknown>,
  now: number,
  edit: boolean,
) {
  if (!name.trim() || name.trim() !== name || /[\r\n/]/.test(name) || name === '.' || name === '..')
    fail('Use a schedule name without slashes or outer whitespace.');
  const previous = edit ? schedule(tx, actor, name) : null;
  if (!edit && find(tx, actor, name)) fail('That schedule name is in use.');
  if (
    !edit &&
    !has_user_rights(actor) &&
    tx
      .all<{ name: string }>(
        "SELECT name FROM manager_schedules WHERE actor_kind=? AND actor_id=? AND paused_by='owner'",
        [actor.kind, actor.id],
      )
      .some((row) => schedule_name_key(row.name) === schedule_name_key(name))
  )
    throw new PlannerError('agent_forbidden', 'Only the User or The Boss can end this pause.');
  for (const k of Object.keys(body))
    if (!['note', 'ticket', 'times', 'zone', 'once', 'daily', 'weekly'].includes(k))
      fail('Unknown schedule field: ' + k);
  const prior = previous ? details(previous) : null;
  const rule = timing(body, prior?.timing);
  const note = 'note' in body ? body.note : (prior?.note ?? null);
  if ('note' in body && (typeof note !== 'string' || !note.trim()))
    fail('Supply a note with text.');
  const ticket =
    'ticket' in body
      ? save_ticket(
          tx,
          actor,
          is_record(body.ticket) ? body.ticket : fail('Supply a Ticket object.'),
          now,
          prior?.ticket,
        )
      : (prior?.ticket ?? null);
  if ((note === null) === (ticket === null)) fail('Choose a note or a Ticket.');
  const next = occurrences(rule, now).next;
  if (next === null) fail('Choose a future time.');
  const encoded = JSON.stringify(rule);
  const saved = ticket ? JSON.stringify(ticket) : null;
  if (previous) {
    // The old definition owns the due slot even when the edit beats the next clock poll.
    if (previous.next_at !== null && previous.next_at <= now) run_due(tx, previous.id, now);
    if (note !== prior?.note)
      skip_pending_wake(tx, previous.id, 'The note changed before delivery.');
    tx.run('UPDATE manager_schedules SET timing=?,next_at=?,note=?,ticket=? WHERE id=?', [
      encoded,
      next,
      note as string | null,
      saved,
      previous.id,
    ]);
  } else
    tx.run(
      'INSERT INTO manager_schedules(id,actor_kind,actor_id,name,timing,next_at,note,ticket) VALUES(?,?,?,?,?,?,?,?)',
      [randomUUID(), actor.kind, actor.id, name, encoded, next, note as string | null, saved],
    );
  return details(schedule(tx, actor, name));
}
export function stop(tx: TransactionSql, actor: Principal, name: string) {
  const row = schedule(tx, actor, name);
  if (row.paused_by === 'owner' && !has_user_rights(actor))
    throw new PlannerError('agent_forbidden', 'Only the User or The Boss can end this pause.');
  withdraw_schedule_wake(tx, row.id);
  tx.run('DELETE FROM manager_schedules WHERE id=?', [row.id]);
  return { name };
}
