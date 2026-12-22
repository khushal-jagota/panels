/**
 * Step Attempts: the one owner of every change to a Ticket's attempts.
 *
 * An attempt is one try at the work of a Ticket's current stage. Each entry into a stage, each
 * send back and each restart opens a new one, so an attempt id never repeats and an attempt only
 * moves forward: queued, then active, then waiting or closed, or errored and then closed. A late
 * event names the attempt it belongs to, and an attempt that has moved on ignores it.
 *
 * The attempt's opener carries its decision notes into the conversation. The attempt marks a note
 * `received` once the agent read it: the opener started a turn, the turn that it joined completed,
 * or a proposal named the note. An unread note travels with the next attempt.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { read_safe_backend_failure } from '../../conversation/backends/safe_failures.ts';
import { read_machine } from '../../machines/data.ts';
import { worker_step_message_id_for_attempt } from '../../runtime/worker_memory.ts';
import { read_start_failure } from '../../ticket_workspaces/start_failures.ts';
import type { StepAttempt, StepAttemptState, Ticket } from '../contracts.ts';
import { record_changed_ticket } from './changed_tickets.ts';
import { is_blocked } from './blocks.ts';
import { has_note, latest_decision, read_decision, type Decision } from './decision_messages.ts';
import {
  replace_resume_attempt,
  resume_delivery_pending,
} from '../../conversation/deploy_interruptions/resume_attempt.ts';

/** The conversation answered a step opener. */
export type StepOpenerOutcome =
  | { readonly kind: 'accepted' }
  /** The opener started a turn, so the agent read it. */
  | { readonly kind: 'delivered' }
  /** The agent program took the opener into a running turn. The agent reads it later. */
  | { readonly kind: 'joined' }
  | { readonly kind: 'refused'; readonly reason: string | null }
  | { readonly kind: 'discarded'; readonly reason: string | null }
  | { readonly kind: 'uncertain' };

/** The open attempt a guarded event expects to find: its id and state, or no open attempt. */
export interface ExpectedAttempt {
  readonly attempt_id: number | null;
  readonly state: StepAttempt['state'] | null;
}

/** Refusals that mean the Worker cannot start until someone restarts it. */
const START_FAILURES = new Set(['backend_did_not_start', 'model_resolution_failed']);

interface AttemptRow {
  readonly attempt_id: number;
  readonly ticket_id: string;
  readonly stage: string;
  readonly state: StepAttemptState;
  readonly error_reason: string | null;
  readonly opener_message_id: string | null;
  readonly opener_dispatch: string | null;
  readonly turn_number: number | null;
  readonly rerun_by_worker: number;
}
const ATTEMPT_COLUMNS =
  'attempt_id,ticket_id,stage,state,error_reason,opener_message_id,opener_dispatch,turn_number,rerun_by_worker';

function attempt_row(sql: ReadSql, attempt_id: number): AttemptRow | undefined {
  return sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE attempt_id=?`,
    [attempt_id],
  );
}
function open_row(sql: ReadSql, ticket_id: string): AttemptRow | undefined {
  return sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE ticket_id=? AND state!='closed'`,
    [ticket_id],
  );
}

/** The Ticket's open attempt, or null. */
export function read_open_attempt(sql: ReadSql, ticket_id: string): StepAttempt | null {
  const row = open_row(sql, ticket_id);
  if (row === undefined) return null;
  if (!['queued', 'active', 'waiting', 'errored'].includes(row.state))
    throw new Error('invalid stored Step Attempt state');
  const error_detail =
    row.state === 'errored' && row.error_reason === 'delivery uncertain'
      ? (read_safe_backend_failure(
          read_opener_failure_detail(sql, row, 'prompt_delivery_uncertain'),
        )?.sentence ?? null)
      : null;
  return {
    attempt_id: Number(row.attempt_id),
    stage: row.stage,
    state: row.state as StepAttempt['state'],
    error_reason: row.error_reason,
    ...(error_detail !== null ? { error_detail } : {}),
  };
}

/** Every change touches the Ticket, so its screens follow the attempt. */
function touch(tx: TransactionSql, ticket_id: string, now: number): void {
  tx.run('UPDATE tickets SET updated_at=? WHERE id=?', [now, ticket_id]);
}

function set_state(
  tx: TransactionSql,
  row: AttemptRow,
  state: StepAttemptState,
  now: number,
  error_reason: string | null = null,
): void {
  tx.run('UPDATE ticket_step_attempts SET state=?,error_reason=?,updated_at=? WHERE attempt_id=?', [
    state,
    error_reason,
    now,
    row.attempt_id,
  ]);
}

