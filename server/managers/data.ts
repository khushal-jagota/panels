import { require_non_worker_backend } from '../conversation/contracts.ts';
import { CHIEF_ID, manager_agent_key } from './supervisors.ts';
import {
  end_messages_without_conversation,
  keep_waiting_messages,
} from '../message_delivery/data/messages.ts';
import { pause_schedules, resume_schedules, remove_schedules } from '../schedules/lifecycle.ts';
import { remove_watches } from '../watches/lifecycle.ts';
import { readProject } from '../projects/data/index.ts';
import { validate_recap } from '../tickets/logic/recap.ts';
import { apply } from '../tickets/core/apply.ts';
import { parse_numeric_json } from '../core/http/numeric_json.ts';
import { ID_PREFIXES, newId } from '../core/ids.ts';
import { validate_launch_configuration } from './launch_settings.ts';
import { tickets_reviewed_from_outside } from '../tickets/data/index.ts';
import { manager_deletion_blocks } from '../tickets/data/blocks.ts';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { Principal } from '../core/contracts.ts';
import type { Clock } from '../core/clock.ts';
import { PlannerError } from '../core/contracts.ts';
import {
  capture_ticket_attention,
  HELD_BY_SETTLEMENT,
  forget_notification_subject,
} from '../notifications/attention.ts';
import { connection_waits } from '../connections/waiting.ts';
import { mark_changed } from '../conversation/publication/persistence.ts';
import { requireAbove } from '../core/authority/service.ts';
import { hand_over_sources } from '../measure_sources/responsibility.ts';
import { revoke_agents } from '../executor/data/agent_revocation.ts';
import {
  begin_recipient_lifecycle,
  finish_recipient_lifecycle,
} from '../message_delivery/data/lifecycles.ts';
import { drop_notices_to_manager } from '../needs/data.ts';
import { parse_backend_instance_id } from '../drivers/core/identity.ts';
import { new_manager_default_avatar } from './avatars.ts';
import type { Avatar, AvatarColour } from './logic/avatar.ts';
import type {
  Manager,
  ManagerDeletionPreview,
  ManagerLaunchConfiguration,
  ManagerRead,
  ManagerPageDocument,
  ManagerTicketFate,
  TicketHolder,
} from './contracts.ts';
import { CHIEF_HOLDER } from './contracts.ts';
interface ManagerRow {
  id: string;
  title: string;
  recap: string;
  recap_updated_at: number | null;
  recap_requested_at: number | null;
  project_id: string | null;
  project_name: string | null;
  manager_backend: string;
  manager_model: string;
  manager_reasoning_effort: string | null;
  manager_account_id: string | null;
  settled: number;
  archived_at: number | null;
  created_at: number;
  updated_at: number;
  launch_configuration_is_explicit: number;
  page: string | null;
  page_revision: number;
}
/** The one refusal of what ends a supervisor. The database refuses the same. */
function refuse_the_boss(id: string): void {
  if (id === CHIEF_ID)
    throw new PlannerError('validation', 'The Boss can never be settled, archived or deleted');
}
/** An ordinary Manager. */
export function read_manager(sql: ReadSql, id: string): ManagerRead {
  if (id === CHIEF_ID) throw new PlannerError('not_found', 'manager not found', { id });
  return { item: read_supervisor(sql, id) };
}
/** The Boss or a Manager. */
export function read_supervisor(sql: ReadSql, id: string): Manager {
  const row = sql.get<ManagerRow>(
    'SELECT managers.*, projects.name AS project_name FROM managers ' +
      'LEFT JOIN projects ON projects.id=managers.project_id WHERE managers.id=?',
    [id],
  );
  if (!row) throw new PlannerError('not_found', 'manager not found', { id });
  return {
    id: row.id,
    title: row.title,
    recap: row.recap,
    recap_updated_at: row.recap_updated_at,
    recap_requested_at: row.recap_requested_at,
    project_id: row.project_id,
    project_name: row.project_name,
    settled: Boolean(row.settled),
    archived_at: row.archived_at,
    created_at: row.created_at,
    updated_at: row.updated_at,
    page: row.page ? (parse_numeric_json(row.page) as ManagerPageDocument) : null,
    page_revision: row.page_revision,
    launch_configuration_is_explicit: Boolean(row.launch_configuration_is_explicit),
    manager_launch_configuration: {
      employee_backend: parse_backend_instance_id(row.manager_backend),
      employee_launch_model: row.manager_model,
      employee_launch_reasoning_effort: row.manager_reasoning_effort,
      employee_account_id: row.manager_account_id,
    },
    manager_agent_key: manager_agent_key(id),
  };
}
export function update_manager_launch_configuration(
  tx: TransactionSql,
  id: string,
  configuration: ManagerLaunchConfiguration,
  options: {
    principal: Principal;
    clock: Clock;
    expected_configuration?: ManagerLaunchConfiguration | null;
    explicit_choice?: boolean;
  },
): Manager {
  require_non_worker_backend(configuration.employee_backend);
  const current = read_manager(tx, id).item;
  if (
    options.expected_configuration != null &&
    !isDeepStrictEqual(current.manager_launch_configuration, options.expected_configuration)
  ) {
    return current;
  }
  tx.run(
    'UPDATE managers SET manager_backend=?, manager_model=?, manager_reasoning_effort=?, manager_account_id=?, ' +
      'updated_at=?, launch_configuration_is_explicit=CASE WHEN ? THEN 1 ' +
      'ELSE launch_configuration_is_explicit END WHERE id=?',
    [
      configuration.employee_backend,
      configuration.employee_launch_model,
      configuration.employee_launch_reasoning_effort,
      configuration.employee_account_id,
      options.clock.nowUnix(),
      Number(options.explicit_choice ?? false),
      id,
    ],
  );
  return read_manager(tx, id).item;
}

