/**
 * The agent runner's reports on a Ticket's turns. The conversation record calls this in every
 * write that changes a conversation's turn facts, including its startup reconciliation. For a
 * Ticket's conversation, the latest turn's state goes to the Ticket's open attempt through
 * `apply()`, stamped with that attempt. The writers ignore a report the attempt has moved past, so
 * a repeated or late report changes nothing.
 *
 * A turn belongs to the attempt only once the attempt's opener has reached the conversation. A
 * turn that started ahead of the opener, such as a person's message, leaves the attempt alone.
 * The opener's own turn, the live turn that takes it as a steer, and any later turn follow it.
 *
 * A new turn after a failed one takes the errored attempt up again, so the error ends.
 *
 * A completed turn proves that the agent read the opener that a turn took. If a Stop left no such
 * proof, the step opens again after that turn.
 *
 * A compaction of the working context during the attempt's turn is `conversation_compacted`.
 *
 * A turn that failed because its tool dropped the model leaves the attempt waiting when the same
 * write holds the prompt that continues it on a newer model. A turn that failed without a sign-in
 * of the home also leaves it waiting, because the agent goes on after the new sign-in.
 *
 * A turn that ends `interrupted` or `unavailable` after a stop that someone asked for leaves the
 * attempt waiting, as a turn that ended without a proposal does. A turn cut off any other way,
 * or proven stopped when the server starts (`unavailable`), is an interruption: the core's
 * recovery rule decides.
 *
 * The record knows turns, not Tickets: the server injects this function when it composes the
 * record, so conversation code never imports Ticket code.
 */
import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { LifecycleFact, LifecycleTransition } from '../conversation/record/lifecycle.ts';
import { model_notice_is_held } from '../conversation/record/data/model_notice.ts';
import { sign_in_failure } from '../conversation/record/data/sign_in_failure.ts';
import { PROMPT_OUTCOMES } from '../conversation/record/data/sender.ts';
import { has_unread_notes, is_paired_stage } from './data/step_attempts.ts';
import { apply } from './core/apply.ts';
import { record_resume_attempt } from '../conversation/deploy_interruptions/resume_attempt.ts';

interface OpenAttempt {
  readonly ticket_id: string;
  readonly attempt_id: number;
  readonly state: 'active' | 'waiting' | 'errored';
  readonly turn_number: number | null;
  readonly opener_message_id: string | null;
}

function opener_reached(
  tx: TransactionSql,
  conversation_id: string,
  attempt: OpenAttempt,
): boolean {
  return (
    attempt.opener_message_id !== null &&
    !is_paired_stage(tx, attempt.ticket_id) &&
    tx.get(
      `SELECT 1 FROM conversation_events WHERE conversation_id=? AND ${PROMPT_OUTCOMES} AND kind='prompt' AND json_extract(payload,'$.sender_message_id')=?`,
      [conversation_id, attempt.opener_message_id],
    ) !== undefined
  );
}

function stop_was_asked(tx: TransactionSql, conversation_id: string, turn_number: number): boolean {
  return (
    tx.get(
      "SELECT 1 FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='attempt' AND operation='cancel' AND turn_number=? LIMIT 1",
      [conversation_id, turn_number],
    ) !== undefined
  );
}

function archive_ended(tx: TransactionSql, conversation_id: string, turn_number: number): boolean {
  return (
    tx.get(
      "SELECT 1 FROM conversation_turn_cancellations WHERE conversation_id=? AND turn_number=? AND reason='manager_archived' LIMIT 1",
      [conversation_id, turn_number],
    ) !== undefined
  );
}

function compacted_in(tx: TransactionSql, transition: LifecycleTransition): number | null {
  const sequence = tx.get<{ sequence: number }>(
    'SELECT working_turn_compacted_through_sequence AS sequence FROM conversations WHERE conversation_id=?',
    [transition.conversation_id],
  )?.sequence;
  return sequence !== undefined && transition.receipt_sequences.includes(Number(sequence))
    ? Number(sequence)
    : null;
}

export function continues_on_newer_model(tx: TransactionSql, conversation_id: string): boolean {
  return Boolean(
    tx.get<{ held: number }>(`SELECT ${model_notice_is_held('?')} AS held`, [conversation_id])!
      .held,
  );
}

export function last_turn_error(tx: ReadSql, conversation_id: string): string {
  const row = tx.get<{ summary: string | null }>(
    "SELECT json_extract(payload,'$.error_summary') AS summary FROM conversation_events WHERE conversation_id=? AND kind='turn_ended' ORDER BY sequence DESC LIMIT 1",
    [conversation_id],
  );
  return row?.summary ?? 'no reason given';
}

