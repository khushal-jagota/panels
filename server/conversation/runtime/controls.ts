import { moves_with_its_recipient } from '../../message_delivery/data/moved_messages.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { CANCELLED_TURN_ENDING_TIMEOUT_SECONDS } from './configuration.ts';
import type { CancellationAttempt, CancellationOrigin } from '../cancellations.ts';
import {
  begin_cancellation,
  await_cancellation_result,
  stop_notice,
  begin_cleanup_cancellation,
  save_early_stop,
  settle_cancellation,
} from './cancellations.ts';
import { reconcile_recipient_message } from '../../message_delivery/recovery.ts';
import {
  begin_message_attempt,
  message_attempts,
  read_steer_file_preparation,
  require_message_target_of,
  with_message_attempts,
} from '../../message_delivery/data/messages.ts';
/** Turn and queue controls retain provider receipts before a successor takes ownership. */
import {
  BackendSteerAccepted,
  BackendSteerRefused,
  BackendSteerUncertain,
  PromptWriteFailed,
  PromptWriteRefused,
} from '../backends/contracts.ts';
import type {
  BackendChild,
  BackendSteerOutcome,
  SteerFilePreparation,
  TurnToken,
} from '../backends/contracts.ts';
import { recorded_failure_detail } from '../logic/backend_events.ts';
import { finish_sends, queue_that_goes_out, record_send_refusal, start_sends } from './send.ts';
import { log_backend_failure } from '../backends/failure_summary.ts';
import {
  backend_supports_active_steering,
  PromptDeliveryInjected,
  PromptDeliveryMode,
  PromptDeliveryQueued,
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason as R,
  PromptDeliverySuppressed,
  PromptDeliveryUncertain,
  PromptQueueReason,
} from '../contracts.ts';
import type { HeldPromptPromotionMode, PromptDeliveryFate } from '../contracts.ts';
import { message_content_starts_with_slash_token, MessageText } from '../message_content.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';
import { ConversationRecord } from '../record/contracts.ts';
import { LifecycleOperation as O, LifecycleStatus as S } from '../record/lifecycle.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { Message, ReservedTurn } from './contracts.ts';
import { is_task_notice, one_prompt_from, user_queue_position } from '../logic/held_line.ts';
import { bring_memories } from './memories.ts';
import {
  discarded_row,
  prompt_row,
  refused_with_first_message,
  uncertain_row,
} from './messages.ts';
import { await_unread_steers, release_unread_steers } from './interrupted_steers.ts';
import { Deferred } from '../../core/deferred.ts';
import { ConversationState, same_turn, set_phase } from './state.ts';
import { admit_messages } from './start.ts';
import type { LockLease } from './synchronization.ts';
import {
  child_factory_for,
  kill_initial_delivery,
  retained_factory,
  schedule_child_retirement,
  confirm_remote_child_termination,
} from './remote.ts';
import { same_reference } from '../../executor/child_reference.ts';
import { decode_json } from '../../executor/protocol.ts';

