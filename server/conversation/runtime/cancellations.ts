import { SystemNoticeEventPayload } from '../events.ts';
import type { BackendChild, CancellationResult, TurnToken } from '../backends/contracts.ts';
import {
  finish_cancellation,
  last_stop,
  record_cancellation,
  write_cancellation as write_cancellation_row,
  write_cancellation_outcome,
} from '../cancellations.ts';
import type {
  CancellationAttempt,
  CancellationOrigin,
  CancellationOperation,
  CancellationOutcome,
} from '../cancellations.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { drop_note, no_machine_fetched } from '../../message_delivery/data/messages.ts';
import { PromptDeliveryRefusalReason as R } from '../contracts.ts';
import type { ReservedTurn } from './contracts.ts';
import { refused_row } from './messages.ts';
import { own_settlement, type ConversationState } from './state.ts';

export function begin_cancellation(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
  saved?: CancellationAttempt,
): Promise<CancellationAttempt> {
  return host.persist(state, () => write_cancellation(host, turn, child, operation, origin, saved));
}
/**
 * A Stop before the agent answered its prompt. While no machine fetched that prompt, this one write
 * also refuses its messages, so no restart and no new machine process sends them later. The mailbox
 * then takes the prompt back, and its delivery ends itself.
 */
export async function save_early_stop(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  starting: ReservedTurn,
  origin: CancellationOrigin,
): Promise<{ readonly attempt: CancellationAttempt; readonly unfetched: boolean } | null> {
  return state.lock.run(async () => {
    // The answer came first, so the turn runs and this Stop is an ordinary one.
    if (state.reserved_turn !== starting) return null;
    const { conversation_id } = state.record;
    const messages = starting.messages.filter((message) => !message.dispatch_note);
    const { value, written } = await host.persist(state, () =>
      host.options.store.transact_events(conversation_id, (tx) => {
        const now = Math.floor(host.unix_time_now() * 1000);
        const attempt = write_cancellation_row(tx, starting.token, null, 'cancel', origin, now);
        const unfetched = no_machine_fetched(
          tx,
          conversation_id,
          messages,
          starting.prompt_write_attempted,
        );
        if (unfetched) {
          write_cancellation_outcome(tx, attempt, 'succeeded', now);
          drop_note(tx, conversation_id);
        }
        return {
          value: { attempt, unfetched },
          payloads: unfetched
            ? messages.map((message) =>
                refused_row(message, starting.mode, R.stopped_before_delivery),
              )
            : [],
        };
      }),
    );
    host.note_written(state, written);
    return value;
  });
}

function write_cancellation(
  host: SqliteProcessConversationSystem,
  turn: TurnToken,
  child: BackendChild | null,
  operation: CancellationOperation,
  origin: CancellationOrigin,
  saved?: CancellationAttempt,
): CancellationAttempt {
  return record_cancellation(
    host.options.store.start_admission_database,
    turn,
    child?.reference ?? null,
    operation,
    origin,
    Math.floor(host.unix_time_now() * 1000),
    saved,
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
  const previous = host.options.store.start_admission_database.read((sql) => last_stop(sql, id));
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

/** A forced stop or a restart can end the observer before the agent proves the end of its turn. */
export function release_proven_stop(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  command_id: string,
): void {
  const stop = host.options.store.start_admission_database.read((sql) =>
    last_stop(sql, state.record.conversation_id),
  );
  if (stop?.id !== command_id || stop.outcome !== 'succeeded') return;
  const hold = state.stop_hold;
  // While the end of the turn was in doubt, the check of its session could fail for that reason.
  if (
    hold === 'pending' ||
    (hold !== null && typeof hold === 'object') ||
    (hold === 'load_failed' && state.interrupted_session !== null)
  )
    state.stop_hold = null;
  state.interrupted_session = null;
}

const SAVED_SESSION_MISSING_NOTICE =
  'The saved session of this conversation is missing. Queued messages stay queued and are not sent. ' +
  'New conversation discards the queue. Before you use it, copy the words that you need.';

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