export function report_ticket_turns(
  tx: TransactionSql,
  transition: LifecycleTransition,
  now: number,
): void {
  // Every save calls this, so it reads one turn and never the conversation's whole history.
  const turn = tx.get<Pick<LifecycleFact, 'turn_number' | 'status'>>(
    "SELECT turn_number,status FROM conversation_lifecycle_facts INDEXED BY navigation_lifecycle_latest_turn WHERE conversation_id=? AND kind='turn' ORDER BY turn_number DESC,identity DESC LIMIT 1",
    [transition.conversation_id],
  );
  const steer =
    turn === undefined
      ? tx.get<Pick<LifecycleFact, 'turn_number'>>(
          "SELECT turn_number FROM conversation_lifecycle_facts WHERE conversation_id=? AND kind='attempt' AND operation='steer' AND status='injected' ORDER BY identity LIMIT 1",
          [transition.conversation_id],
        )
      : undefined;
  if (turn === undefined && steer === undefined) return;
  // Match ticket_step_attempts_open before selecting the states that accept reports.
  const attempt = tx.get<OpenAttempt>(
    'SELECT a.ticket_id,a.attempt_id,a.state,a.turn_number,a.opener_message_id FROM tickets t JOIN ticket_step_attempts a ' +
      "ON a.ticket_id=t.id AND a.state!='closed' AND a.state IN ('active','waiting','errored') WHERE t.conversation_id=?",
    [transition.conversation_id],
  );
  if (attempt === undefined) return;
  // An errored attempt takes only a new turn of the conversation that has its opener.
  if (
    attempt.state === 'errored' &&
    (turn?.status !== 'running' ||
      attempt.turn_number === turn.turn_number ||
      (attempt.opener_message_id !== null &&
        !opener_reached(tx, transition.conversation_id, attempt)))
  )
    return;
  const attempt_id = Number(attempt.attempt_id);
  if (turn === undefined) {
    if (
      steer &&
      attempt.turn_number === null &&
      opener_reached(tx, transition.conversation_id, attempt)
    )
      apply(tx, 'attempt_started', attempt_id, steer.turn_number, now);
    return;
  }
  const follows = attempt.state === 'active' && attempt.turn_number === turn.turn_number;
  switch (turn.status) {
    case 'running': {
      if (!follows) {
        if (attempt.turn_number !== null || opener_reached(tx, transition.conversation_id, attempt))
          apply(tx, 'attempt_started', attempt_id, turn.turn_number, now);
        return;
      }
      const sequence = compacted_in(tx, transition);
      if (sequence !== null)
        apply(tx, 'conversation_compacted', attempt_id, turn.turn_number, sequence, now);
      return;
    }
    case 'completed':
      if (has_unread_notes(tx, attempt_id)) apply(tx, 'notes_after_turn', attempt_id, now);
      if (follows) apply(tx, 'attempt_waiting', attempt_id, turn.turn_number, now);
      return;
    case 'failed':
      if (!follows) return;
      // The next turn does this turn's work, on a newer model or after a new sign-in at the home.
      if (
        continues_on_newer_model(tx, transition.conversation_id) ||
        sign_in_failure(tx, transition.conversation_id) !== null
      )
        apply(tx, 'attempt_waiting', attempt_id, turn.turn_number, now);
      else
        apply(
          tx,
          'attempt_failed',
          attempt_id,
          turn.turn_number,
          `the turn failed: ${last_turn_error(tx, transition.conversation_id)}`,
          now,
        );
      return;
    case 'interrupted':
    case 'unavailable': {
      if (!follows) return;
      if (stop_was_asked(tx, transition.conversation_id, turn.turn_number))
        apply(tx, 'attempt_waiting', attempt_id, turn.turn_number, now);
      else {
        const archived =
          turn.status === 'interrupted' &&
          archive_ended(tx, transition.conversation_id, turn.turn_number);
        const resume_attempt_id = apply(
          tx,
          'attempt_interrupted',
          attempt_id,
          turn.turn_number,
          archived
            ? 'its Manager was archived, and the Worker with it'
            : turn.status === 'interrupted'
              ? 'the Worker stopped before the turn ended'
              : 'Regular Staff restarted while the turn ran',
          now,
          // An archive is no fault of the step, so it does not count to the limit of resumes.
          { in_a_row: !archived },
        );
        if (resume_attempt_id !== undefined)
          record_resume_attempt(
            tx,
            transition.conversation_id,
            turn.turn_number,
            resume_attempt_id,
          );
      }
      return;
    }
    default:
      return;
  }
}