interface TicketFacts {
  readonly stage: string;
  readonly has_pending_proposal: boolean;
  readonly stage_is_terminal: boolean;
  readonly ownership_mode: string | null;
  readonly conversation_id: string | null;
}
function ticket_facts(sql: ReadSql, ticket_id: string): TicketFacts | undefined {
  const row = sql.get<{
    stage: string;
    pending_proposal: string | null;
    is_terminal: number | null;
    ownership_mode: string | null;
    conversation_id: string | null;
  }>(
    "SELECT t.stage,t.pending_proposal,json_extract(s.value,'$.is_terminal') AS is_terminal," +
      "json_extract(s.value,'$.ownership_mode') AS ownership_mode,t.conversation_id " +
      "FROM tickets t LEFT JOIN json_each(t.workflow_json,'$.stages') s ON json_extract(s.value,'$.id')=t.stage " +
      'WHERE t.id=?',
    [ticket_id],
  );
  if (row === undefined) return undefined;
  return {
    stage: row.stage,
    has_pending_proposal: row.pending_proposal !== null,
    stage_is_terminal: !!row.is_terminal,
    ownership_mode: row.ownership_mode,
    conversation_id: row.conversation_id,
  };
}

function insert_attempt(
  tx: TransactionSql,
  ticket_id: string,
  stage: string,
  state: StepAttempt['state'],
  now: number,
  error_reason: string | null = null,
): number {
  return Number(
    tx.run(
      'INSERT INTO ticket_step_attempts(ticket_id,stage,state,error_reason,opened_at,updated_at) VALUES (?,?,?,?,?,?)',
      [ticket_id, stage, state, error_reason, now, now],
    ).lastInsertRowid,
  );
}

/** Close the open attempt, if any. Filing a proposal, Done and every new attempt close it. */
export function close_open_attempt(tx: TransactionSql, ticket_id: string, now: number): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined) return;
  set_state(tx, row, 'closed', now, row.error_reason);
  touch(tx, ticket_id, now);
}

/** One decision's words for the Worker, and the decide operation that holds its attachments. */
export interface DecisionNote {
  readonly operation_id: string;
  readonly text: string;
  readonly received?: true;
}

function notes_of(sql: ReadSql, attempt_id: number): DecisionNote[] {
  const row = sql.get<{ decision_notes: string }>(
    'SELECT decision_notes FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row === undefined ? [] : (JSON.parse(row.decision_notes) as DecisionNote[]);
}

/** The state of the opener's message, once home has it. */
function opener_message_state(sql: ReadSql, row: AttemptRow): string | undefined {
  return sql.get<{ state: string }>(
    "SELECT state FROM messages WHERE recipient_kind='ticket' AND recipient_id=? AND message_id=?",
    [row.ticket_id, row.opener_message_id],
  )?.state;
}

/** Receipt evidence for notes saved before the attempt recorded confirmation itself. */
function opener_delivery(sql: ReadSql, row: AttemptRow): string {
  // No message carries a command's notes, so only `received` on a note says that it had them.
  if (is_command_attempt(sql, row)) return 'waiting';
  if (row.opener_message_id === null || row.opener_dispatch !== 'dispatch_started')
    return 'waiting';
  return (
    opener_message_state(sql, row) ??
    (sql.get(
      'SELECT 1 FROM ticket_conversations c JOIN conversation_events e USING(conversation_id) ' +
        "WHERE c.ticket_id=? AND e.kind='prompt' AND json_extract(e.payload,'$.sender_message_id')=?",
      [row.ticket_id, row.opener_message_id],
    )
      ? 'delivered'
      : 'uncertain')
  );
}

function opener_delivered(sql: ReadSql, row: AttemptRow, notes: DecisionNote[]): boolean {
  return notes.every((note) => note.received) || opener_delivery(sql, row) === 'delivered';
}

function is_send_back(sql: ReadSql, ticket_id: string, operation_id: string): boolean {
  return (
    sql.get(
      'SELECT 1 FROM api_operations WHERE operation_id=? AND ticket_id=? ' +
        "AND json_extract(receipt_json,'$.decision')='send_back'",
      [operation_id, ticket_id],
    ) !== undefined
  );
}

/** The newest decision at the present Stage, and what became of its note. */
export function current_decision(sql: ReadSql, ticket: Ticket) {
  const decision = latest_decision(sql, ticket);
  return decision && { ...decision, delivery: note_delivery(sql, ticket, decision) };
}

/**
 * Null without a note, `read` once the agent read it, `unknown` when no attempt holds it, or the
 * state of the message that carries it.
 */
function note_delivery(sql: ReadSql, ticket: Ticket, decision: Decision): string | null {
  if (!has_note(decision)) return null;
  const row = sql.get<AttemptRow>(
    `SELECT ${ATTEMPT_COLUMNS} FROM ticket_step_attempts WHERE ticket_id=? AND EXISTS ` +
      "(SELECT 1 FROM json_each(decision_notes) WHERE json_extract(value,'$.operation_id')=?) " +
      'ORDER BY attempt_id DESC LIMIT 1',
    [ticket.id, decision.operation_id],
  );
  if (row === undefined) return 'unknown';
  const is_unread = unread_notes(sql, row.attempt_id).some(
    (note) => note.operation_id === decision.operation_id,
  );
  return is_unread ? opener_delivery(sql, row) : 'read';
}

/**
 * The decisions whose note the agent may not have read, oldest first. A command stage passes an
 * approval's note on, so two can wait. The newest decision counts even if a release from before
 * 13 December 2026 closed the attempt that held its note.
 */
export function unread_decisions(sql: ReadSql, ticket: Ticket) {
  const row = open_row(sql, ticket.id);
  const unread = decisions_to_bring(sql, ticket).map((decision) => ({
    ...decision,
    delivery: opener_delivery(sql, row!),
    // Only a restart opens an errored step again. Any other step brings its note after a turn.
    comes_after_turn: row!.state !== 'errored',
  }));
  const latest = current_decision(sql, ticket);
  if (
    latest !== null &&
    latest.delivery !== null &&
    latest.delivery !== 'read' &&
    !unread.some((decision) => decision.operation_id === latest.operation_id)
  )
    unread.push({ ...latest, delivery: latest.delivery, comes_after_turn: false });
  return unread;
}

function unread_notes(sql: ReadSql, attempt_id: number): DecisionNote[] {
  return notes_of(sql, attempt_id).filter((note) => !note.received);
}

/** The unread decisions with a note that the open attempt's opener brings, oldest first. */
export function decisions_to_bring(sql: ReadSql, ticket: Ticket): Decision[] {
  return ticket.step_attempt === null
    ? []
    : unread_notes(sql, ticket.step_attempt.attempt_id)
        .map((note) => read_decision(sql, ticket, note.operation_id))
        .filter(has_note);
}

export function has_unread_notes(sql: ReadSql, attempt_id: number): boolean {
  return unread_notes(sql, attempt_id).length > 0;
}

/** The agent read the opener, so its notes do not travel again. */
function notes_read(tx: TransactionSql, attempt_id: number): void {
  if (!has_unread_notes(tx, attempt_id)) return;
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify(notes_of(tx, attempt_id).map((note) => ({ ...note, received: true }))),
    attempt_id,
  ]);
}

