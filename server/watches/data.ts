import { hired, changed, resolve_jobs, type Hired } from './hired.ts';
import { OWNER } from '../core/contracts.ts';
import { has_user_rights } from '../core/authority/user_rights.ts';
import { schedule_name_key } from '../schedules/logic/names.ts';
import { is_record } from '../core/records.ts';
import { occurrences, timing } from '../schedules/logic/timing.ts';
import type { Timing } from '../schedules/contracts.ts';
import { createHash, randomUUID } from 'node:crypto';
import { admitCommand } from '../core/authority/intake.ts';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { record_commands, script_command, state_before_run } from '../command_approvals/data.ts';
import { FROM_OUTSIDE, write_watch_notice } from '../needs/data.ts';
import { CHIEF_ID } from '../managers/supervisors.ts';
import { CHIEF_LABEL } from '../shared/identity.ts';
import { write_create_ticket } from '../tickets/routes.ts';
import {
  ONCE_ATTEMPTS,
  ONCE_RETRY_SECONDS,
  SCRIPT_TEXT_BYTES,
  SHORTEST_TIMER_SECONDS,
} from './configuration.ts';
import type {
  GoodLook,
  LastTicket,
  Look,
  WatchDetails,
  WatchEffect,
  WatchFault,
  WatchList,
  WatchNews,
  WatchOwner,
  WatchOwnerKind,
  WatchReads,
  WatchSummary,
  WatchUsage,
  WatchTest,
} from './contracts.ts';
import { sentence, tells_agent } from './logic/faults.ts';
import { most_reads, service_reads } from './logic/totals.ts';

export interface WatchRow {
  hired: string | null;
  id: string;
  actor_kind: WatchOwnerKind;
  actor_id: string;
  name: string;
  text: string;
  tested_text: string | null;
  legacy_account_id: string | null;
  tested_legacy_account_id: string | null;
  every_seconds: number;
  timing: string | null;
  completed_at: number | null;
  last_usage: string | null;
  timer_revision: number;
  enabled: number;
  off_by: 'owner' | 'agent' | 'chief' | null;
  off_at: number | null;
  memory: string;
  next_at: number | null;
  last_at: number | null;
  last_good_at: number | null;
  news_at: number | null;
  news: WatchNews | null;
  failures: number;
  failed_since: number | null;
  fault: string | null;
  told_at: number | null;
  waits_until: number | null;
  last_ticket_id: string | null;
  reads: string;
  test: string | null;
}
interface NamedRow extends WatchRow {
  ticket_title: string | null;
  manager_id: string;
  manager: string;
}
const NAMED = `SELECT s.*,t.title AS ticket_title,COALESCE(t.manager_id,s.actor_id) AS manager_id,
 CASE COALESCE(t.manager_id,s.actor_id) WHEN '${CHIEF_ID}' THEN '${CHIEF_LABEL}' ELSE COALESCE(m.title,'') END AS manager
 FROM watch_scripts s
 LEFT JOIN tickets t ON s.actor_kind='ticket' AND t.id=s.actor_id
 LEFT JOIN managers m ON m.id=COALESCE(t.manager_id,s.actor_id)`;
/** A script rests while its Manager is settled or archived, and while its Ticket waits or is done. */
const ACTIVE =
  "(s.actor_kind='chief' OR (s.actor_kind='manager' AND m.settled=0) OR (s.actor_kind='ticket' AND t.stage!='done' AND t.is_backlogged=0 AND m.archived_at IS NULL))";

