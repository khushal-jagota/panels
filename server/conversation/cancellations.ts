import { randomUUID } from 'node:crypto';
import type { Principal } from '../core/contracts.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import type { TurnToken } from './backends/contracts.ts';

export type CancellationReason =
  | 'explicit_interrupt'
  | 'send_now'
  | 'held_prompt_promotion'
  | 'explicit_kill'
  | 'worker_restart'
  | 'conversation_reset'
  | 'ticket_deleted'
  | 'manager_archived'
  | 'manager_deleted'
  | 'work_moved'
  | 'account_removed'
  | 'ticket_sent_back'
  | 'ticket_completed'
  | 'ticket_step_stopped'
  | 'review_ended'
  | 'conversation_start_cleanup'
  | 'conversation_save_failure'
  | 'failed_cancel_cleanup'
  | 'home_shutdown'
  | 'home_startup_cleanup';

export interface CancellationOrigin {
  readonly reason: CancellationReason;
  readonly principal?: Principal | null;
  readonly subsystem?: 'conversation_runtime' | 'worker_mover' | 'home_lifecycle' | 'executor';
}

export type CancellationOutcome = 'succeeded' | 'failed' | 'uncertain';
export type CancellationOperation = 'cancel' | 'stop' | 'withdraw' | 'detach';

export interface ExecutorCancellation {
  readonly command_id: string;
  readonly turn: TurnToken;
}

export interface CancellationAttempt {
  readonly id: string;
  readonly command: ExecutorCancellation | undefined;
}

export function record_cancellation(
  database: Pick<Database, 'write'>,
  ...values: Tail<Parameters<typeof write_cancellation>>
): CancellationAttempt {
  return database.write((tx) => write_cancellation(tx, ...values), { changeSignal: 'silent' });
}
type Tail<T extends unknown[]> = T extends [unknown, ...infer Rest] ? Rest : never;

/** `saved` is the record of the same request, from before its agent was known. */
export function write_cancellation(
  tx: TransactionSql,
  turn: TurnToken,
  child: { child_id: string; executor_incarnation?: string } | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
  now: number,
  saved?: CancellationAttempt,
): CancellationAttempt {
  const id = saved?.id ?? randomUUID();
  const command =
    child?.executor_incarnation !== undefined && (operation === 'cancel' || operation === 'stop')
      ? { command_id: id, turn }
      : undefined;
  const principal = origin.principal?.kind === 'unidentified' ? null : origin.principal;
  tx.run(
    `INSERT INTO conversation_turn_cancellations
    (id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
     operation, principal_kind, principal_id, subsystem, reason, requested_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET child_id=excluded.child_id,
    executor_incarnation=excluded.executor_incarnation, command_id=excluded.command_id`,
    [
      id,
      turn.conversation_id,
      turn.turn_number,
      child?.child_id ?? null,
      child?.executor_incarnation ?? null,
      command?.command_id ?? null,
      operation,
      principal?.kind ?? null,
      principal?.id ?? null,
      origin.subsystem ?? null,
      origin.reason,
      now,
    ],
  );
  return { id, command };
}

/** Somebody asked to end this turn, also when nothing confirmed its end. */
export function turn_was_cancelled(sql: ReadSql, turn: TurnToken): boolean {
  return (
    sql.get(
      "SELECT 1 FROM conversation_turn_cancellations WHERE conversation_id=? AND turn_number=? AND operation='cancel' LIMIT 1",
      [turn.conversation_id, turn.turn_number],
    ) !== undefined
  );
}

export function finish_cancellation(
  database: Pick<Database, 'write'>,
  attempt: CancellationAttempt,
  outcome: CancellationOutcome,
  now: number,
): void {
  database.write((tx) => write_cancellation_outcome(tx, attempt, outcome, now), {
    changeSignal: 'silent',
  });
}
export function write_cancellation_outcome(
  tx: TransactionSql,
  attempt: CancellationAttempt,
  outcome: CancellationOutcome,
  now: number,
): void {
  tx.run(
    'UPDATE conversation_turn_cancellations SET outcome=?, finished_at_ms=? WHERE id=? AND outcome IS NULL',
    [outcome, now, attempt.id],
  );
}

/**
 * The last Stop, unless a later prompt started. The stop of a move holds no queue. A move goes on
 * only when it proved that stop. A machine that is gone proves nothing, but its work goes on elsewhere
 * by the wish of a person. The proof of the agent wins over a result that was saved before it came.
 */