/**
 * A turn completed while the attempt held unread notes. The agent read an opener that a turn took.
 * An opener that a Stop left without proof, or that was dropped, does not come again by itself, so
 * the step opens again with its notes.
 */
export function settle_notes_after_turn(tx: TransactionSql, attempt_id: number, now: number): void {
  const row = attempt_row(tx, attempt_id);
  if (row === undefined || !has_unread_notes(tx, attempt_id)) return;
  // The turn can end just before home has the opener. Then that message is still to come.
  const state = opener_message_state(tx, row);
  if (state === 'delivered') notes_read(tx, attempt_id);
  else if (state === 'uncertain' || state === 'refused' || state === 'discarded')
    open_next_attempt(tx, row.ticket_id, now);
}

/** A proposal counts only after its agent read every note, so none of them travels again. */
export function all_notes_read(tx: TransactionSql, ticket_id: string): void {
  for (const { attempt_id } of tx.all<{ attempt_id: number }>(
    "SELECT attempt_id FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]'",
    [ticket_id],
  ))
    notes_read(tx, Number(attempt_id));
}

/** A decision's note goes on the attempt it opened, the Ticket's open attempt. */
export function add_decision_note(tx: TransactionSql, ticket_id: string, note: DecisionNote): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined) return;
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify([...notes_of(tx, row.attempt_id), note]),
    row.attempt_id,
  ]);
}

/** The notes an attempt's opener carries. */
export function decision_notes(sql: ReadSql, attempt_id: number): DecisionNote[] {
  return notes_of(sql, attempt_id);
}

/** When the User made the latest decision that this Ticket's opener still has to bring. */
export function user_decision_to_deliver_at(sql: ReadSql, ticket: Ticket): number | null {
  if (ticket.step_attempt === null) return null;
  return (
    sql.get<{ decided_at: number | null }>(
      'SELECT MAX(o.created_at) AS decided_at FROM ticket_step_attempts a,json_each(a.decision_notes) n ' +
        "JOIN api_operations o ON o.operation_id=json_extract(n.value,'$.operation_id') AND o.ticket_id=a.ticket_id " +
        "WHERE a.attempt_id=? AND o.actor_kind='owner' AND json_extract(n.value,'$.received') IS NULL",
      [ticket.step_attempt.attempt_id],
    )?.decided_at ?? null
  );
}