function settle_phase(state: ConversationState): void {
  set_phase(state, state.running_turn === null ? 'idle' : 'running');
}
function queue_reason(reason: R): PromptQueueReason {
  return reason === R.command_cannot_join_running_turn
    ? PromptQueueReason.command_needs_its_own_turn
    : PromptQueueReason.steer_refused;
}
function release_steer(state: ConversationState, barrier: Deferred<void>): void {
  state.steer_settlements.delete(barrier);
  barrier.resolve();
}
export async function cancel_and_end_running_turn(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  running: NonNullable<ConversationState['running_turn']>,
  lease: LockLease,
  origin: CancellationOrigin,
  saved?: CancellationAttempt,
): Promise<void> {
  set_phase(state, 'ending');
  running.ending_is_the_cores = true;
  await host.revoke_turn_requests(state, running);
  const child = state.child;
  let cancel_fact: LifecycleFact | null = null;
  let follow: (() => void) | undefined;
  let waiting = false;
  await lease.unlocked(async () => {
    const cancellation = await begin_cancellation(
      host,
      state,
      running.token,
      child,
      'cancel',
      origin,
      saved,
    );
    if (!child) return;
    const entry = host.options.backend_registry.get(state.record.backend_key);
    const driver = entry?.kind === 'live' ? entry.instance : entry?.driver;
    const needs_result = driver?.capabilities.turns.requiresCancellationResult;
    const attempt = await host.begin_attempt(
      state,
      running.token,
      O.cancel,
      needs_result ? cancellation.id : null,
    );
    let admitted: Awaited<ReturnType<BackendChild['cancel_running_turn']>>;
    const command = cancellation.command;
    if (command) await_unread_steers(host, state, running.token, command.command_id);
    try {
      const request = host.native_operation(() => child.cancel_running_turn(command));
      if (needs_result && command) {
        // Placement in the mailbox is not confirmation from the agent. Observe the same
        // command after the deadline and across reconnects, without another cancel.
        const completion = request.then((placed) =>
          placed === false || !child.observe_cancellation
            ? ('unconfirmed' as const)
            : child.observe_cancellation(command),
        );
        const result = await observe_promise(
          completion,
          CANCELLED_TURN_ENDING_TIMEOUT_SECONDS * 1000,
        );
        admitted = result.completed ? result.value : { completion };
      } else admitted = await request;
    } catch (error) {
      if (host.shutting_down) throw error;
      if (command) release_unread_steers(state, command.command_id);
      if (needs_result) {
        log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
        follow = () =>
          await_cancellation_result(
            host,
            state,
            child,
            cancellation,
            Promise.resolve('unconfirmed'),
          );
        cancel_fact = { ...attempt, status: S.unknown };
        return;
      }
      await host.persist(state, () =>
        settle_cancellation(
          host,
          cancellation,
          error instanceof PromptWriteRefused ? 'failed' : 'uncertain',
        ),
      );
      log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
      host.discard_child(state, child);
      cancel_fact = { ...attempt, status: S.unknown };
      return;
    }
    const pending = typeof admitted === 'object' && 'completion' in admitted ? admitted : null;
    if (pending !== null || admitted === 'unconfirmed' || admitted === 'publication_failed') {
      waiting = pending !== null;
      const completion =
        pending !== null
          ? pending.completion
          : Promise.resolve(admitted as Exclude<typeof admitted, object | boolean | void>);
      follow = () => await_cancellation_result(host, state, child, cancellation, completion);
      cancel_fact = { ...attempt, status: admitted === 'unconfirmed' ? S.unknown : S.accepted };
      return;
    }
    if (admitted === false && command) release_unread_steers(state, command.command_id);
    if (admitted === false || !command || needs_result)
      await host.persist(state, () =>
        settle_cancellation(host, cancellation, admitted === false ? 'failed' : 'succeeded'),
      );
    cancel_fact = { ...attempt, status: admitted === false ? S.refused : S.accepted };
  });
  await host.end_turn(state, running, 'interrupted', null, cancel_fact);
  follow?.();
  if (waiting)
    await stop_notice(
      host,
      state,
      child?.reference
        ? 'Messages are queued until the machine confirms the previous turn and its final report.'
        : 'The turn ended. Messages are queued until Regular Staff publishes the final report.',
    );
}
export async function interrupt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  origin: CancellationOrigin,
  turn_number?: number,
): Promise<void> {
  const starting = state.reserved_turn;
  let saved: CancellationAttempt | undefined;
  // The agent has not answered this prompt yet. Save the Stop now, because it can wait for that
  // answer, and the machine can be replaced first.
  if (starting && (turn_number === undefined || starting.token.turn_number === turn_number)) {
    turn_number = starting.token.turn_number;
    const early = await save_early_stop(host, state, starting, origin);
    if (early?.unfetched) return;
    saved = early?.attempt;
  }
  const lease = await host.acquire_settled(state);
  try {
    const running = state.running_turn;
    // A later turn, such as one a held message started, is not the turn asked to stop.
    if (!running || (turn_number !== undefined && running.token.turn_number !== turn_number)) {
      if (saved)
        await host.persist(state, () =>
          settle_cancellation(host, saved, state.delivery_uncertain ? 'uncertain' : 'succeeded'),
        );
      return;
    }
    try {
      await cancel_and_end_running_turn(host, state, running, lease, origin, saved);
    } finally {
      settle_phase(state);
    }
  } finally {
    lease.release();
  }
  await host.drain_held_prompts(state);
}
export async function discard_held_prompt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  identity: string,
  withdrawn_for_edit = false,
  operation_id?: string,
): Promise<boolean> {
  return state.lock.run(async () => {
    const index = state.held_prompts.findIndex((message) => message.sender_message_id === identity);
    // Only the same request for this exact queue entry can recover a lost success.
    const request =
      withdrawn_for_edit && operation_id ? JSON.stringify([identity, operation_id]) : null;
    if (index < 0)
      return (
        request !== null &&
        host.options.store.withdrew_for_edit(state.record.conversation_id, request)
      );
    const message = state.held_prompts[index];
    if (is_task_notice(message)) return false;
    const rows = await host.persist(state, () =>
      host.options.store.append_events(
        state.record.conversation_id,
        [discarded_row(message, null, withdrawn_for_edit, request)],
        { recording_receipt: message.recording_receipt },
      ),
    );
    host.publish_held_prompts_changed(state);
    host.note_written(state, rows);
    await host.settle_automatic_ids(state, [message.sender_message_id]);
    return true;
  });
}
/** A move or an archive keeps what people and agents sent. Regular Staff makes its own messages again. */
export async function discard_all(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  { keep_sent = state.moving }: { keep_sent?: boolean } = {},
): Promise<void> {
  if (!state.moving) {
    state.unread_answers.clear();
    for (const cancelled of state.cancelled_steers.values()) cancelled.discard = true;
  }
  for (const message of state.all_held_prompts) {
    if (keep_sent && moves_with_its_recipient(message)) continue;
    host.note_written(
      state,
      await host.persist(state, () =>
        host.options.store.append_events(state.record.conversation_id, [
          refused_with_first_message(host, state, message) ??
            discarded_row({ ...message, recovery_references: [] }),
        ]),
      ),
    );
    host.publish_held_prompts_changed(state);
    await host.settle_automatic_ids(state, [message.sender_message_id]);
  }
}
export async function kill(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  origin: CancellationOrigin,
  restart?: Parameters<SqliteProcessConversationSystem['confirm_killed_source']>[1],
): Promise<void> {
  state.being_killed = true;
  if (origin.reason === 'work_moved') state.moving = state.stop_waits_for_steers = true;
  state.start_taken_back = origin.reason === 'conversation_start_cleanup';
  let succeeded = false;
  let background_settled = false;
  try {
    await kill_owned(host, state, origin);
    // An agent names the steers that it did not read. Each wait has a limit.
    if (state.moving) await Promise.allSettled([...state.unread_answers]);
    state.stop_waits_for_steers = false;
    if (restart && !host.shutting_down) {
      await host.persist(state, () => {
        host.options.store.release_native_timer_slot(state.record.conversation_id);
        return host.options.store.take_background_tasks(state.record.conversation_id);
      });
      background_settled = true;
    }
    try {
      await host.confirm_killed_source(state, restart);
    } catch (error) {
      // The machine still works on this stop, and the next start of the home gets its answer.
      if (host.shutting_down)
        throw new DOMException('The home shut down before the stop had its answer.', 'AbortError');
      throw error;
    }
    succeeded = true;
  } finally {
    state.stop_waits_for_steers = false;
    try {
      if (!host.shutting_down && !background_settled)
        await host.persist(state, () => {
          host.options.store.release_native_timer_slot(state.record.conversation_id);
          return host.options.store.take_background_tasks(state.record.conversation_id);
        });
    } catch (error) {
      succeeded = false;
      throw error;
    } finally {
      state.being_killed = false;
      if (!succeeded && !state.restart_retired && !state.dispatch_blocked)
        host.schedule_drain(state);
    }
  }
  if (!restart) await host.drain_held_prompts(state);
}
export const SAVE_FAILURE_TURN_SUMMARY =
  'Regular Staff could not save this conversation, so it ended this turn and stopped the agent. A server restart clears the failure.';