export function last_stop(sql: ReadSql, conversation_id: string) {
  return (
    sql.get<{
      id: string;
      turn_number: number;
      child_id: string;
      executor_incarnation: string | null;
      outcome: CancellationOutcome | null;
    }>(
      `SELECT c.id,c.turn_number,c.child_id,c.executor_incarnation,
        CASE WHEN json_extract(e.outcome_json,'$.child_outcome.disposition')='succeeded'
          AND json_extract(e.outcome_json,'$.child_outcome.result.cancellation')='published'
          THEN 'succeeded' ELSE c.outcome END AS outcome
      FROM conversation_turn_cancellations c JOIN conversation_lifecycle_facts f
      ON f.conversation_id=c.conversation_id AND f.provider_identity=c.id AND f.operation='cancel'
      LEFT JOIN executor_commands e ON e.command_id=c.command_id
      WHERE c.conversation_id=? AND c.operation='cancel' AND c.reason IS NOT 'work_moved'
      AND NOT EXISTS (
        SELECT 1 FROM conversation_lifecycle_facts p WHERE p.conversation_id=c.conversation_id
        AND p.operation='prompt' AND p.status='started' AND p.turn_number>c.turn_number)
      ORDER BY c.turn_number DESC LIMIT 1`,
      [conversation_id],
    ) ?? null
  );
}
/** Every conversation whose last Stop can still hold its queue. `last_stop` decides for each one. */
export function conversations_with_unproven_stops(sql: ReadSql): string[] {
  return sql
    .all<{ conversation_id: string }>(
      "SELECT DISTINCT conversation_id FROM conversation_turn_cancellations WHERE operation='cancel' AND outcome IS NOT 'succeeded'",
    )
    .map((row) => row.conversation_id);
}

export function read_cancellations(
  sql: ReadSql,
  conversation_id: string,
  limit: number,
  offset: number,
) {
  return sql.all<{
    id: string;
    conversation_id: string;
    turn_number: number | null;
    child_id: string | null;
    executor_incarnation: string | null;
    command_id: string | null;
    operation: CancellationOperation;
    principal_kind: Principal['kind'] | null;
    principal_id: string | null;
    subsystem: CancellationOrigin['subsystem'] | null;
    reason: CancellationReason | null;
    requested_at_ms: number;
    finished_at_ms: number | null;
    outcome: CancellationOutcome | 'pending';
  }>(
    `WITH attempts AS (
      SELECT id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
        operation, principal_kind, principal_id, subsystem, reason, requested_at_ms, finished_at_ms, outcome
      FROM conversation_turn_cancellations WHERE conversation_id=?
      UNION ALL
      SELECT command_id, conversation_id, turn_number, child_id, executor_incarnation, command_id,
        'cancel', NULL, NULL, NULL, NULL, created_at_ms, NULL, NULL
      FROM executor_commands AS legacy
      WHERE conversation_id=? AND operation='cancel_running_turn'
        AND NOT EXISTS (SELECT 1 FROM conversation_turn_cancellations WHERE command_id=legacy.command_id)
    )
    SELECT a.id, a.conversation_id, a.turn_number, a.child_id, a.executor_incarnation, a.command_id,
      a.operation, a.principal_kind, a.principal_id, a.subsystem, a.reason, a.requested_at_ms,
      COALESCE(c.finished_at_ms, a.finished_at_ms) AS finished_at_ms,
      CASE
        WHEN c.state IN ('waiting', 'delivered') THEN 'pending'
        WHEN json_extract(c.outcome_json, '$.child_outcome.result.cancellation')='publication_failed' THEN 'failed'
        WHEN json_extract(c.outcome_json, '$.child_outcome.disposition')='succeeded' THEN 'succeeded'
        WHEN json_extract(c.outcome_json, '$.child_outcome.disposition')='refused' THEN 'failed'
        WHEN c.outcome_json IS NOT NULL THEN 'uncertain'
        ELSE COALESCE(a.outcome, 'uncertain')
      END AS outcome
    FROM attempts AS a
    LEFT JOIN executor_commands AS c ON c.command_id=a.command_id
      AND c.conversation_id=a.conversation_id AND c.executor_incarnation=a.executor_incarnation
      AND c.child_id=a.child_id AND c.turn_number IS a.turn_number
      AND c.operation=CASE a.operation WHEN 'cancel' THEN 'cancel_running_turn' ELSE a.operation END
    ORDER BY a.requested_at_ms DESC, a.id DESC LIMIT ? OFFSET ?`,
    [conversation_id, conversation_id, limit, offset],
  );
}