/**
 * The notes the next attempt must carry: those that the agent may not have read, from the latest
 * attempt that holds notes. Moving them clears the source, so they travel once.
 */
function take_unread_notes(tx: TransactionSql, ticket_id: string): DecisionNote[] {
  const source = tx.get<{ attempt_id: number }>(
    "SELECT attempt_id FROM ticket_step_attempts WHERE ticket_id=? AND decision_notes!='[]' ORDER BY attempt_id DESC LIMIT 1",
    [ticket_id],
  );
  if (source === undefined) return [];
  const notes = notes_of(tx, source.attempt_id);
  const unread = notes.filter((note) => !note.received);
  if (unread.length === 0) return [];
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify(notes.filter((note) => note.received)),
    source.attempt_id,
  ]);
  return unread;
}

/**
 * Close the open attempt and open a queued one when the Ticket has stage work due: its stage is
 * not terminal and no proposal waits for review. Stage entry, send back, restart and move use it.
 * The new attempt carries the notes that the agent may not have read.
 */
export function open_next_attempt(
  tx: TransactionSql,
  ticket_id: string,
  now: number,
  options: {
    opener_not_delivered?: boolean;
    /** The new attempt resumes cut-off work: its place in a row of resumes, and why. */
    resume?: { count: number; reason: string };
    /** The Ticket's Worker asked to rerun its command, so it also hears if that run fails. */
    rerun_by_worker?: boolean;
  } = {},
): number | undefined {
  const previous = open_row(tx, ticket_id);
  // A resume whose opener never arrived is still a resume: the next opener keeps its warning,
  // and the cap keeps its count.
  const resume =
    options.resume ??
    (options.opener_not_delivered && previous !== undefined
      ? resume_of(tx, previous.attempt_id)
      : undefined);
  close_open_attempt(tx, ticket_id, now);
  const facts = ticket_facts(tx, ticket_id);
  if (facts === undefined || facts.stage_is_terminal || facts.has_pending_proposal) return;
  const carried = take_unread_notes(tx, ticket_id);
  const attempt_id = insert_attempt(tx, ticket_id, facts.stage, 'queued', now);
  // A resume, a move or a start that did not arrive is still the run that the Worker asked for.
  if (
    options.rerun_by_worker ??
    (previous?.stage === facts.stage && previous.rerun_by_worker === 1)
  )
    tx.run('UPDATE ticket_step_attempts SET rerun_by_worker=1 WHERE attempt_id=?', [attempt_id]);
  if (resume !== undefined)
    tx.run('UPDATE ticket_step_attempts SET resume_count=?,resume_reason=? WHERE attempt_id=?', [
      resume.count,
      resume.reason,
      attempt_id,
    ]);
  if (resume !== undefined && options.opener_not_delivered && previous !== undefined)
    replace_resume_attempt(tx, previous.attempt_id, attempt_id);
  if (carried.length)
    tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
      JSON.stringify(carried),
      attempt_id,
    ]);
  touch(tx, ticket_id, now);
  return attempt_id;
}

/**
 * The open attempt errored with notes its opener may not have delivered. The Ticket shows each
 * one, and a restart carries them to the next attempt.
 */
export function unresolved_notes(
  sql: ReadSql,
  ticket_id: string,
): { decision_id: string; status: string; message: string }[] {
  const row = open_row(sql, ticket_id);
  // A failed command shows its own reason. Its notes go to the next run.
  if (row === undefined || row.state !== 'errored' || is_command_attempt(sql, row)) return [];
  const notes = notes_of(sql, row.attempt_id);
  if (opener_delivered(sql, row, notes)) return [];
  const fate = opener_delivery(sql, row);
  const status = ['refused', 'discarded'].includes(fate) ? fate : 'uncertain';
  return notes
    .filter((note) => !note.received)
    .map((note) => ({
      decision_id: note.operation_id,
      status,
      message: note.text,
    }));
}

export function is_step_opener(sql: ReadSql, sender_message_id: string | null): boolean {
  return (
    sql.get('SELECT 1 FROM ticket_step_attempts WHERE opener_message_id=?', [sender_message_id]) !==
    undefined
  );
}

/** The open attempt holds notes that have not reached the agent. */
export function has_undelivered_notes(sql: ReadSql, ticket_id: string): boolean {
  const row = open_row(sql, ticket_id);
  return row !== undefined && !opener_delivered(sql, row, notes_of(sql, row.attempt_id));
}

/**
 * Take the queued attempt for its opener: it becomes active and records the opener it will send.
 * Returns null when no attempt is queued or the caller's readiness check refuses.
 */