/** The tool cannot use the saved model any more. */
export function replace_manager_model(
  tx: TransactionSql,
  agent_key: string,
  previous_model: string,
  next: { readonly model: string; readonly reasoning_effort: string | null },
  now: number,
): void {
  const manager = tx
    .all<{ id: string }>('SELECT id FROM managers WHERE manager_model=?', [previous_model])
    .find(({ id }) => manager_agent_key(id) === agent_key);
  if (manager)
    tx.run(
      'UPDATE managers SET manager_model=?,manager_reasoning_effort=?,updated_at=? WHERE id=?',
      [next.model, next.reasoning_effort, now, manager.id],
    );
}

export function read_launch_defaults(sql: ReadSql): ManagerLaunchConfiguration {
  const row = sql.get<ManagerLaunchConfiguration>(
    'SELECT employee_backend, employee_launch_model, employee_launch_reasoning_effort, employee_account_id ' +
      'FROM manager_launch_defaults WHERE singleton=1',
  );
  if (!row) throw new PlannerError('validation', 'Manager launch defaults are absent');
  return { ...row, employee_backend: parse_backend_instance_id(row.employee_backend) };
}
export function update_launch_defaults(
  tx: TransactionSql,
  configuration: ManagerLaunchConfiguration,
): ManagerLaunchConfiguration {
  validate_launch_configuration(tx, configuration);
  tx.run(
    'UPDATE manager_launch_defaults SET employee_backend=?, employee_launch_model=?, employee_launch_reasoning_effort=?, employee_account_id=? WHERE singleton=1',
    [
      configuration.employee_backend,
      configuration.employee_launch_model,
      configuration.employee_launch_reasoning_effort,
      configuration.employee_account_id,
    ],
  );
  return read_launch_defaults(tx);
}
/** What a Manager is for, until its machine wrote it into the Manager's own files. */
export function read_unwritten_frame(sql: ReadSql, id: string): string {
  return (
    sql.get<{ unwritten_frame: string }>('SELECT unwritten_frame FROM managers WHERE id=?', [id])
      ?.unwritten_frame ?? ''
  );
}
export function forget_unwritten_frame(tx: TransactionSql, id: string, written: string): void {
  tx.run("UPDATE managers SET unwritten_frame='' WHERE id=? AND unwritten_frame=?", [id, written]);
}
export function validate_manager_title(title: string): void {
  if (title.trim().split(/\s+/).length > 4)
    throw new PlannerError('validation', 'A Manager title must have at most 4 words.');
}
/** After every other Manager, also those that are out of the sidebar. */
const LAST_SIDEBAR_POSITION = '(SELECT COALESCE(MAX(sidebar_position),-1)+1 FROM managers)';
export function create_manager(
  tx: TransactionSql,
  options: {
    title: string;
    project_id: string | null;
    frame?: string;
    clock: Clock;
    configuration?: ManagerLaunchConfiguration | null;
  },
): Manager {
  if (!options.title) throw new PlannerError('validation', 'item title is required', {});
  validate_manager_title(options.title);
  const id = newId(ID_PREFIXES.manager);
  const now = options.clock.nowUnix();
  if (options.project_id !== null) readProject(tx, options.project_id);
  tx.run('INSERT INTO agents(agent_key, conversation_id) VALUES (?, NULL)', [
    manager_agent_key(id),
  ]);
  const defaults = options.configuration ?? read_launch_defaults(tx);
  require_non_worker_backend(defaults.employee_backend);
  const avatar = new_manager_default_avatar(tx);
  tx.run(
    `INSERT INTO managers (id, title, unwritten_frame, project_id, manager_backend, manager_model, manager_reasoning_effort, manager_account_id, launch_configuration_is_explicit, created_at, updated_at, sidebar_position, avatar_default_character, avatar_default_eyes, colour_default) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${LAST_SIDEBAR_POSITION}, ?, ?, ?)`,
    [
      id,
      options.title,
      options.frame?.trim() ?? '',
      options.project_id,
      defaults.employee_backend,
      defaults.employee_launch_model,
      defaults.employee_launch_reasoning_effort,
      defaults.employee_account_id,
      Number(options.configuration != null),
      now,
      now,
      avatar.character,
      avatar.eyes,
      avatar.colour,
    ],
  );
  return read_manager(tx, id).item;
}
interface SupervisorEdit {
  edits: Record<string, string | null>;
  now: number;
  recap_requested?: boolean;
  avatar?: Avatar | null;
  colour?: AvatarColour | null;
  black_and_white?: boolean;
}
export function update_manager(
  tx: TransactionSql,
  id: string,
  { clock, ...options }: Omit<SupervisorEdit, 'now'> & { clock: Clock },
): Manager {
  read_manager(tx, id);
  return update_supervisor(tx, id, { ...options, now: clock.nowUnix() });
}
export function update_supervisor(
  tx: TransactionSql,
  id: string,
  options: SupervisorEdit,
): Manager {
  const allowed = ['title', 'recap', 'project_id'];
  const invalid = Object.keys(options.edits)
    .filter((field) => !allowed.includes(field))
    .sort();
  if (invalid.length)
    throw new PlannerError('validation', 'field is not an editable item field', {
      field: invalid[0],
    });
  const { project_id: from, title } = read_supervisor(tx, id);
  if (options.edits.title != null && options.edits.title !== title)
    validate_manager_title(options.edits.title);
  const to = 'project_id' in options.edits ? options.edits.project_id! : from;
  if (to !== null) readProject(tx, to);
  const fields = Object.keys(options.edits);
  const { now } = options;
  const values: (string | number | null)[] = fields.map((field) => options.edits[field]!);
  if ('recap' in options.edits) {
    validate_recap(options.edits.recap ?? '');
    fields.push('recap_updated_at');
    values.push(options.edits.recap != null && options.edits.recap.trim() ? now : null);
    fields.push('recap_requested_at');
    values.push(options.recap_requested ? now : null);
  }
  // An avatar is how the Manager looks, not work on it: it leaves updated_at, which orders
  // the Settled list, as it was.
  if (options.colour !== undefined)
    tx.run('UPDATE managers SET colour=? WHERE id=?', [options.colour, id]);
  if (options.black_and_white !== undefined)
    tx.run('UPDATE managers SET black_and_white=? WHERE id=?', [
      Number(options.black_and_white),
      id,
    ]);
  if (options.avatar !== undefined)
    tx.run('UPDATE managers SET avatar_character=?, avatar_eyes=? WHERE id=?', [
      options.avatar?.character ?? null,
      options.avatar?.eyes ?? null,
      id,
    ]);
  if (fields.length) {
    tx.run(
      `UPDATE managers SET ${fields.map((field) => `${field}=?`).join(', ')}, updated_at=? WHERE id=?`,
      [...values, now, id],
    );
    if (to !== null && to !== from) apply(tx, 'manager_project_changed', id, { from, to, now });
  }
  return read_supervisor(tx, id);
}
export function manager_ticket_ids(sql: ReadSql, manager_id: string): string[] {
  return sql
    .all<{ id: string }>('SELECT id FROM tickets WHERE manager_id=? ORDER BY id', [manager_id])
    .map((row) => row.id);
}
/** One read holds every number that the question shows, and the code that agrees to them. */
export function preview_manager_deletion(sql: ReadSql, id: string): ManagerDeletionPreview {
  refuse_the_boss(id);
  const { title } = read_manager(sql, id).item;
  const tickets = sql.all<{ id: string; done: number }>(
    "SELECT id,stage='done' AS done FROM tickets WHERE manager_id=? ORDER BY id",
    [id],
  );
  const blocks = manager_deletion_blocks(sql, id);
  const done = tickets.filter((ticket) => ticket.done).length;
  const agreed = [
    id,
    tickets.map((ticket) => [ticket.id, ticket.done]),
    blocks.map((ticket) => ticket.id),
  ];
  return {
    title,
    open: tickets.length - done,
    done,
    blocks,
    confirmation: createHash('sha256').update(JSON.stringify(agreed)).digest('hex'),
  };
}
function require_ticket_destination(sql: ReadSql, manager_id: string, to: TicketHolder): void {
  if (to.kind === 'chief') return;
  if (to.id === manager_id)
    throw new PlannerError('validation', 'Choose The Boss or another Manager for the Workers.');
  const target = read_manager(sql, to.id).item;
  if (target.archived_at !== null) throw manager_is_archived(target);
}
/** A damaged Ticket cannot change its holder. Say so before the Manager stops. */
function require_tickets_can_move(sql: ReadSql, ticket_ids: readonly string[]): void {
  for (const id of ticket_ids) {
    const damaged = sql.get<{ title: string }>(
      'SELECT title FROM tickets WHERE id=? AND integrity_error_reason IS NOT NULL',
      [id],
    );
    if (damaged)
      throw new PlannerError(
        'validation',
        `Worker "${damaged.title}" is damaged and cannot move. Repair or delete it first.`,
        { ticket_id: id },
      );
  }
}
export function manager_is_archived(manager: { id: string; title: string }): PlannerError {
  return new PlannerError(
    'validation',
    `Manager "${manager.title}" is archived. Restore it before you message it or give it work.`,
    { manager_id: manager.id },
  );
}
export function require_manager_can_archive(
  sql: ReadSql,
  id: string,
  principal: Principal,
): Manager {
  refuse_the_boss(id);
  const item = read_manager(sql, id).item;
  requireAbove(sql, principal, { kind: 'manager', id });
  if (item.archived_at !== null)
    throw new PlannerError('validation', `Manager "${item.title}" is already archived.`, {
      manager_id: id,
    });
  require_tickets_can_move(sql, tickets_reviewed_from_outside(sql, id));
  return item;
}
export function require_manager_can_delete(
  sql: ReadSql,
  id: string,
  tickets: ManagerTicketFate | null = null,
): Manager {
  refuse_the_boss(id);
  const item = read_manager(sql, id).item;
  if (tickets?.kind === 'move') require_ticket_destination(sql, id, tickets.to);
  if (tickets?.kind === 'move') require_tickets_can_move(sql, manager_ticket_ids(sql, id));
  require_tickets_can_move(sql, tickets_reviewed_from_outside(sql, id));
  if (tickets !== null) return item;
  if (
    sql.get(
      "SELECT 1 FROM measure_sources WHERE responsible_kind='manager' AND responsible_manager_id=? LIMIT 1",
      [id],
    )
  )
    throw new PlannerError(
      'validation',
      'Manager is responsible for measure sources; reassign them first, or name who takes them with tickets_to',
      { manager_id: id },
    );
  const owned = manager_ticket_ids(sql, id);
  if (owned.length)
    throw new PlannerError(
      'validation',
      'manager has child tickets; choose who takes them with tickets_to, or delete them with delete_tickets',
      { manager_id: id, ticket_ids: owned },
    );
  return item;
}
export function hand_over_manager_work(
  tx: TransactionSql,
  id: string,
  o: { to: TicketHolder; principal: Principal; now: number },
): string[] {
  const ticket_ids = manager_ticket_ids(tx, id);
  apply(tx, 'manager_tickets_handed_over', ticket_ids, o);
  hand_over_sources(tx, { kind: 'manager', id }, o.to, o.now);
  return ticket_ids;
}
/** The Manager goes, so it reviews nothing: also not a Ticket of another holder, from old data. */
export function return_outside_reviews(
  tx: TransactionSql,
  id: string,
  o: { principal: Principal; now: number },
): void {
  const ticket_ids = tickets_reviewed_from_outside(tx, id);
  if (ticket_ids.length) apply(tx, 'outside_reviews_returned', ticket_ids, { ...o, from: id });
}
/** The caller stopped the agents. The Tickets, sources and notices stay, and wait for a restore. */
export function archive_manager_rows(
  tx: TransactionSql,
  id: string,
  options: { principal: Principal; now: number },
): Manager {
  const { principal, now } = options;
  return_outside_reviews(tx, id, { principal, now });
  pause_schedules(tx, id, 'archived');
  end_manager_agent(tx, id, now);
  const conversation_id = manager_conversation_id(tx, id);
  if (conversation_id !== null) keep_waiting_messages(tx, conversation_id, { kind: 'manager', id });
  tx.run('UPDATE managers SET settled=1, archived_at=?, updated_at=? WHERE id=?', [now, now, id]);
  publish_waiting_sign_ins(tx, id);
  apply(tx, 'manager_archive_changed', id, { archived: true, now });
  return read_manager(tx, id).item;
}
function move_to_sidebar_end(tx: TransactionSql, id: string): void {
  tx.run(`UPDATE managers SET sidebar_position=${LAST_SIDEBAR_POSITION} WHERE id=?`, [id]);
}
export function restore_manager(
  tx: TransactionSql,
  id: string,
  options: { principal: Principal; now: number },
): Manager {
  const item = read_manager(tx, id).item;
  requireAbove(tx, options.principal, { kind: 'manager', id });
  if (item.archived_at === null)
    throw new PlannerError('validation', `Manager "${item.title}" is not archived.`, {
      manager_id: id,
    });
  tx.run('UPDATE managers SET settled=0, archived_at=NULL, updated_at=? WHERE id=?', [
    options.now,
    id,
  ]);
  move_to_sidebar_end(tx, id);
  resume_schedules(tx, id, options.now, 'archived');
  publish_waiting_sign_ins(tx, id);
  apply(tx, 'manager_archive_changed', id, { archived: false, now: options.now });
  return read_manager(tx, id).item;
}
/**
 * A Manager process that did not stop yet can do nothing more in Regular Staff. A reset or a move that
 * still waits for its stop finds a newer lifecycle and writes nothing.
 */
