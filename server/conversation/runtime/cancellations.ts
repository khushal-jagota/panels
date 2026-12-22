import { SystemNoticeEventPayload } from '../events.ts';
import type { BackendChild, CancellationResult, TurnToken } from '../backends/contracts.ts';
import { record_cancellation, finish_cancellation } from '../cancellations.ts';
import type {
  CancellationAttempt,
  CancellationOrigin,
  CancellationOperation,
  CancellationOutcome,
} from '../cancellations.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { own_settlement, type ConversationState } from './state.ts';

export function begin_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
): Promise<CancellationAttempt> {
  return host.persist(state, () => write_cancellation(host, turn, child, operation, origin));
}

function write_cancellation(
  host: SqliteProcessConversationSystem,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
): CancellationAttempt {
  return record_cancellation(
    host.options.store.start_admission_database,
    turn,
    child?.reference ?? null,
    operation,
    origin,
    Math.floor(host.unix_time_now() * 1000),
  );
}

/** Shutdown and save-failure cleanup still own the process if SQLite cannot take writes. */
export function begin_cleanup_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
  origin: CancellationOrigin,
): CancellationAttempt | undefined {
  const turn = state.running_turn?.token ?? state.reserved_turn?.token;
  if (turn === undefined) return;
  try {
    return write_cancellation(host, turn, child, 'stop', origin);
  } catch (error) {
    console.error(
      `Could not record cancellation for conversation ${state.record.conversation_id}`,
      error,
    );
  }
}

export function settle_cleanup_cancellation(
  host: SqliteProcessConversationSystem,
  attempt: CancellationAttempt | undefined,
  outcome: CancellationOutcome,
): void {
  if (!attempt) return;
  try {
    settle_cancellation(host, attempt, outcome);
  } catch (error) {
    console.error(`Could not settle cancellation ${attempt.id}`, error);
  }
}

export function settle_cancellation(
  host: SqliteProcessConversationSystem,
  attempt: CancellationAttempt,
  outcome: CancellationOutcome,
): void {
  finish_cancellation(
    host.options.store.start_admission_database,
    attempt,
    outcome,
    Math.floor(host.unix_time_now() * 1000),
  );
}

// Stop may return before its result. Only the original receipt can release this hold.
export function await_cancellation_result(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  child: BackendChild,
  attempt: CancellationAttempt,
  completion: Promise<CancellationResult>,
): void {
  state.stop_hold = 'pending';
  const id = state.record.conversation_id;
  void completion
    .then(async (result) => {
      if (host.shutting_down) return;
      await own_settlement(
        state,
        state.lock.run(async () => {
          if (host.shutting_down || state.restart_retired) return;
          await host.persist(state, () =>
            settle_cancellation(
              host,
              attempt,
              result === 'published'
                ? 'succeeded'
                : result === 'unconfirmed'
                  ? 'uncertain'
                  : 'failed',
            ),
          );
          if (result === 'publication_failed') {
            state.stop_hold = 'publication_failed';
            await stop_notice(
              host,
              state,
              'Regular Staff could not publish the previous turn. Messages remain queued until its events are reconciled.',
            );
            return;
          }
          if (result === 'unconfirmed') {
            state.interrupted_session = { process_identity: child.process_session_identity };
            await stop_notice(
              host,
              state,
              'The backend did not confirm Stop. Messages wait until Regular Staff verifies that the old turn ended.',
            );
            if (state.child === child) {
              state.child_is_quarantined = true;
              // Retirement takes the conversation lock itself, so it runs outside the Stop caller.
              void own_settlement(state, host.retire_child_for_rebind(state, child))
                .then((retired) => {
                  if (!retired) console.warn('Retirement unconfirmed. Prompts remain held.', id);
                })
                .catch((error) =>
                  console.error('Could not retire the interrupted agent', id, error),
                );
            }
          }
          state.stop_hold = null;
          if (!state.child_is_quarantined) host.schedule_drain(state);
        }),
      );
    })
    .catch((error) => {
      if (!host.shutting_down)
        console.error('Stop result unavailable. Prompts remain held.', id, error);
    });
}

export async function stop_notice(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  notice_text: string,
): Promise<void> {
  const rows = await host.persist(state, () =>
    host.options.store.append_events(state.record.conversation_id, [
      new SystemNoticeEventPayload({ notice_text }),
    ]),
  );
  host.note_written(state, rows);
}

// A home restart can lose the observer, but the original cancel command and queue survive.
export function restore_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  const id = state.record.conversation_id;
  const previous = host.options.store.start_admission_database.read((sql) =>
    sql.get<{
      id: string;
      turn_number: number;
      child_id: string;
      executor_incarnation: string | null;
      outcome: CancellationOutcome | null;
    }>(
      `SELECT c.id,c.turn_number,c.child_id,c.executor_incarnation,c.outcome
      FROM conversation_turn_cancellations c JOIN conversation_lifecycle_facts f
      ON f.conversation_id=c.conversation_id AND f.provider_identity=c.id AND f.operation='cancel'
      WHERE c.conversation_id=? AND c.operation='cancel' AND NOT EXISTS (
        SELECT 1 FROM conversation_lifecycle_facts p WHERE p.conversation_id=c.conversation_id
        AND p.operation='prompt' AND p.status='started' AND p.turn_number>c.turn_number)
      ORDER BY c.turn_number DESC LIMIT 1`,
      [id],
    ),
  );
  if (!previous) return;
  if (previous.outcome === 'succeeded') return;
  if (previous.outcome === 'failed') {
    state.stop_hold = 'publication_failed';
    return;
  }
  const child = state.child;
  if (previous.outcome === 'uncertain' && child?.reference?.child_id !== previous.child_id) {
    state.stop_hold = { interrupted_turn: previous.turn_number };
    console.warn('Prior session activity is unknown after restart. Prompts remain held.', id);
    return;
  }
  state.stop_hold = 'pending';
  if (
    !child?.observe_cancellation ||
    child.reference?.child_id !== previous.child_id ||
    child.reference.executor_incarnation !== previous.executor_incarnation
  ) {
    console.warn('Stop result unavailable after restart. Prompts remain held.', id);
    return;
  }
  const command = {
    command_id: previous.id,
    turn: { conversation_id: id, turn_number: previous.turn_number },
  };
  await_cancellation_result(
    host,
    state,
    child,
    { id: previous.id, command },
    child.observe_cancellation(command),
  );
}

const SAVED_SESSION_MISSING_NOTICE =
  'The saved session of this conversation is missing. Queued messages stay queued and are not sent. ' +
  'New conversation discards the queue. Before you use it, save the words that you need with Edit.';

/** A queue must never go to a new agent, because a new agent has none of the history. */
export function note_missing_session(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (
    state.child === null &&
    state.record.vendor_session_cursor === null &&
    state.held_prompts.length > 0 &&
    host.options.store.has_delivered_prompt(state.record.conversation_id)
  )
    state.saved_session_missing = true;
}

/** One notice tells why the messages wait. Another try or a restart does not write it again. */
export async function tell_missing_session_once(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): Promise<void> {
  const id = state.record.conversation_id;
  const told = host.options.store.start_admission_database.read((sql) =>
    sql.get(
      `SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='system_notice'
      AND json_extract(payload,'$.notice_text')=? AND sequence>COALESCE((
        SELECT MAX(sequence) FROM conversation_events WHERE conversation_id=? AND kind='prompt'),0)`,
      [id, SAVED_SESSION_MISSING_NOTICE, id],
    ),
  );
  if (told === undefined) await stop_notice(host, state, SAVED_SESSION_MISSING_NOTICE);
}