export function start_queued_attempt(
  tx: TransactionSql,
  ticket_id: string,
  now: number,
): { readonly attempt_id: number; readonly opener_message_id: string } | null {
  const row = open_row(tx, ticket_id);
  if (row === undefined || row.state !== 'queued') return null;
  const opener_message_id = worker_step_message_id_for_attempt(ticket_id, row.attempt_id);
  tx.run(
    "UPDATE ticket_step_attempts SET state='active',opener_message_id=?,opener_dispatch='prepared',updated_at=? WHERE attempt_id=?",
    [opener_message_id, now, row.attempt_id],
  );
  touch(tx, ticket_id, now);
  return { attempt_id: Number(row.attempt_id), opener_message_id };
}

/**
 * The opener was handed to delivery. A restart before this point means it was never sent.
 */
export function opener_dispatched(
  tx: TransactionSql,
  attempt_id: number,
  /** The change list of `apply()` carries the time. The writer itself reads none. */
  _now: number,
): void {
  tx.run(
    "UPDATE ticket_step_attempts SET opener_dispatch='dispatch_started' WHERE attempt_id=? AND opener_dispatch='prepared'",
    [attempt_id],
  );
}

export function is_paired_stage(tx: ReadSql, ticket_id: string): boolean {
  return ticket_facts(tx, ticket_id)?.ownership_mode === 'user';
}

function is_command_stage(tx: ReadSql, row: AttemptRow): boolean {
  return ticket_facts(tx, row.ticket_id)?.ownership_mode === 'command';
}

/** The open attempt, when it is still the one named. */
function holds(tx: ReadSql, attempt_id: number, state: StepAttemptState): AttemptRow | null {
  const row = attempt_row(tx, attempt_id);
  return row !== undefined && row.state === state ? row : null;
}

/** The conversation answered the attempt's opener. */
export function settle_opener(
  tx: TransactionSql,
  attempt_id: number,
  outcome: StepOpenerOutcome,
  now: number,
): void {
  const any = attempt_row(tx, attempt_id);
  if (any === undefined) return;
  if (outcome.kind === 'delivered' && any.opener_dispatch === 'dispatch_started')
    notes_read(tx, attempt_id);
  const row = holds(tx, attempt_id, 'active');
  if (row === null || (row.turn_number !== null && row.opener_dispatch === null)) return;
  // The conversation holds the opener behind a turn. It is still the step's to drop or send again.
  if (outcome.kind === 'accepted') return;
  const paired = is_paired_stage(tx, row.ticket_id);
  if (outcome.kind === 'delivered' || outcome.kind === 'joined') {
    if (paired) {
      set_state(tx, row, 'waiting', now);
      touch(tx, row.ticket_id, now);
    }
    return;
  }
  if (outcome.kind === 'uncertain') return fail(tx, row, 'delivery uncertain', now);
  // Somebody stopped the opener, so the step waits, as after a Stop of its turn.
  if (outcome.kind === 'refused' && outcome.reason === 'stopped_before_delivery') {
    set_state(tx, row, 'waiting', now);
    touch(tx, row.ticket_id, now);
    return;
  }
  if (outcome.kind === 'refused' && !paired && START_FAILURES.has(outcome.reason ?? ''))
    return fail(tx, row, start_failure(tx, row, outcome.reason!), now);
  // Cut-off work that the conversation will not take back needs a person, not another opener.
  if (outcome.kind === 'refused' && resume_count(tx, attempt_id) > 0) {
    const base = `the resume opener was refused (${outcome.reason ?? 'no reason given'})`;
    const known = read_safe_backend_failure(
      read_opener_failure_detail(tx, row, 'prompt_delivery_refused'),
    );
    return fail(tx, row, known === null ? base : `${base}: ${known.sentence}`, now);
  }
  open_next_attempt(tx, row.ticket_id, now, { opener_not_delivered: true });
}

function read_opener_failure_detail(
  sql: ReadSql,
  row: Pick<AttemptRow, 'ticket_id' | 'opener_message_id'>,
  kind: 'prompt_delivery_refused' | 'prompt_delivery_uncertain',
): string | null {
  if (row.opener_message_id === null) return null;
  const field = kind === 'prompt_delivery_refused' ? '$.refusal_detail' : '$.failure_detail';
  const event = sql.get<{ detail: string | null }>(
    `SELECT json_extract(e.payload,'${field}') AS detail ` +
      'FROM tickets t JOIN conversation_events e ON e.conversation_id=t.conversation_id ' +
      'WHERE t.id=? AND e.kind=? ' +
      "AND json_extract(e.payload,'$.sender_message_id')=? ORDER BY e.sequence DESC LIMIT 1",
    [row.ticket_id, kind, row.opener_message_id],
  );
  return event?.detail ?? null;
}