const fail = (message: string): never => {
  throw new PlannerError('validation', message);
};
export const text_sha = (text: string) => createHash('sha256').update(text).digest('hex');
export function owner_of(row: Pick<WatchRow, 'actor_kind' | 'actor_id'>): WatchOwner {
  return { kind: row.actor_kind, id: row.actor_id };
}
function summary(row: NamedRow): WatchSummary {
  const info = hired(row);
  const reads: WatchReads = JSON.parse(row.reads);
  return {
    id: row.id,
    name: row.name,
    owner: row.actor_kind,
    ticket:
      row.actor_kind === 'ticket' ? { id: row.actor_id, title: row.ticket_title ?? '' } : null,
    every_seconds: row.every_seconds,
    timing: row.timing ? JSON.parse(row.timing) : null,
    completed_at: row.completed_at,
    usage: row.last_usage ? JSON.parse(row.last_usage) : null,
    services: [...new Set(Object.values(reads).map(({ name }) => name))],
    on: !!row.enabled || !!info?.pending,
    ...(info && {
      hired: {
        description: info.description,
        missing: info.missing,
        state: info.pending ?? (row.enabled ? 'on' : info.failed ? 'failed' : 'off'),
      },
    }),
    off_by: row.off_by,
    off_at: row.off_at,
    last_at: row.last_at,
    last_good_at: row.last_good_at,
    news_at: row.news_at,
    news: row.news,
    broken:
      row.fault === null
        ? null
        : {
            since: row.failed_since!,
            reason: (JSON.parse(row.fault) as WatchFault).message,
            told_at: row.told_at,
          },
    waits_until: row.waits_until,
  };
}
/** Names that a person reads as the same one: capitals, spaces and invisible marks do not count. */
/** An agent names its own script by name. The User, and The Boss for the script of another agent,
 * have the ID from the list. */
function find(sql: ReadSql, actor: Principal, named: string): NamedRow | undefined {
  return (
    find_own(sql, actor, named) ??
    (has_user_rights(actor) ? sql.get<NamedRow>(NAMED + ' WHERE s.id=?', [named]) : undefined)
  );
}
/** The text of a script belongs to its agent. */
function find_own(sql: ReadSql, actor: Principal, named: string): NamedRow | undefined {
  return sql
    .all<NamedRow>(NAMED + ' WHERE s.actor_kind=? AND s.actor_id=?', [actor.kind, actor.id])
    .find(({ name }) => schedule_name_key(name) === schedule_name_key(named));
}
function require_row(sql: ReadSql, actor: Principal, named: string): NamedRow {
  const row = find(sql, actor, named);
  if (!row) throw new PlannerError('not_found', 'Script not found.');
  return row;
}
export function show(sql: ReadSql, actor: Principal, named: string): WatchDetails {
  const row = require_row(sql, actor, named);
  return {
    ...summary(row),
    text: row.text,
    tested: row.text === row.tested_text,
    memory: row.memory,
    test: row.test === null ? null : JSON.parse(row.test),
  };
}
/** An agent sees its own scripts. The reads count all scripts, because they share the services. */
export function list(sql: ReadSql, actor: Principal): WatchList {
  const rows =
    actor.kind === 'owner'
      ? sql.all<NamedRow>(
          `${NAMED} WHERE ${ACTIVE} AND (s.enabled=1 OR s.off_by IS NOT NULL OR s.completed_at IS NOT NULL)
 ORDER BY m.id<>'${CHIEF_ID}',m.sidebar_position,m.id,s.name,s.id`,
        )
      : sql.all<NamedRow>(`${NAMED} WHERE s.actor_kind=? AND s.actor_id=? ORDER BY s.name`, [
          actor.kind,
          actor.id,
        ]);
  const groups: WatchList['groups'] = [];
  for (const row of rows) {
    if (groups.at(-1)?.manager_id !== row.manager_id)
      groups.push({ manager: row.manager, manager_id: row.manager_id, scripts: [] });
    groups.at(-1)!.scripts.push(summary(row));
  }
  const running = sql.all<NamedRow>(`${NAMED} WHERE ${ACTIVE} AND s.enabled=1`);
  return {
    groups,
    reads: service_reads(
      running.map(({ every_seconds, reads, timing }) => ({
        every_seconds,
        timing: timing ? JSON.parse(timing) : null,
        reads: JSON.parse(reads),
      })),
    ),
  };
}