function end_manager_agent(tx: TransactionSql, id: string, now: number): void {
  const manager = { kind: 'manager' as const, id };
  revoke_agents(tx, { ...manager, conversation_id: manager_conversation_id(tx, id) }, now);
  finish_recipient_lifecycle(tx, manager, begin_recipient_lifecycle(tx, manager));
}
export function manager_conversation_id(sql: ReadSql, id: string): string | null {
  return (
    sql.get<{ conversation_id: string | null }>(
      'SELECT conversation_id FROM agents WHERE agent_key=?',
      [manager_agent_key(id)],
    )?.conversation_id ?? null
  );
}
export function delete_manager_rows(
  tx: TransactionSql,
  id: string,
  now: number,
): { manager_id: string; title: string } {
  const item = require_manager_can_delete(tx, id);
  remove_schedules(tx, id);
  remove_watches(tx, { kind: 'manager', id });
  end_manager_agent(tx, id, now);
  end_messages_without_conversation(tx, { kind: 'manager', id }, 'refused');
  tx.run('DELETE FROM managers WHERE id=?', [id]);
  tx.run('DELETE FROM agents WHERE agent_key=?', [item.manager_agent_key]);
  drop_notices_to_manager(tx, id);
  forget_notification_subject(tx, 'manager', id);
  return { manager_id: id, title: item.title };
}
/** A settled Manager and its Tickets have no row in Review, so a sign-in there goes to another chat. */
function publish_waiting_sign_ins(tx: TransactionSql, id: string): void {
  const chats = tx
    .all<{ conversation_id: string }>(
      `SELECT conversation_id FROM tickets WHERE manager_id=? AND conversation_id IS NOT NULL
      UNION SELECT conversation_id FROM agents WHERE agent_key=? AND conversation_id IS NOT NULL`,
      [id, manager_agent_key(id)],
    )
    .map(({ conversation_id }) => conversation_id);
  for (const [conversation_id, { sign_ins }] of connection_waits(tx, chats))
    if (sign_ins.length > 0) mark_changed(tx, conversation_id);
}
export function set_manager_settled(
  tx: TransactionSql,
  id: string,
  options: { settled: boolean; principal: Principal; clock: Clock },
): Manager {
  refuse_the_boss(id);
  const manager = read_manager(tx, id).item;
  requireAbove(tx, options.principal, { kind: 'manager', id });
  if (manager.archived_at !== null)
    throw new PlannerError(
      'validation',
      `Manager "${manager.title}" is archived. Restore it with panels manager restore ${id}.`,
      { manager_id: id },
    );
  const now = options.clock.nowUnix();
  tx.run('UPDATE managers SET settled=?, updated_at=? WHERE id=?', [
    Number(options.settled),
    now,
    id,
  ]);
  if (manager.settled && !options.settled) move_to_sidebar_end(tx, id);
  if (manager.settled !== options.settled) {
    publish_waiting_sign_ins(tx, id);
    if (options.settled) pause_schedules(tx, id, 'settled');
    else resume_schedules(tx, id, now, 'settled');
    for (const ticket of tx.all<{ id: string }>(
      "SELECT id FROM tickets WHERE manager_id=? AND stage!='done' AND is_backlogged=0 AND integrity_error_reason IS NULL",
      [id],
    ))
      capture_ticket_attention(tx, ticket.id, now, undefined, HELD_BY_SETTLEMENT);
  }
  return read_manager(tx, id).item;
}