function read_known_failure(sql: ReadSql, ticket_id: string, detail: string) {
  const { machine_id } = sql.get<{ machine_id: string }>(
    'SELECT machine_id FROM tickets WHERE id=?',
    [ticket_id],
  )!;
  return (
    read_safe_backend_failure(detail) ??
    read_start_failure(detail, read_machine(sql, machine_id).name)
  );
}
/**
 * Only a recognized sentence leaves the conversation. The Ticket and its alert reach more readers,
 * and an agent's own text can hold private words.
 */
export function recognized_failure_sentence(
  sql: ReadSql,
  ticket_id: string,
  detail: string | null | undefined,
): string | null {
  return detail ? (read_known_failure(sql, ticket_id, detail)?.sentence ?? null) : null;
}
function start_failure(sql: ReadSql, row: AttemptRow, reason: string): string {
  const code = `could not start (${reason})`;
  if (reason !== 'backend_did_not_start') return code;
  const detail = read_opener_failure_detail(sql, row, 'prompt_delivery_refused');
  if (detail === null) return code;
  const known = read_known_failure(sql, row.ticket_id, detail);
  return known === null ? code : `could not start (${known.cause}): ${known.sentence}`;
}

/** The opener was never handed to the conversation. The step is due again. */
export function opener_not_sent(tx: TransactionSql, attempt_id: number, now: number): void {
  const row = holds(tx, attempt_id, 'active');
  if (row === null || row.turn_number !== null) return;
  if (resume_count(tx, attempt_id) > 0 && resume_delivery_pending(tx, attempt_id)) return;
  open_next_attempt(tx, row.ticket_id, now, { opener_not_delivered: true });
}

/** The attempt errors. Its supervisor hears of it once, through the error alert the rule set derives. */
function fail(tx: TransactionSql, row: AttemptRow, reason: string, now: number): void {
  set_state(tx, row, 'errored', now, reason);
  touch(tx, row.ticket_id, now);
}

/**
 * The step failed: a restart that could not finish, or a test's setup. Changes nothing unless the
 * Ticket still holds the expected attempt. With no open attempt, an errored one opens, so nothing
 * starts until someone restarts the Worker.
 */
export function fail_attempt(
  tx: TransactionSql,
  ticket_id: string,
  expected: ExpectedAttempt,
  reason: string,
  now: number,
): void {
  const row = open_row(tx, ticket_id);
  if (expected.attempt_id === null) {
    if (row !== undefined) return;
    const facts = ticket_facts(tx, ticket_id);
    if (facts === undefined) return;
    insert_attempt(tx, ticket_id, facts.stage, 'errored', now, reason);
    touch(tx, ticket_id, now);
    return;
  }
  if (row === undefined || row.attempt_id !== expected.attempt_id || row.state !== expected.state)
    return;
  fail(tx, row, reason, now);
}

/** The attempt the Ticket holds now, as a guarded event expects it. */
export function expected_open_attempt(sql: ReadSql, ticket_id: string): ExpectedAttempt {
  const row = open_row(sql, ticket_id);
  return row === undefined
    ? { attempt_id: null, state: null }
    : { attempt_id: Number(row.attempt_id), state: row.state as StepAttempt['state'] };
}

/**
 * A work move ends the attempt that it moved, active or waiting: the move stops the old turn, and
 * a stop leaves the attempt waiting. The step starts again on the new machine.
 */
export function release_for_move(
  tx: TransactionSql,
  ticket_id: string,
  attempt_id: number,
  now: number,
): void {
  const row = open_row(tx, ticket_id);
  if (row === undefined || row.attempt_id !== attempt_id) return;
  if (row.state !== 'active' && row.state !== 'waiting') return;
  open_next_attempt(tx, ticket_id, now);
}

/**
 * A turn started in the Ticket's conversation while this attempt is open on a Worker-owned stage:
 * the opener's own turn, or a later one, such as a person's message to a Worker that waits. The
 * attempt is active and follows that turn. A queued or errored attempt is not the turn's.
 */
export function attempt_started(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  now: number,
): void {
  const row = attempt_row(tx, attempt_id);
  if (row === undefined || (row.state !== 'active' && row.state !== 'waiting')) return;
  if (row.state === 'active' && row.turn_number === turn_number) return;
  // A Paired stage's attempt waits once its opener ran. Its turns are the conversation's. A
  // command stage's attempt follows its run, so a person's talk with the Worker never moves it.
  if (is_paired_stage(tx, row.ticket_id) || is_command_stage(tx, row)) return;
  tx.run(
    "UPDATE ticket_step_attempts SET state='active',turn_number=?,updated_at=? WHERE attempt_id=?",
    [turn_number, now, attempt_id],
  );
  touch(tx, row.ticket_id, now);
}

