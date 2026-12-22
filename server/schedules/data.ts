import { randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { withdraw_schedule_wake } from '../needs/data.ts';
import type { ScheduleDetails, ScheduleGroup, ScheduleSummary } from './contracts.ts';
import { timing, occurrences } from './logic/timing.ts';
import { save_ticket } from './tickets.ts';

export interface ScheduleRow extends Omit<ScheduleSummary, 'kind' | 'timing'> {
  id: string;
  actor_kind: 'manager' | 'chief';
  actor_id: string;
  timing: string;
  note: string | null;
  ticket: string | null;
  last_ticket_id: string | null;
}

function summary(r: ScheduleRow): ScheduleSummary {
  return {
    name: r.name,
    kind: r.note === null ? 'ticket' : 'wake',
    timing: JSON.parse(r.timing),
    next_at: r.next_at,
    last_at: r.last_at,
    result: r.result,
    reason: r.reason,
  };
}
export function details(row: ScheduleRow): ScheduleDetails {
  return {
    ...summary(row),
    note: row.note,
    ticket: row.ticket === null ? null : JSON.parse(row.ticket),
  };
}
function find(sql: ReadSql, actor: Principal, name: string) {
  return sql.get<ScheduleRow>(
    'SELECT * FROM manager_schedules WHERE actor_kind=? AND actor_id=? AND name=?',
    [actor.kind, actor.id, name],
  );
}
export function schedule(sql: ReadSql, actor: Principal, name: string) {
  const row = find(sql, actor, name);
  if (!row) throw new PlannerError('not_found', 'Schedule not found.');
  return row;
}
export function list_schedules(sql: ReadSql, actor: Principal) {
  return sql
    .all<ScheduleRow>(
      'SELECT * FROM manager_schedules WHERE actor_kind=? AND actor_id=? ORDER BY name',
      [actor.kind, actor.id],
    )
    .map(summary);
}
export const active = "s.actor_kind='chief' OR m.settled=0";
export function settings(sql: ReadSql): ScheduleGroup[] {
  const rows = sql.all<
    ScheduleRow & { manager: string }
  >(`SELECT s.*,COALESCE(m.title,'The Boss') AS manager FROM manager_schedules s
 LEFT JOIN managers m ON s.actor_kind='manager' AND m.id=s.actor_id
 WHERE (${active}) AND (s.next_at IS NOT NULL OR s.result IN ('failed','skipped')) ORDER BY s.actor_kind,m.sidebar_position,s.actor_id,s.name`);
  const groups: ScheduleGroup[] = [];
  for (const row of rows) {
    if (groups.at(-1)?.manager_id !== row.actor_id)
      groups.push({ manager: row.manager, manager_id: row.actor_id, schedules: [] });
    groups.at(-1)!.schedules.push(summary(row));
  }
  return groups;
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
    withdraw_schedule_wake(tx, previous.id);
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
  withdraw_schedule_wake(tx, row.id);
  tx.run('DELETE FROM manager_schedules WHERE id=?', [row.id]);
  return { name };
}