function next_time(rule: Timing, now: number) {
  return occurrences(rule, now).next ?? fail('Choose a future time.');
}
function minutes(value: unknown, now: number) {
  if (
    typeof value !== 'number' ||
    !Number.isInteger(value) ||
    value * 60 < SHORTEST_TIMER_SECONDS ||
    !Number.isSafeInteger(value * 60 + Math.floor(now))
  )
    return fail('Use whole minutes between two looks. The shortest timer is one minute.');
  return value * 60;
}
function change_timer(
  tx: TransactionSql,
  row: WatchRow,
  body: Record<string, unknown>,
  now: number,
) {
  if ('timing' in body && 'every_minutes' in body) fail('Choose a clock time or an interval.');
  const rule =
    'timing' in body
      ? timing(
          is_record(body.timing) ? body.timing : fail('Supply clock times.'),
          row.timing ? JSON.parse(row.timing) : undefined,
        )
      : null;
  const seconds = rule ? 86400 : minutes(body.every_minutes, now);
  if (row.every_seconds === seconds && row.timing === (rule ? JSON.stringify(rule) : null)) return;
  const next = rule ? next_time(rule, now) : now + seconds;
  tx.run(
    'UPDATE watch_scripts SET timing=?,every_seconds=?,next_at=?,timer_revision=timer_revision+1 WHERE id=?',
    [
      rule ? JSON.stringify(rule) : null,
      seconds,
      row.enabled ? Math.max(next, row.waits_until ?? 0) : null,
      row.id,
    ],
  );
}
const is_own = (actor: Principal, row: WatchRow) =>
  row.actor_kind === actor.kind && row.actor_id === actor.id;
/** Resolve the record by ID before using the existing agent or User switch. */
export function control_script(
  tx: TransactionSql,
  actor: Principal,
  id: string,
  body: Record<string, unknown>,
  now: number,
) {
  const row = tx.get<WatchRow>('SELECT * FROM watch_scripts WHERE id=?', [id]);
  if (
    !row ||
    (!has_user_rights(actor) && (row.actor_id !== actor.id || row.actor_kind !== actor.kind))
  )
    return fail('Script not found.');
  if ('on' in body)
    return switch_script(
      tx,
      actor,
      has_user_rights(actor) ? id : row.name,
      body.on as boolean,
      now,
    );
  if ('times' in body) {
    if (!row.timing) fail('This script runs at intervals.');
    const prior: Timing = JSON.parse(row.timing!);
    if ('once' in body && !('once' in prior.repeat)) fail('Only a one-time check has a date.');
    change_timer(
      tx,
      row,
      { timing: { times: body.times, ...('once' in body ? { once: body.once } : {}) } },
      now,
    );
  } else change_timer(tx, row, body, now);
}