/** The attempt is active and follows this turn. */
function following(tx: ReadSql, attempt_id: number, turn_number: number): AttemptRow | null {
  const row = holds(tx, attempt_id, 'active');
  return row !== null && row.turn_number === turn_number ? row : null;
}

/**
 * The turn the attempt follows ended without a proposal. That is not an error: the Worker can
 * have good reasons to stop (incident #34). The attempt waits, and a later turn takes it up again.
 */
export function attempt_waiting(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  set_state(tx, row, 'waiting', now);
  touch(tx, row.ticket_id, now);
}

/** The turn the attempt follows failed. The attempt errors, and its supervisor hears of it once. */
export function attempt_failed(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  reason: string,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  fail(tx, row, reason, now);
}

/**
 * The conversation compacted its working context during the turn the attempt follows. The rule
 * set derives one memory notice from it, so the Worker hears what it lost.
 */
export function conversation_compacted(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  sequence: number,
  now: number,
): void {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  tx.run('UPDATE ticket_step_attempts SET compacted_through_sequence=? WHERE attempt_id=?', [
    sequence,
    attempt_id,
  ]);
  touch(tx, row.ticket_id, now);
}

/** Resumes in a row for one step, after which an interruption errors the attempt instead. */
export const MAX_RESUMES_IN_A_ROW = 2;

/**
 * The turn the attempt follows was cut off: a deploy, a crash, or a lost process. The one recovery
 * rule: the attempt closes, and a resume attempt queues for the same stage, carrying the notes
 * that the agent may not have read. Its opener tells the Worker that the last turn was cut
 * off. After two resumes in a row the attempt errors with the reason instead, and its supervisor
 * hears of it once. A Ticket that reached Done or parked a proposal has no open attempt, so the
 * report finds nothing to resume.
 */
export function attempt_interrupted(
  tx: TransactionSql,
  attempt_id: number,
  turn_number: number,
  reason: string,
  now: number,
): number | undefined {
  const row = following(tx, attempt_id, turn_number);
  if (row === null) return;
  return interrupt(tx, row, reason, now);
}

function interrupt(
  tx: TransactionSql,
  row: AttemptRow,
  reason: string,
  now: number,
): number | undefined {
  const resumes = resume_count(tx, row.attempt_id);
  if (resumes >= MAX_RESUMES_IN_A_ROW) {
    fail(
      tx,
      row,
      `the step was cut off ${resumes + 1} times in a row, the last time because ${reason}`,
      now,
    );
    return;
  }
  return open_next_attempt(tx, row.ticket_id, now, {
    resume: { count: resumes + 1, reason },
  });
}

/**
 * A command attempt is active from its start until its run's result arrives. It has no turn, so
 * the result names the attempt alone. A result for an attempt that moved on finds nothing.
 */
function running_command_attempt(sql: ReadSql, attempt_id: number): AttemptRow | null {
  const row = holds(sql, attempt_id, 'active');
  return row !== null && is_command_stage(sql, row) ? row : null;
}

/** The attempt is a command stage's, and its run has not reported yet. */
export function is_running_command_attempt(sql: ReadSql, attempt_id: number): boolean {
  return running_command_attempt(sql, attempt_id) !== null;
}

/** The command failed. The attempt errors. Its supervisor hears of it once, and so does a Worker
 *  that asked for this run. */
export function command_failed(
  tx: TransactionSql,
  attempt_id: number,
  reason: string,
  now: number,
): void {
  const row = running_command_attempt(tx, attempt_id);
  if (row !== null) fail(tx, row, reason, now);
}

/** A command that is safe to rerun lost its process. The core's one recovery rule resumes it. */
export function command_interrupted(
  tx: TransactionSql,
  attempt_id: number,
  reason: string,
  now: number,
): void {
  const row = running_command_attempt(tx, attempt_id);
  if (row !== null) interrupt(tx, row, reason, now);
}

/**
 * The run's output becomes the proposal, which proves that the command had the send back's note.
 * No other end of a run proves it. An approval's note is for the next agent, so it stays unread
 * here and moves on to that agent's opener.
 */
export function command_received_send_back(tx: TransactionSql, attempt_id: number): void {
  const row = running_command_attempt(tx, attempt_id);
  if (row === null) return;
  const notes = notes_of(tx, attempt_id).map((note) =>
    is_send_back(tx, row.ticket_id, note.operation_id) ? { ...note, received: true } : note,
  );
  tx.run('UPDATE ticket_step_attempts SET decision_notes=? WHERE attempt_id=?', [
    JSON.stringify(notes),
    attempt_id,
  ]);
}