/** A save gave up: stop the child, then end the running turn as failed. Each save gets one attempt. */
export async function fail_after_save_failure(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): Promise<void> {
  // The core owns this ending, so late child events for the turn are not taken in.
  if (state.running_turn) state.running_turn.ending_is_the_cores = true;
  // Stop outside the lock, so an unfinished delivery cannot hold the stop back.
  const child = state.child;
  if (child) {
    const cancellation = begin_cleanup_cancellation(host, state, child, {
      reason: 'conversation_save_failure',
      subsystem: 'conversation_runtime',
    });
    host.discard_child(state, child, cancellation);
  }
  if (host.shutting_down) return;
  const lease = await host.acquire_after_steers(state);
  try {
    const running = state.running_turn;
    if (!running || running.ended || host.shutting_down) return;
    const was_running = state.phase === 'running';
    if (was_running) set_phase(state, 'ending');
    try {
      await host.end_turn(state, running, 'failed', SAVE_FAILURE_TURN_SUMMARY);
    } catch (error) {
      console.error(
        `conversation ${state.record.conversation_id} could not record its failed turn`,
        error,
      );
    } finally {
      if (was_running && !host.shutting_down) settle_phase(state);
    }
  } finally {
    lease.release();
  }
}
async function kill_owned(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  origin: CancellationOrigin,
): Promise<void> {
  if (await kill_initial_delivery(host, state, () => discard_all(host, state), origin)) {
    await state.retirement_task;
    return;
  }
  const lease = await host.acquire_settled(state);
  try {
    await discard_all(host, state);
    try {
      recover_retained_child(host, state);
      if (state.running_turn)
        await cancel_and_end_running_turn(host, state, state.running_turn, lease, origin);
      if (state.child) host.discard_child(state, state.child);
    } finally {
      if (!host.shutting_down) settle_phase(state);
    }
  } finally {
    lease.release();
  }
  await state.retirement_task;
}
/** The retained process of this conversation, also when this server did not start it. */
function recover_retained_child(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (state.child === null && state.retained_child_reference !== null)
    state.child =
      retained_factory(child_factory_for(host, state.record.backend_key))?.recover(
        state.retained_child_reference,
      ) ?? null;
}
/**
 * End what a removed machine ran for this conversation. The removal closed the run and settled
 * its commands already, so no proof can come. What waits is discarded here. The removal saved the
 * messages of a person before. A message that possibly arrived keeps its own sign.
 */