export function save(
  tx: TransactionSql,
  actor: Principal,
  name: string,
  body: Record<string, unknown>,
  now: number,
  installation?: Hired,
): WatchDetails {
  if (!name.trim() || name.trim() !== name || /[\r\n/]/.test(name) || name === '.' || name === '..')
    fail('Use a script name without slashes or outer whitespace.');
  for (const key of Object.keys(body))
    if (!['text', 'every_minutes', 'timing', 'create'].includes(key))
      fail('Unknown script field: ' + key);
  const before = find_own(tx, actor, name);
  if (body.create === true && before) fail('That script name is in use.');
  if (body.create === false && !before) fail('Script not found.');
  const text = 'text' in body ? body.text : before?.text;
  if (typeof text !== 'string' || !text.trim()) return fail('Supply the text of the script.');
  if (Buffer.byteLength(text) > SCRIPT_TEXT_BYTES)
    fail(`A script can have ${SCRIPT_TEXT_BYTES / 1024} KB.`);
  if (before) {
    if (hired(before)?.pending && before.text !== text) cancel_start(tx, before, now);
    if ('timing' in body || 'every_minutes' in body) change_timer(tx, before, body, now);
    // Keep using the last tested script until the new text passes.
    tx.run(
      'UPDATE watch_scripts SET legacy_account_id=CASE WHEN text=? THEN legacy_account_id WHEN tested_text=? THEN tested_legacy_account_id END,text=?,test=CASE WHEN text=? THEN test ELSE NULL END WHERE id=?',
      [text, text, text, text, before.id],
    );
  } else {
    if ('timing' in body && 'every_minutes' in body) fail('Choose a clock time or an interval.');
    const rule =
      'timing' in body
        ? timing(is_record(body.timing) ? body.timing : fail('Supply clock times.'))
        : null;
    if (rule) next_time(rule, now);
    const every = rule ? 86400 : minutes(body.every_minutes, now);
    tx.run(
      'INSERT INTO watch_scripts(id,actor_kind,actor_id,name,text,every_seconds,created_at,timing) VALUES(?,?,?,?,?,?,?,?)',
      [
        randomUUID(),
        actor.kind,
        actor.id,
        name,
        text,
        every,
        now,
        rule ? JSON.stringify(rule) : null,
      ],
    );
  }
  const { id } = find_own(tx, actor, name)!;
  if (installation) {
    tx.run("UPDATE watch_scripts SET hired=?,off_by='owner',off_at=? WHERE id=?", [
      JSON.stringify(installation),
      now,
      id,
    ]);
  } else if (!before || !hired(before)?.first)
    record_commands(tx, { kind: 'watch_script', owner_id: id }, [script_command(name, text)], {
      author: actor,
      now,
      before: before ? [script_command(name, before.text)] : [],
    });
  return show(tx, actor, name);
}
/** Null if the script may run. */
export function approval_fault(
  tx: TransactionSql,
  row: WatchRow,
  text: string,
  now: number,
): WatchFault | null {
  const state = state_before_run(
    tx,
    [{ kind: 'watch_script', owner_id: row.id }],
    script_command(row.name, text),
    now,
  );
  if (state === 'allowed') return null;
  return state === 'waiting'
    ? {
        code: 'needs_answer',
        message: 'The User must allow this script first.',
        next_step: 'The card waits in your chat. Test again after the answer.',
      }
    : {
        code: 'needs_answer',
        message: 'The User did not allow this script.',
        next_step: 'Ask the User what to change. A changed script asks again.',
      };
}
function cancel_start(tx: TransactionSql, row: WatchRow, now: number) {
  tx.run(
    "UPDATE watch_scripts SET test=NULL,hired=json_set(hired,'$.pending',NULL,'$.missing',NULL),off_by='owner',off_at=?,timer_revision=timer_revision+1 WHERE id=?",
    [now, row.id],
  );
}
function begin_start(tx: TransactionSql, row: WatchRow, info: Hired, now: number) {
  const resolved = resolve_jobs(tx, row, info);
  const pending = resolved.missing ? 'waiting' : 'testing';
  const next: Hired = { ...info, ...resolved, pending, failed: false, first: false };
  tx.run(
    "UPDATE watch_scripts SET hired=?,enabled=0,next_at=NULL,test=NULL,timer_revision=timer_revision+1,off_by='owner' WHERE id=?",
    [JSON.stringify(next), row.id],
  );
  if (!resolved.missing) queue_test(tx, row, null, now);
}
function active_hires(sql: ReadSql) {
  return sql.all<WatchRow>(
    "SELECT * FROM watch_scripts WHERE hired IS NOT NULL AND (enabled=1 OR json_extract(hired,'$.pending') IS NOT NULL)",
  );
}
export function needs_refresh(sql: ReadSql) {
  return active_hires(sql).some((row) => changed(sql, row));
}
export function refresh_hired(tx: TransactionSql, now: number, manager?: string) {
  for (const row of active_hires(tx)) {
    if (manager && row.actor_id !== manager) continue;
    if (changed(tx, row)) begin_start(tx, row, hired(row)!, now);
  }
}
export function switch_script(
  tx: TransactionSql,
  actor: Principal,
  named: string,
  on: boolean,
  now: number,
): WatchSummary {
  const row = require_row(tx, actor, named);
  const by_owner = actor.kind === 'owner';
  const info = hired(row);
  if (info && on && !row.enabled) {
    if (info.first && !by_owner)
      throw new PlannerError('agent_forbidden', 'Only the User can start this script.');
    if (by_owner) {
      if (!info.pending) {
        record_commands(
          tx,
          { kind: 'watch_script', owner_id: row.id },
          [script_command(row.name, row.text)],
          { author: OWNER, now, before: [] },
        );
        begin_start(tx, row, info, now);
      }
      return summary(require_row(tx, actor, named));
    }
  }
  if (info?.pending) {
    if (!by_owner) throw new PlannerError('agent_forbidden', 'The User started this test.');
    cancel_start(tx, row, now);
    return summary(require_row(tx, actor, named));
  }
  if (on && !row.enabled) {
    if (row.off_by === 'owner' && !has_user_rights(actor))
      throw new PlannerError(
        'agent_forbidden',
        'The User turned this script off. Only the User or The Boss can turn it on again.',
      );
    if (row.tested_text === null)
      fail('Test this script first. Only a script with a good test can go on the timer.');
    tx.run(
      'UPDATE watch_scripts SET enabled=1,off_by=NULL,off_at=NULL,next_at=?,completed_at=NULL,timer_revision=timer_revision+1,failures=0,failed_since=NULL,fault=NULL,told_at=NULL,waits_until=NULL WHERE id=?',
      [row.timing ? next_time(JSON.parse(row.timing), now) : now, row.id],
    );
  } else if (!on && (row.enabled || (by_owner && row.off_by !== 'owner')))
    tx.run(
      'UPDATE watch_scripts SET enabled=0,off_by=?,off_at=?,next_at=NULL,timer_revision=timer_revision+1 WHERE id=?',
      [by_owner ? 'owner' : is_own(actor, row) ? 'agent' : 'chief', now, row.id],
    );
  return summary(require_row(tx, actor, named));
}
export function remove(tx: TransactionSql, actor: Principal, named: string): { name: string } {
  const row = require_row(tx, actor, named);
  if (row.off_by === 'owner' && !has_user_rights(actor))
    throw new PlannerError('agent_forbidden', 'Only the User or The Boss can end this pause.');
  tx.run('DELETE FROM watch_scripts WHERE id=?', [row.id]);
  return { name: row.name };
}
/** The runner takes the test. It wakes nobody, starts no Ticket and saves no memory. */
export function ask_for_test(
  tx: TransactionSql,
  actor: Principal,
  named: string,
  memory: string | null,
  now: number,
): WatchTest {
  const row = find_own(tx, actor, named);
  if (!row) throw new PlannerError('not_found', 'Script not found.');
  const info = hired(row);
  if (info?.first || info?.pending)
    throw new PlannerError('agent_forbidden', 'The User must start this script first.');
  return queue_test(tx, row, memory, now);
}
function queue_test(tx: TransactionSql, row: WatchRow, memory: string | null, now: number) {
  const test: WatchTest = { state: 'waiting', id: randomUUID(), asked_at: now, memory };
  tx.run('UPDATE watch_scripts SET test=? WHERE id=?', [JSON.stringify(test), row.id]);
  return test;
}