/** The attempt was opened for a command stage. Its opener is the run, not a message. */
function is_command_attempt(sql: ReadSql, row: AttemptRow): boolean {
  return (
    sql.get(
      "SELECT 1 FROM tickets t, json_each(t.workflow_json,'$.stages') s WHERE t.id=? AND json_extract(s.value,'$.id')=? AND json_extract(s.value,'$.ownership_mode')='command'",
      [row.ticket_id, row.stage],
    ) !== undefined
  );
}

/** Whether the captured attempt can take up a new turn in its original Worker conversation. */
export function read_resume_attempt(
  sql: ReadSql,
  attempt_id: number,
  conversation_id: string,
  at_admission = false,
): AttemptRow | null {
  const row = attempt_row(sql, attempt_id);
  if (!row || (row.state !== 'queued' && row.state !== 'active') || row.turn_number !== null)
    return null;
  const facts = ticket_facts(sql, row.ticket_id);
  if (
    !facts ||
    facts.stage !== row.stage ||
    facts.stage_is_terminal ||
    facts.has_pending_proposal ||
    (facts.ownership_mode !== 'worker' && facts.ownership_mode !== 'paired') ||
    facts.conversation_id !== conversation_id ||
    !sql.get(
      'SELECT 1 FROM tickets t JOIN conversations c ON c.conversation_id=t.conversation_id ' +
        'WHERE t.id=? AND t.machine_id=c.machine_id AND (?=0 OR t.is_backlogged=0)',
      [row.ticket_id, Number(at_admission)],
    ) ||
    (at_admission && is_blocked(sql, row.ticket_id))
  )
    return null;
  return row;
}

/** The backend settled an ordinary delivery that carried the captured attempt's recovery notice. */
export function settle_resume_attempt(
  tx: TransactionSql,
  attempt_id: number,
  conversation_id: string,
  turn_number: number,
  error_reason: string | null,
  now: number,
): boolean {
  const row = read_resume_attempt(tx, attempt_id, conversation_id);
  if (row === null) return false;
  if (error_reason !== null) fail(tx, row, error_reason, now);
  else {
    tx.run(
      "UPDATE ticket_step_attempts SET state='active',turn_number=?,opener_dispatch=NULL,updated_at=? WHERE attempt_id=?",
      [turn_number, now, attempt_id],
    );
    touch(tx, row.ticket_id, now);
  }
  return true;
}

function resume_count(sql: ReadSql, attempt_id: number): number {
  return Number(
    sql.get<{ resume_count: number }>(
      'SELECT resume_count FROM ticket_step_attempts WHERE attempt_id=?',
      [attempt_id],
    )?.resume_count ?? 0,
  );
}

function resume_of(
  sql: ReadSql,
  attempt_id: number,
): { count: number; reason: string } | undefined {
  const row = sql.get<{ resume_count: number; resume_reason: string | null }>(
    'SELECT resume_count,resume_reason FROM ticket_step_attempts WHERE attempt_id=?',
    [attempt_id],
  );
  return row !== undefined && row.resume_count > 0 && row.resume_reason !== null
    ? { count: Number(row.resume_count), reason: row.resume_reason }
    : undefined;
}

/** Why the attempt's opener resumes cut-off work, or null for an ordinary step. */
export function resume_reason(sql: ReadSql, attempt_id: number): string | null {
  return (
    sql.get<{ resume_reason: string | null }>(
      'SELECT resume_reason FROM ticket_step_attempts WHERE attempt_id=?',
      [attempt_id],
    )?.resume_reason ?? null
  );
}

/** Reaching Done ends the step: the attempt closes, and its notes with it. */
export function end_for_done(tx: TransactionSql, ticket_id: string, now: number): void {
  close_open_attempt(tx, ticket_id, now);
}

/** Read a ledger state as an opener outcome. Unsettled states are not outcomes yet. */
export function opener_outcome_from_ledger(
  state: string,
  reason: string | null,
): StepOpenerOutcome | null {
  switch (state) {
    case 'delivered':
    case 'joined':
      return { kind: state };
    case 'refused':
      return { kind: 'refused', reason };
    case 'discarded':
      return { kind: 'discarded', reason };
    case 'uncertain':
      return { kind: 'uncertain' };
    default:
      return null;
  }
}

/**
 * Openers prepared before a crash that never reached delivery: their steps are due again.
 * Returns the Tickets whose openers it released.
 */
export function release_unsent_openers(tx: TransactionSql, now: number): string[] {
  const rows = tx.all<{ attempt_id: number; ticket_id: string }>(
    "SELECT attempt_id,ticket_id FROM ticket_step_attempts WHERE state='active' AND opener_dispatch='prepared' ORDER BY attempt_id",
  );
  for (const row of rows) {
    record_changed_ticket(row.ticket_id);
    opener_not_sent(tx, Number(row.attempt_id), now);
  }
  return rows.map((row) => row.ticket_id);
}