export async function leave_removed_machine(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  for_good: boolean,
): Promise<void> {
  const lease = await host.acquire_settled(state);
  try {
    await discard_all(host, state);
    if (for_good) state.restart_retired = true;
  } finally {
    lease.release();
  }
  const reference = state.retained_child_reference;
  if (reference !== null) await confirm_remote_child_termination(host, reference);
}
/**
 * End the process of a conversation that a delete or an archive stops. A turn is not asked to end
 * first, and no lock is held during the stop, so an agent that hangs cannot hold it back. The
 * messages that wait stay: the delete can still fail.
 */
export async function force_stop(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  origin: CancellationOrigin,
): Promise<boolean> {
  if (!(await kill_initial_delivery(host, state, async () => {}, origin))) {
    recover_retained_child(host, state);
    const child = state.child;
    if (child !== null && state.retirement_task === null) {
      // The process ends in the middle of its turn. That is no failure of the turn.
      if (state.running_turn) state.running_turn.ending_is_the_cores = true;
      child.end_work?.();
      const cancellation = begin_cleanup_cancellation(host, state, child, origin);
      void schedule_child_retirement(host, state, child, false, cancellation);
    }
  }
  await state.retirement_task;
  if (state.child !== null || state.child_is_quarantined || host.shutting_down) return false;
  const lease = await host.acquire_after_steers(state);
  try {
    if (state.running_turn) await host.end_turn(state, state.running_turn, 'interrupted', null);
    if (!host.shutting_down) settle_phase(state);
  } finally {
    lease.release();
  }
  // The queue opens again only when the caller ends its hold, and never after a delete.
  if (state.held_prompts.length) host.schedule_drain(state);
  return true;
}
export async function send_now(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<PromptDeliveryFate> {
  const lease = await host.acquire_settled(state);
  let reservation: ReservedTurn;
  try {
    try {
      if (state.restart_retired)
        throw new PlannerError('retry_later', 'This Worker conversation was restarted');
      // A prompt that started during recovery preparation can carry the same context.
      if (
        state.being_killed ||
        state.dispatch_blocked ||
        (state.interrupted_session !== null && state.held_prompts.length > 0) ||
        state.running_turn?.automatic_compaction ||
        (state.running_turn !== null && message.recovery_references.length > 0)
      )
        return host.hold_prompt(state, message);
      if (!admit_messages(host, state, [message])) {
        const fate = host.hold_prompt(state, message);
        host.defer_start_drain(state);
        return fate;
      }
      if (state.running_turn) {
        try {
          await cancel_and_end_running_turn(host, state, state.running_turn, lease, {
            reason: 'send_now',
            principal: message.sender,
          });
        } catch (error) {
          settle_phase(state);
          throw error;
        }
      }
      if (state.dispatch_blocked) {
        settle_phase(state);
        return host.hold_prompt(state, message);
      }
      reservation = await host.reserve_turn(state, false, [message.sender_message_id]);
      reservation.mode = PromptDeliveryMode.send_now;
    } finally {
      lease.release();
    }
  } catch (error) {
    await host.drain_held_prompts(state);
    throw error;
  }
  return host.deliver_and_finalize(state, reservation, [message], false);
}
interface SteerAttempt {
  /** What the memory brought with the message. */
  readonly memories: Message | null;
  readonly lifecycle: LifecycleFact;
  readonly outcome: BackendSteerOutcome | PromptDeliverySuppressed;
  readonly automatic_notice: boolean;
  readonly memory_notice_only: boolean;
  readonly adapter_error: unknown;
}
async function attempt_steer(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken,
  child: BackendChild,
  message: Message,
  files: SteerFilePreparation | null,
): Promise<SteerAttempt> {
  const prepared_files_command_id = files?.kind === 'ready' ? files.command_id : undefined;
  const attempt = await host.begin_attempt(state, token, O.steer);
  const decisions = await state.lock.run(async () => {
    const { decisions: result } = await host.persist(state, () =>
      host.options.store.admit_sender_messages(
        state.record.conversation_id,
        [discarded_row(message)],
        { lifecycle_if_all_suppressed: [{ ...attempt, status: S.suppressed }] },
      ),
    );
    host.note_written(
      state,
      host.options.store.read_events_after(
        state.record.conversation_id,
        state.record.latest_sequence,
      ),
    );
    if (result[0].suppression_reason !== null)
      await host.settle_automatic_ids(state, [message.sender_message_id]);
    return result;
  });
  if (decisions[0].suppression_reason !== null)
    return {
      lifecycle: attempt,
      outcome: new PromptDeliverySuppressed({ reason: decisions[0].suppression_reason }),
      memories: null,
      automatic_notice: false,
      memory_notice_only: false,
      adapter_error: null,
    };
  // The agent reads its own command only from a message that stands alone.
  const memories = message_content_starts_with_slash_token(message.content)
    ? null
    : await bring_memories(host, state, [message]);
  const content = one_prompt_from(
    memories === null ? [message] : [message, memories],
    child.instructions?.message,
  );
  let outcome: BackendSteerOutcome;
  let adapter_error: unknown = null;
  host.start_admission.queue(message.sender_message_id);
  host.start_admission.bind([message.sender_message_id], token);
  await host.persist(state, () =>
    host.start_admission.persist_bindings(host.options.store.start_admission_database, token),
  );
  try {
    host.start_admission.bind_source(token, child);
    const attempts = begin_message_attempt(
      host.options.store.start_admission_database,
      state.record.conversation_id,
      [message],
    );
    outcome = await with_message_attempts(attempts, () =>
      host.native_operation(() =>
        child.steer(token, content, {
          sender_content: content,
          sender_label: message.sender_label,
          ...(prepared_files_command_id === undefined ? {} : { prepared_files_command_id }),
        }),
      ),
    );
    // A refused steer goes back to the queue unrecorded, so its backend text is logged here.
    if (outcome instanceof BackendSteerRefused && outcome.refusal_detail !== null)
      log_backend_failure(
        state.record.conversation_id,
        state.record.backend_key,
        outcome,
        outcome.refusal_detail,
      );
  } catch (error) {
    if (error instanceof PromptWriteRefused || error instanceof PromptWriteFailed)
      log_backend_failure(state.record.conversation_id, state.record.backend_key, error);
    if (error instanceof PromptWriteRefused)
      outcome = new BackendSteerRefused({
        refusal_reason: R.write_to_backend_failed,
        refusal_detail: error.message,
      });
    else {
      outcome = new BackendSteerUncertain();
      if (!(error instanceof PromptWriteFailed)) adapter_error = error;
    }
  }
  return {
    lifecycle: attempt,
    outcome,
    memories,
    automatic_notice: decisions[0].is_manager_notice,
    memory_notice_only: decisions[0].is_memory_notice,
    adapter_error,
  };
}
async function record_steer_outcome(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  memories: Message | null,
  outcome: BackendSteerAccepted | BackendSteerUncertain,
  token: TurnToken,
  attempt: LifecycleFact,
  automatic_notice: boolean,
  memory_notice_only: boolean,
): Promise<PromptDeliveryFate> {
  const accepted = outcome instanceof BackendSteerAccepted;
  const fate = accepted ? new PromptDeliveryInjected() : new PromptDeliveryUncertain();
  const payload = accepted
    ? prompt_row(message, PromptDeliveryMode.steer)
    : uncertain_row(message, PromptDeliveryMode.steer);
  const payloads =
    accepted && memories !== null
      ? [payload, prompt_row(memories, PromptDeliveryMode.steer)]
      : [payload];
  let rows: Awaited<ReturnType<typeof host.options.store.append_events>>;
  try {
    rows = await host.persist(state, () =>
      host.options.store.append_events(state.record.conversation_id, payloads, {
        lifecycle: [{ ...attempt, status: accepted ? S.injected : S.unknown }],
        native_message_admission: { fate },
        recording_receipt: message.recording_receipt,
        owner_read_through_sequence:
          accepted || message.acknowledge_owner_on_failure
            ? message.owner_read_through_sequence
            : null,
      }),
    );
  } catch (error) {
    // The agent can have this steer. A save that gave up must not tell the sender it was not sent.
    if (error instanceof Error && error.name === 'AbortError') throw error;
    console.error(`conversation ${state.record.conversation_id} could not record a steer`, error);
    return new PromptDeliveryUncertain();
  }
  host.note_written(state, rows);
  const boundary =
    accepted || message.acknowledge_owner_on_failure ? message.owner_read_through_sequence : null;
  if (boundary !== null)
    state.record = new ConversationRecord({
      ...state.record,
      owner_read_through_sequence: Math.max(state.record.owner_read_through_sequence, boundary),
    });
  try {
    if (accepted) {
      await host.settle_automatic_ids(state, [message.sender_message_id]);
      await host.accept_automatic_start(state, token);
    }
  } catch (error) {
    // The outcome is recorded. A later save that gave up must not change what the sender hears.
    if ((error instanceof Error && error.name === 'AbortError') || !host.save_gave_up(state))
      throw error;
    console.error(`conversation ${state.record.conversation_id} could not settle a steer`, error);
  }
  if (
    outcome.composed_content_delivered &&
    state.running_turn &&
    same_turn(state.running_turn.token, token)
  ) {
    state.running_turn.automatic_notice = state.running_turn.automatic_notice && automatic_notice;
    state.running_turn.memory_notice_only =
      state.running_turn.memory_notice_only && memory_notice_only;
  }
  return fate;
}
function has_files(message: Message): boolean {
  return message.content.some((piece) => !(piece instanceof MessageText));
}

function prepare_steer_files(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  child: BackendChild,
  turn: TurnToken,
  resume: boolean,
): Promise<SteerFilePreparation> {
  const database = host.options.store.start_admission_database;
  const attempts = message_attempts(database, state.record.conversation_id, [message]);
  const prepare = child.prepare_steer_files?.bind(child);
  if (attempts.length === 0 || prepare === undefined)
    return Promise.resolve({ kind: 'unavailable' });
  let command_id: string | undefined;
  if (resume) {
    const prior = database.read((sql) => read_steer_file_preparation(sql, attempts[0]!));
    if (prior !== undefined) {
      const command = decode_json(prior.command_json, 'MailboxCommand').child_command!;
      if (
        !child.reference ||
        !same_reference(command.child, child.reference) ||
        !same_turn(command.turn, turn)
      )
        return Promise.resolve({ kind: 'unavailable' });
      command_id = command.command_id;
    }
  }
  return with_message_attempts(attempts, () => prepare(turn, message.content, command_id));
}

async function prepare_active_steer(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  target: { child: BackendChild; turn: TurnToken; backend: BackendInstanceId },
  resume: boolean,
): Promise<{ lease: LockLease; files: SteerFilePreparation }> {
  const { child, turn, backend } = target;
  const prepared = await prepare_steer_files(host, state, message, child, turn, resume);
  const lease = await host.acquire_settled(state);
  try {
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    host.options.store.start_admission_database.read((sql) =>
      require_message_target_of(sql, state.record.conversation_id, message.sender_message_id),
    );
    if (state.child === child && state.record.backend_key === backend && !state.being_killed) {
      if (prepared.kind === 'refused') return { lease, files: prepared };
      if (
        prepared.kind === 'ready' &&
        same_turn(state.running_turn?.token ?? null, turn) &&
        active_steer_hold_reason(host, state, message) === null &&
        host.execution_refusal(state.record.conversation_id) === null
      )
        return { lease, files: prepared };
    }
    return { lease, files: { kind: 'unavailable' } };
  } catch (error) {
    lease.release();
    throw error;
  }
}

async function refuse_steer_files(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  reason: string,
): Promise<PromptDeliveryRefused> {
  const refusal_reason = R.write_to_backend_failed;
  await record_send_refusal(
    host,
    state,
    message,
    refusal_reason,
    recorded_failure_detail(reason) ?? undefined,
  );
  return new PromptDeliveryRefused({ refusal_reason });
}

export function active_steer_hold_reason(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): PromptQueueReason | null {
  if (has_files(message) && !state.child?.supports_steer_file_preparation?.())
    return PromptQueueReason.attachment;
  if (message.selection_change !== null) return PromptQueueReason.run_change;
  if (
    state.dispatch_blocked ||
    state.running_turn === null ||
    state.child === null ||
    !backend_supports_active_steering(host.options.backend_registry, state.record.backend_key)
  )
    return PromptQueueReason.steer_refused;
  return null;
}

export async function steer(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<PromptDeliveryFate> {
  const lease = await host.acquire_settled(state);
  let reservation: ReservedTurn;
  let steers = false;
  try {
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    if (state.being_killed) return host.hold_prompt(state, message);
    if (
      state.dispatch_blocked ||
      state.phase !== 'idle' ||
      queue_that_goes_out(host, state).length > 0 ||
      state.waits_for_steer
    ) {
      const queue_reason = active_steer_hold_reason(host, state, message);
      if (queue_reason !== null) return host.hold_prompt(state, { ...message, queue_reason });
      steers = true;
      return await steer_into_turn(host, state, message, lease, 'send');
    }
    if (!admit_messages(host, state, [message])) return host.hold_prompt(state, message);
    reservation = await host.reserve_turn(state, false, [message.sender_message_id]);
  } finally {
    if (!steers) lease.release();
  }
  return host.deliver_and_finalize(state, reservation, [message], false);
}

/**
 * Give a message to the running turn. The caller holds the lease, and this releases it. If the
 * turn cannot take the message, it waits in its place.
 */
async function steer_into_turn(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  lease: LockLease,
  from: 'send' | 'queue',
): Promise<PromptDeliveryFate> {
  const child = state.child!;
  const turn = state.running_turn!.token;
  const wait = (reason: PromptQueueReason) =>
    host.hold_prompt(state, { ...message, queue_reason: reason });
  let files: SteerFilePreparation | null = null;
  if (has_files(message) && (from === 'send' || child.reference)) {
    const target = { child, turn, backend: state.record.backend_key };
    lease.release();
    try {
      ({ lease, files } = await prepare_active_steer(
        host,
        state,
        message,
        target,
        from === 'send',
      ));
    } catch (error) {
      if (from === 'queue')
        await state.lock.run(() => {
          if (!state.restart_retired && !state.closing) wait(PromptQueueReason.steer_refused);
        });
      host.schedule_drain(state);
      throw error;
    }
    if (files.kind === 'unavailable') {
      const fate = wait(PromptQueueReason.steer_refused);
      lease.release();
      host.schedule_drain(state);
      return fate;
    }
    if (files.kind === 'refused') {
      lease.release();
      return refuse_steer_files(host, state, message, files.reason);
    }
  }
  const barrier = new Deferred<void>();
  state.steer_settlements.add(barrier);
  lease.release();
  try {
    const { outcome, memories, lifecycle, automatic_notice, memory_notice_only, adapter_error } =
      await attempt_steer(host, state, turn, child, message, files);
    if (outcome instanceof PromptDeliverySuppressed) return outcome;
    if (outcome instanceof BackendSteerRefused) {
      const { refusal_reason } = outcome;
      await host.persist(state, () =>
        host.options.store.transition_lifecycle(state.record.conversation_id, [
          { ...lifecycle, status: S.refused },
        ]),
      );
      release_steer(state, barrier);
      const queued = await state.lock.run(() => wait(queue_reason(refusal_reason)));
      // The next turn can wait on a remote result. This call must not wait for it.
      host.schedule_drain(state);
      return queued;
    }
    const fate = await state.lock.run(() =>
      record_steer_outcome(
        host,
        state,
        message,
        memories,
        outcome,
        turn,
        lifecycle,
        automatic_notice,
        memory_notice_only,
      ),
    );
    // The answer can come between the end of the wait and this record.
    if (fate instanceof PromptDeliveryUncertain)
      await reconcile_recipient_message(
        host,
        state.record.conversation_id,
        message.sender_message_id,
      );
    if (adapter_error !== null) throw adapter_error;
    return fate;
  } finally {
    release_steer(state, barrier);
  }
}

function released({ moved_from, stop_unconfirmed, ...message }: Message): Message {
  return stop_unconfirmed ? { ...message, queue_reason: PromptQueueReason.requested } : message;
}
export async function promote_held_prompt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  identity: string,
  mode: HeldPromptPromotionMode,
  origin: CancellationOrigin,
): Promise<PromptDeliveryFate | null> {
  const lease = await host.acquire_settled(state);
  let steers = false;
  let reservation: ReservedTurn;
  let message: Message;
  try {
    const queue = state.held_prompts;
    const index = queue.findIndex((entry) => entry.sender_message_id === identity);
    if (index < 0 || is_task_notice(queue[index])) return null;
    message = released(queue[index]);
    const still_queued = () =>
      new PromptDeliveryQueued({ queue_position: user_queue_position(queue, index) });
    if (
      state.dispatch_blocked ||
      (state.running_turn &&
        message.selection_change?.account_id &&
        message.selection_change.account_id !== state.record.account_id)
    )
      return still_queued();
    // The choice of the person ends the wait of this one message, also when it must queue again.
    if (queue[index].moved_from !== undefined) host.hold_prompt(state, message);
    if (mode === 'steer') {
      if (
        message.selection_change !== null ||
        (has_files(message) &&
          state.child?.reference &&
          !state.child.supports_steer_file_preparation?.())
      )
        return still_queued();
      const reason = !backend_supports_active_steering(
        host.options.backend_registry,
        state.record.backend_key,
      )
        ? R.backend_cannot_steer
        : state.running_turn === null || state.child === null
          ? R.no_running_turn_to_steer_into
          : null;
      if (reason !== null) {
        const queued = host.hold_prompt(state, { ...message, queue_reason: queue_reason(reason) });
        host.schedule_drain(state);
        return queued;
      }
      start_sends(host, state, [message]);
      steers = true;
    } else {
      if (!admit_messages(host, state, [message])) {
        host.defer_start_drain(state);
        return still_queued();
      }
      if (state.running_turn?.automatic_compaction) return still_queued();
      if (state.running_turn) {
        try {
          await cancel_and_end_running_turn(host, state, state.running_turn, lease, origin);
        } catch (error) {
          settle_phase(state);
          throw error;
        }
      }
      if (state.dispatch_blocked) {
        settle_phase(state);
        return still_queued();
      }
      start_sends(host, state, [message]);
      try {
        reservation = await host.reserve_turn(state, false, [message.sender_message_id]);
      } catch (error) {
        // The message was not sent. Hold it again, so it is neither lost nor left in delivery.
        finish_sends(state, [message]);
        host.hold_prompt(state, message);
        throw error;
      }
      reservation.mode = PromptDeliveryMode.send_now;
    }
  } finally {
    if (!steers) lease.release();
  }
  try {
    return steers
      ? await steer_into_turn(host, state, message, lease, 'queue')
      : await host.deliver_and_finalize(state, reservation!, [message], true);
  } finally {
    await state.lock.run(() => finish_sends(state, [message]));
  }
}