/** A test that a stop of the home cut starts again. It has no effects. */
export function restart_tests(tx: TransactionSql): void {
  tx.run(
    "UPDATE watch_scripts SET test=json_set(test,'$.state','waiting') WHERE json_extract(test,'$.state')='running'",
  );
}
export function waiting_tests(sql: ReadSql): WatchRow[] {
  return sql.all<WatchRow>(
    "SELECT * FROM watch_scripts WHERE test IS NOT NULL AND json_extract(test,'$.state')='waiting' ORDER BY json_extract(test,'$.asked_at'),id",
  );
}
export function due_scripts(sql: ReadSql, now: number): WatchRow[] {
  return sql.all<WatchRow>(
    `${NAMED} WHERE s.enabled=1 AND s.next_at<=? AND ${ACTIVE} ORDER BY s.next_at,s.id`,
    [now],
  );
}
/** Null if somebody deleted, changed or asked again since. */
export function start_test(tx: TransactionSql, id: string, test_id: string): WatchRow | null {
  tx.run(
    "UPDATE watch_scripts SET test=json_set(test,'$.state','running') WHERE id=? AND json_extract(test,'$.id')=? AND json_extract(test,'$.state')='waiting'",
    [id, test_id],
  );
  return (
    tx.get<WatchRow>(
      "SELECT * FROM watch_scripts WHERE id=? AND json_extract(test,'$.id')=? AND json_extract(test,'$.state')='running'",
      [id, test_id],
    ) ?? null
  );
}
export function last_ticket(sql: ReadSql, row: WatchRow): LastTicket | null {
  if (row.last_ticket_id === null) return null;
  const ticket = sql.get<{ id: string; title: string; stage: string }>(
    'SELECT id,title,stage FROM tickets WHERE id=?',
    [row.last_ticket_id],
  );
  return ticket ? { id: ticket.id, title: ticket.title, open: ticket.stage !== 'done' } : null;
}

/** Does what a good look asks for. A test calls it too, in a write that it then throws away. */
export function act_on(
  tx: TransactionSql,
  row: WatchRow,
  good: GoodLook,
  now: number,
): { effect: WatchEffect; ticket_id: string | null } {
  const actor = owner_of(row);
  const notes = [...good.notes];
  let news: WatchNews | null = notes.length ? 'woke' : null;
  let ticket_id: string | null = null;
  let ticket_title: string | null = null;
  if (good.ticket) {
    if (actor.kind === 'ticket') fail('Only a script of a Manager or The Boss can start a Ticket.');
    ticket_title = typeof good.ticket.title === 'string' ? good.ticket.title : null;
    const last = last_ticket(tx, row);
    if (last?.open) {
      news = 'held';
      const { title, brief } = good.ticket;
      notes.unshift(
        [
          `It started no new Ticket, because its last Ticket “${last.title}” (${last.id}) is still open. Decide what to do with this news. It does not come again.`,
          typeof title === 'string' ? title : '',
          typeof brief === 'string' ? brief : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      );
    } else {
      const { brief } = good.ticket;
      const ticket =
        typeof brief === 'string' && brief.trim()
          ? { ...good.ticket, brief: `${FROM_OUTSIDE}\n\n${brief}` }
          : good.ticket;
      admitCommand(tx, actor, 'POST', '/api/tickets', {}, ticket);
      ticket_id = write_create_ticket(tx, ticket, actor, now).id as string;
      news = 'ticket';
    }
  }
  const note = notes.length
    ? `Your script “${row.name}” found something.\n${FROM_OUTSIDE}\n\n${notes.join('\n\n')}`
    : null;
  if (note) write_watch_notice(tx, row.id, actor, note, now);
  return { effect: { news, note, ticket_title }, ticket_id };
}
export function finish_test(
  tx: TransactionSql,
  id: string,
  test: WatchTest,
  text: string,
  now: number,
): void {
  const row = tx.get<WatchRow>(
    "SELECT * FROM watch_scripts WHERE id=? AND text=? AND json_extract(test,'$.id')=?",
    [id, text, test.id],
  );
  if (!row) return;
  const info = hired(row);
  if (info?.pending && changed(tx, row)) {
    begin_start(tx, row, info, now);
    return;
  }
  tx.run('UPDATE watch_scripts SET test=? WHERE id=?', [JSON.stringify(test), id]);
  if (test.state === 'passed')
    tx.run(
      'UPDATE watch_scripts SET tested_legacy_account_id=legacy_account_id,tested_text=?,reads=?,failures=0,failed_since=NULL,fault=NULL,told_at=NULL WHERE id=?',
      [text, JSON.stringify(test.reads), id],
    );
  if (info?.pending) {
    const passed = test.state === 'passed';
    const next = passed
      ? row.timing
        ? next_time(JSON.parse(row.timing), now)
        : now + row.every_seconds
      : null;
    tx.run(
      'UPDATE watch_scripts SET hired=?,enabled=?,off_by=?,off_at=?,next_at=?,completed_at=NULL,waits_until=NULL WHERE id=?',
      [
        JSON.stringify({ ...info, pending: null, failed: !passed }),
        Number(passed),
        passed ? null : 'owner',
        passed ? null : now,
        next,
        id,
      ],
    );
    if (test.state === 'failed')
      write_watch_notice(
        tx,
        id,
        owner_of(row),
        'Repair the script “' + row.name + '”. Its test failed. ' + test.fault.message,
        now,
      );
  }
}
/** Null if the script changed, stopped or went away during the look. Its result does not count. */
function still_runs(tx: TransactionSql, looked: WatchRow): WatchRow | null {
  const row = tx.get<WatchRow>(`${NAMED} WHERE s.id=? AND s.enabled=1 AND ${ACTIVE}`, [looked.id]);
  return row &&
    row.timer_revision === looked.timer_revision &&
    row.tested_text === looked.tested_text
    ? row
    : null;
}
/** The next look keeps its rhythm. After a long absence there is one look, not many. */
function next_look(row: WatchRow, now: number): number {
  // A failed one-time check still needs another attempt.
  if (row.timing) return occurrences(JSON.parse(row.timing), now).next ?? now + ONCE_RETRY_SECONDS;
  const planned = (row.next_at ?? now) + row.every_seconds;
  return planned > now ? planned : now + row.every_seconds;
}
/** Memory, note and Ticket go in one write, or none of them does. */
export function finish_good_look(
  tx: TransactionSql,
  looked: WatchRow,
  look: Extract<Look, { state: 'good' }>,
  now: number,
): void {
  const row = still_runs(tx, looked);
  if (!row) return;
  const { effect, ticket_id } = act_on(tx, row, look.good, now);
  const next = look.good.finished
    ? null
    : row.timing
      ? occurrences(JSON.parse(row.timing), now).next
      : next_look(row, now);
  tx.run(
    'UPDATE watch_scripts SET memory=?,next_at=?,enabled=?,completed_at=?,last_usage=?,last_at=?,last_good_at=?,news_at=?,news=?,last_ticket_id=?,reads=?,failures=0,failed_since=NULL,fault=NULL,told_at=NULL,waits_until=NULL WHERE id=?',
    [
      look.good.memory ?? row.memory,
      next,
      next === null ? 0 : 1,
      next === null ? now : null,
      look.usage ? JSON.stringify(look.usage) : null,
      now,
      now,
      effect.news === null ? row.news_at : now,
      effect.news ?? row.news,
      ticket_id ?? row.last_ticket_id,
      JSON.stringify(most_reads(JSON.parse(row.reads), look.reads)),
      row.id,
    ],
  );
}
export function finish_failed_look(
  tx: TransactionSql,
  looked: WatchRow,
  fault: WatchFault,
  now: number,
  usage?: WatchUsage,
): void {
  const row = still_runs(tx, looked);
  if (!row) return;
  const failures = row.failures + 1;
  const next = next_look(row, now);
  const once = row.timing !== null && 'once' in (JSON.parse(row.timing) as Timing).repeat;
  const stopped = once && (failures >= ONCE_ATTEMPTS || fault.code === 'signed_out');
  const tells = tells_agent(fault, failures, row.told_at !== null, stopped || next - now >= 3600);
  if (tells)
    write_watch_notice(
      tx,
      row.id,
      owner_of(row),
      [
        stopped
          ? `Your one-time check “${row.name}” stopped. Its memory is safe. Set a new date to try again.`
          : `Your script “${row.name}” is broken. Its memory is safe, and it will try again. You hear this one time until it works again.`,
        ...(fault.next_step ? [fault.next_step] : []),
        `${FROM_OUTSIDE}\n\n${sentence(fault.message)}`,
      ].join('\n'),
      now,
    );
  tx.run(
    'UPDATE watch_scripts SET enabled=?,off_by=?,off_at=?,next_at=?,last_at=?,last_usage=?,failures=?,failed_since=?,fault=?,told_at=?,waits_until=NULL WHERE id=?',
    [
      stopped ? 0 : 1,
      stopped ? 'agent' : null,
      stopped ? now : null,
      stopped ? null : next,
      now,
      usage ? JSON.stringify(usage) : null,
      failures,
      row.failed_since ?? now,
      JSON.stringify(fault),
      tells ? now : row.told_at,
      row.id,
    ],
  );
}
/** For a look whose end cannot be saved. Without this it would start again at once. */
export function skip_look(tx: TransactionSql, looked: WatchRow, now: number): void {
  const row = still_runs(tx, looked);
  if (row) tx.run('UPDATE watch_scripts SET next_at=? WHERE id=?', [next_look(row, now), row.id]);
}
/** A pause that the service asked for is not a fault. */
export function wait_for_service(
  tx: TransactionSql,
  looked: WatchRow,
  until: number,
  usage?: WatchUsage,
): void {
  const row = still_runs(tx, looked);
  if (row)
    tx.run(
      'UPDATE watch_scripts SET next_at=?,waits_until=?,last_usage=COALESCE(?,last_usage) WHERE id=?',
      [until, until, usage ? JSON.stringify(usage) : null, row.id],
    );
}
