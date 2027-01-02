import { FIRST_MESSAGE_PREFIX } from '../../message_delivery/data/moved_messages.ts';
import { ownerReceipt } from '../../core/authority/logic.ts';
import { is_shutdown_business_cancellation } from '../shutdown.ts';
import {
  accept_message,
  decode_message,
  drop_note,
  message_is_settled,
  message_row,
  queue_message,
  return_stopped_opener,
  settle_message_without_row,
  start_sending,
  type MessageRow,
  recipient_is_closed,
  message_left,
} from '../../message_delivery/data/messages.ts';
import { conversation_waits_for_deletion } from '../../message_delivery/data/lifecycles.ts';
import { release_admission_leases } from '../../runtime/admission_locks.ts';
/** Sends, held prompts, and the drain that delivers them. */
import { ConversationState, own_settlement, set_phase } from './state.ts';
import { admit_messages, brings_user_decision, register_held_automatic } from './start.ts';
import {
  HeldPromptsChangedFrame,
  MessageToAgentEventPayload,
  MessageToOwnerEventPayload,
  type PromptDeliveryRefusedEventPayload,
  type TurnEndedEventPayload,
} from '../events.ts';
import type { MessageContent } from '../message_content.ts';
import type {
  SendOptions,
  PromptDeliveryFate,
  RecordMessageToAgentOptions,
  RecordMessageToOwnerOptions,
} from '../contracts.ts';
import {
  PromptDeliveryRefused,
  PromptDeliveryRefusalReason as R,
  DEFAULT_DELIVERY_MODE,
  PromptDeliveryMode,
  PromptQueueReason,
  PromptDeliveryQueued,
  PromptDeliverySuppressed,
  PromptDeliveryInjected,
  PromptDeliveryUncertain,
  PromptDeliveryStarted,
} from '../contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { require_message_content } from '../message_content.ts';
import type { Message, ReservedTurn } from './contracts.ts';
import { turn_was_cancelled } from '../cancellations.ts';
import * as controls from './controls.ts';
import { refused_row, uncertain_row, same_message, outcome_fate } from './messages.ts';
import { ConversationRecord, type AppendOptions } from '../record/contracts.ts';
import { read_next_run_choice } from '../record/data/run_choice.ts';
import { Deferred } from '../../core/deferred.ts';
import { randomUUID } from 'node:crypto';
import { leading_run_that_can_share_a_turn, user_queue_position } from '../logic/held_line.ts';
import { contention_only_write } from './synchronization.ts';
import { isDeepStrictEqual } from 'node:util';
import { conversation_event_payload_from_canonical_json } from '../record/codec.ts';
import { sender_event } from '../record/data/sender.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

export function publish_held_prompts_changed(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  host.options.publish_frame?.(state.record.conversation_id, new HeldPromptsChangedFrame());
}

export async function send(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: SendOptions,
): Promise<PromptDeliveryFate> {
  return host.write_admission.lease('send', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    if (options.record_refusal && options.sender_message_id == null)
      throw new Error('record_refusal requires a sender_message_id');
    host.require_runtime_ownership();
    const refusal = host.admission_refusal(conversation_id);
    if (refusal !== null) throw refusal;
    const state = host.conversation_state(conversation_id);
    if (!state) return new PromptDeliveryRefused({ refusal_reason: R.no_such_conversation });
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    return own_settlement(
      state,
      send_owned(host, state, require_message_content(content), options),
    );
  });
}

export async function record_send_refusal(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  reason: R,
  detail?: string,
): Promise<void> {
  await state.lock.run(() =>
    write_refusal(
      host,
      state,
      refused_row(message, message.requested_mode ?? DEFAULT_DELIVERY_MODE, reason, detail),
      {
        recording_receipt: message.recording_receipt,
        owner_read_through_sequence: message.acknowledge_owner_on_failure
          ? message.owner_read_through_sequence
          : null,
      },
    ),
  );
}
/**
 * Regular Staff tries a refused notice again. The chat shows an equal refusal of it one time. A Stop can
 * refuse a message before its delivery ends, and that is its only row.
 */
export async function write_refusal(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  refusal: PromptDeliveryRefusedEventPayload,
  options: AppendOptions,
  ending: TurnEndedEventPayload | null = null,
): Promise<void> {
  const { conversation_id } = state.record;
  const { store } = host.options;
  const known =
    store.start_admission_database.read((sql) =>
      message_is_settled(sql, conversation_id, refusal.sender_message_id),
    ) ||
    (refusal.sender === null && store.repeats_last_refusal(conversation_id, refusal));
  const rows = await host.persist(state, () =>
    store.append_events(
      conversation_id,
      known ? [] : ending === null ? [refusal] : [refusal, ending],
      options,
    ),
  );
  host.note_written(state, rows);
  if (known)
    settle_message_without_row(
      store.start_admission_database,
      conversation_id,
      refusal.sender_message_id,
      new PromptDeliveryRefused({ refusal_reason: refusal.refusal_reason }),
    );
}

async function send_owned(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  content: MessageContent,
  options: SendOptions,
): Promise<PromptDeliveryFate> {
  const mode =
    options.selection_change?.account_id &&
    options.selection_change.account_id !== state.record.account_id
      ? PromptDeliveryMode.queue
      : (options.mode ?? DEFAULT_DELIVERY_MODE);
  const message_id = options.sender_message_id ?? `message_${randomUUID()}`;
  const accepted = await accept(host, state, message_id, () => {
    const through = options.owner_read_through_sequence;
    if (through != null) {
      if (!options.sender) throw new Error('this sender cannot acknowledge messages with a reply');
      if (through < 0 || through > state.record.latest_sequence)
        throw new Error('owner read boundary is outside this conversation');
    }
    return {
      retry_lost_answer: true,
      requested_mode: mode,
      content,
      sender_label: options.sender_label,
      sender: options.sender ?? null,
      recipient: options.recipient ?? null,
      sender_message_id: message_id,
      sent_at_unix_milliseconds: options.sent_at_unix_milliseconds ?? null,
      accepted_at_unix_milliseconds: Math.floor(host.unix_time_now() * 1000),
      selection_change: options.selection_change ?? null,
      owner_read_through_sequence:
        through ?? (ownerReceipt(options.sender) ? state.record.latest_sequence : null),
      acknowledge_owner_on_failure:
        options.acknowledge_owner_on_failure ?? options.owner_read_through_sequence == null,
      recovery_references: options.recovery_references ?? [],
      recording_receipt: options.recording_receipt ?? null,
      record_refusal: options.record_refusal,
      queue_reason: PromptQueueReason.requested,
      system_generated: options.sender == null,
      reconciles_sequence: options.reconciles_sequence ?? null,
      ...(options.recording_receipt?.notification_reply
        ? { notification_reply: options.recording_receipt.notification_reply }
        : {}),
      ...(options.step_decisions?.length ? { step_decisions: options.step_decisions } : {}),
      ...(options.quoted_messages?.length ? { quoted_messages: options.quoted_messages } : {}),
    };
  });
  if ('fate' in accepted) {
    host.start_admission.reuse_outcome(message_id, {
      queued: accepted.fate instanceof PromptDeliveryQueued,
    });
    return accepted.fate;
  }
  const { message, model_refusal } = accepted;
  if (model_refusal !== null) {
    // Automatic prompts report a typed refusal to the flow that owns their outcome.
    await record_send_refusal(host, state, message, R.model_resolution_failed, model_refusal);
    await host.settle_automatic_ids(state, [message_id]);
    return new PromptDeliveryRefused({ refusal_reason: R.model_resolution_failed });
  }
  return deliver_accepted(host, state, message, () => {
    message.recording_receipt?.admitted?.();
    // A reader lists the accepted message until its conversation places it.
    host.publish_held_prompts_changed(state);
    release_admission_leases();
    host.start_admission.handoff(message_id);
  });
}

/** The fate of a message that home knows already, from its record or from the chat. */
function known_fate(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): PromptDeliveryFate | null {
  const { conversation_id } = state.record;
  const same = (saved: object, waiting = false) => {
    if (!same_message(message, saved, waiting))
      throw new Error('sender_message_id already names a different message');
  };
  const row = host.options.store.start_admission_database.read((sql) => {
    const found = message_row(sql, conversation_id, message.sender_message_id);
    return (
      found && {
        ...found,
        saved: found.payload && decode_message(sql, conversation_id, found.payload),
      }
    );
  });
  if (row !== undefined && ['waiting', 'sending'].includes(row.state)) {
    same(row.saved as Message, true);
    // Home holds it, but its first try was cut off. This repeat is that try again.
    if (row.state === 'waiting' && row.queue_order === null) return null;
    return queued_fate(state, message);
  }
  const outcome = host.options.store.sender_message_outcome(
    conversation_id,
    message.sender_message_id!,
  );
  if (outcome !== null) {
    same(outcome.payload);
    return outcome_fate(outcome.payload);
  }
  // Its refusal or its drop wrote no row in the chat.
  if (row === undefined || !['refused', 'discarded'].includes(row.state)) return null;
  if (row.saved) same(row.saved, true);
  return (
    saved_refusal(row) ?? new PromptDeliverySuppressed({ reason: JSON.parse(row.outcome!).reason })
  );
}
function saved_refusal(row: MessageRow | undefined): PromptDeliveryRefused | null {
  if (row?.state !== 'refused') return null;
  const { refusal_reason } = JSON.parse(row.outcome!);
  return new PromptDeliveryRefused({ refusal_reason: refusal_reason ?? R.write_to_backend_failed });
}

/**
 * Save the message, or find that home has it. All in one hold of the lock, so two sends of one
 * message cannot both be new.
 */
async function accept(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message_id: string,
  build: () => Message,
): Promise<{ fate: PromptDeliveryFate } | { message: Message; model_refusal: string | null }> {
  while (true) {
    if (host.shutting_down) throw new DOMException('Recipient observation stopped.', 'AbortError');
    const answer = await state.lock.run(() => {
      const message = build();
      const running = state.sends_running.get(message_id);
      const fate = known_fate(host, state, message);
      if (running !== undefined) {
        release_admission_leases();
        return { wait: running.promise };
      }
      if (fate !== null) return { fate };
      const steer_hold_reason =
        message.requested_mode === PromptDeliveryMode.steer
          ? controls.active_steer_hold_reason(host, state, message)
          : null;
      const model_refusal = refused_model(host, state, message, steer_hold_reason !== null);
      if (model_refusal !== null) {
        if (message.sender !== null || message.recipient !== null)
          throw new PlannerError('validation', model_refusal);
        return { message, model_refusal };
      }
      host.options.store.start_admission_database.write((tx) => {
        accept_message(
          tx,
          state.record.conversation_id,
          message,
          state.running_turn === null || message.requested_mode === PromptDeliveryMode.send_now
            ? undefined
            : message.requested_mode === PromptDeliveryMode.queue
              ? PromptQueueReason.requested
              : (steer_hold_reason ?? undefined),
        );
        // The end of a stopped send still writes its refusal.
        if (state.sends_running.size === 0) return_stopped_opener(tx, state.record.conversation_id);
      });
      state.sends_running.set(message_id, new Deferred<void>());
      return { message, model_refusal };
    });
    if (!('wait' in answer)) return answer;
    await answer.wait;
  }
}

function refused_model(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  steer_waits: boolean,
): string | null {
  const { conversation_id, backend_key } = state.record;
  const follows_queue = message.requested_mode === PromptDeliveryMode.queue || steer_waits;
  const choice = message.selection_change;
  const waiting =
    follows_queue && !choice?.account_id
      ? host.options.store.start_admission_database.read((sql) =>
          read_next_run_choice(sql, conversation_id),
        )
      : null;
  const model = choice?.model ?? waiting?.model ?? state.record.model;
  return model === null
    ? null
    : host.options.delivery_model_refusal(
        choice?.backend_key ?? waiting?.backend_key ?? backend_key,
        model,
        conversation_id,
        choice?.account_id ?? waiting?.account_id ?? undefined,
      );
}

/** A message that home accepted before a restart, and never placed. */
export async function resume_accepted(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<void> {
  const id = message.sender_message_id!;
  await host.write_admission.lease('send', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    const mine = await state.lock.run(() => {
      if (state.sends_running.has(id)) return false;
      state.sends_running.set(id, new Deferred<void>());
      return true;
    });
    release_admission_leases();
    if (mine) await own_settlement(state, deliver_accepted(host, state, message));
  });
}
/** The first try of an accepted message. */
async function deliver_accepted(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
  announce_acceptance: () => void = () => {},
): Promise<PromptDeliveryFate> {
  const { conversation_id } = state.record;
  const message_id = message.sender_message_id!;
  const mode = message.requested_mode ?? DEFAULT_DELIVERY_MODE;
  const database = host.options.store.start_admission_database;
  try {
    announce_acceptance();
    // No turn can run while the machine is away, so any mode waits in order for its return.
    const sent =
      host.execution_refusal(conversation_id) !== null
        ? await state.lock.run(() => host.hold_prompt(state, message))
        : mode === PromptDeliveryMode.steer
          ? await controls.steer(host, state, message)
          : mode === PromptDeliveryMode.send_now
            ? await controls.send_now(host, state, message)
            : await host.queue(state, message);
    // A Stop can refuse the message before its delivery ends.
    const fate =
      saved_refusal(database.read((sql) => message_row(sql, conversation_id, message_id))) ?? sent;
    if (
      message.record_refusal &&
      fate instanceof PromptDeliveryRefused &&
      database.read((sql) => {
        const row = message_row(sql, conversation_id, message_id);
        return row?.state !== 'refused' && !message_left(row, message);
      })
    )
      await record_send_refusal(host, state, message, fate.refusal_reason);
    const boundary = message.owner_read_through_sequence;
    if (
      !message.acknowledge_owner_on_failure &&
      boundary !== null &&
      fate instanceof PromptDeliveryQueued
    ) {
      await state.lock.run(async () => {
        const record = await host.persist(state, () =>
          host.options.store.advance_owner_read_through_sequence(conversation_id, boundary),
        );
        if (record)
          state.record = new ConversationRecord({
            ...state.record,
            owner_read_through_sequence: Math.max(
              state.record.owner_read_through_sequence,
              record.owner_read_through_sequence,
            ),
          });
      });
    }
    if (
      fate instanceof PromptDeliveryRefused ||
      fate instanceof PromptDeliverySuppressed ||
      fate instanceof PromptDeliveryInjected
    )
      await host.settle_automatic_ids(state, [message_id]);
    else if (fate instanceof PromptDeliveryUncertain) {
      if (host.start_admission.attempted([message_id])) host.start_admission.uncertain(message_id);
      else await host.settle_automatic_ids(state, [message_id]);
    }
    if (fate instanceof PromptDeliveryQueued && state.phase === 'idle' && !state.dispatch_blocked)
      host.schedule_drain(state);
    settle_message_without_row(database, conversation_id, message_id, fate);
    return fate instanceof PromptDeliveryUncertain &&
      message.retry_lost_answer &&
      !host.save_gave_up(state)
      ? queued_fate(state, message)
      : fate;
  } catch (error) {
    await host.persist(state, () => host.start_admission.failed_sender(database, message_id));
    if (!is_shutdown_business_cancellation(error)) {
      const saved = database.read((sql) => message_row(sql, conversation_id, message_id));
      if (
        saved?.state === 'sending' ||
        (saved?.state === 'waiting' && saved.queue_order === null)
      ) {
        const rows = await host.persist(state, () =>
          host.options.store.append_events(
            conversation_id,
            [
              saved.state === 'sending'
                ? uncertain_row(message, mode, 'delivery uncertain')
                : refused_row(
                    message,
                    mode,
                    R.write_to_backend_failed,
                    'Recipient delivery failed before a native prompt.',
                  ),
            ],
            { recording_receipt: message.recording_receipt },
          ),
        );
        host.note_written(state, rows);
      }
    }
    throw error;
  } finally {
    await state.lock.run(() => finish_sends(state, [message]));
  }
}

/**
 * Until a new agent took its first prompt, moved messages wait and one other message goes out
 * alone. A held one waits for a person.
 */
export function queue_that_goes_out(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): readonly Message[] {
  const queue = state.held_prompts;
  if (queue.every((message) => message.moved_from === undefined)) return queue;
  const agent_started =
    state.has_delivered_prompt ||
    host.options.store.has_delivered_prompt(state.record.conversation_id);
  if (agent_started) return queue.filter((message) => !message.stop_unconfirmed);
  const others = queue.filter((message) => message.moved_from === undefined);
  const first =
    others.find((message) => message.sender_message_id?.startsWith(FIRST_MESSAGE_PREFIX)) ??
    others[0];
  return first === undefined ? [] : [first];
}
export async function queue(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): Promise<PromptDeliveryFate> {
  const admission = await state.lock.run(async () => {
    if (state.restart_retired)
      throw new PlannerError('retry_later', 'This Worker conversation was restarted');
    if (
      state.being_killed ||
      state.dispatch_blocked ||
      state.phase !== 'idle' ||
      queue_that_goes_out(host, state).length > 0 ||
      state.waits_for_steer
    )
      return host.hold_prompt(state, message);
    if (!admit_messages(host, state, [message])) {
      const fate = host.hold_prompt(state, message);
      host.defer_start_drain(state);
      return fate;
    }
    return host.reserve_turn(state, false, [message.sender_message_id]);
  });
  if (admission instanceof PromptDeliveryQueued) return admission;
  return host.deliver_and_finalize(state, admission, [message], false);
}

function queued_fate(state: ConversationState, message: Message): PromptDeliveryQueued {
  const queue = state.held_prompts;
  const index = queue.findIndex((held) => held.sender_message_id === message.sender_message_id);
  return new PromptDeliveryQueued({
    queue_position: user_queue_position(queue, index < 0 ? queue.length : index),
  });
}
export function hold_prompt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): PromptDeliveryQueued {
  host.options.store.start_admission_database.write(
    (tx) => queue_message(tx, state.record.conversation_id, message),
    { changeSignal: 'silent' },
  );
  host.start_admission.queue(message.sender_message_id);
  // The line must know a decision before it asks, because only a few conversations ask at once.
  if (brings_user_decision(message))
    host.start_admission.user_decided(message.sender_message_id, { waited_for_machine: false });
  host.mark_eligible_held(state);
  host.publish_held_prompts_changed(state);
  return queued_fate(state, message);
}

/** No agent has these messages. They wait again in their place, unless a Stop ended their turn. */
export async function take_back(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  reservation: ReservedTurn,
  batch: readonly Message[],
): Promise<void> {
  const messages = batch.filter((message) => !message.dispatch_note);
  const stopped = host.options.store.start_admission_database.write(
    (tx) => {
      drop_note(tx, state.record.conversation_id);
      return turn_was_cancelled(tx, reservation.token);
    },
    { changeSignal: 'silent' },
  );
  if (!stopped) {
    for (const message of messages) host.hold_prompt(state, message);
    return;
  }
  for (const message of messages)
    await write_refusal(
      host,
      state,
      refused_row(message, reservation.mode, R.stopped_before_delivery),
      { recording_receipt: message.recording_receipt },
    );
  await host.settle_automatic_ids(
    state,
    messages.map((message) => message.sender_message_id),
  );
}

/** These messages leave the queue. A repeat of one waits until `finish_sends`. */
export function start_sends(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  batch: readonly Message[],
): void {
  host.options.store.start_admission_database.write(
    (tx) => start_sending(tx, state.record.conversation_id, batch),
    { changeSignal: 'silent' },
  );
  for (const { sender_message_id: id } of batch)
    if (id !== null && !state.sends_running.has(id))
      state.sends_running.set(id, new Deferred<void>());
  host.publish_held_prompts_changed(state);
}
export function finish_sends(state: ConversationState, batch: readonly Message[]): void {
  for (const { sender_message_id: id } of batch) {
    if (id === null) continue;
    state.sends_running.get(id)?.resolve();
    state.sends_running.delete(id);
  }
}

function deprioritize_held(host: SqliteProcessConversationSystem, state: ConversationState): void {
  for (const message of state.held_prompts)
    host.start_admission.wait_if_unadmitted(message.sender_message_id);
}

export function mark_eligible_held(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (
    !['idle', 'draining'].includes(state.phase) ||
    state.dispatch_blocked ||
    state.waits_for_steer
  ) {
    deprioritize_held(host, state);
    return;
  }
  const head = leading_run_that_can_share_a_turn(queue_that_goes_out(host, state));
  for (const message of state.held_prompts)
    if (!head.some((next) => next.sender_message_id === message.sender_message_id))
      host.start_admission.wait_if_unadmitted(message.sender_message_id);
  host.start_admission.mark_eligible(head.map((message) => message.sender_message_id));
}

export function defer_start_drain(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (host.shutting_down || state.dispatch_blocked) return;
  host.deferred_start_conversations.add(state.record.conversation_id);
  if (host.deferred_start_timer !== null) return;
  host.deferred_start_timer = setTimeout(
    () => {
      host.deferred_start_timer = null;
      if (host.shutting_down) return;
      const pending = [...host.deferred_start_conversations].flatMap((identity) => {
        const current = host.conversations.get(identity);
        return current ? [current] : [];
      });
      host.deferred_start_conversations.clear();
      for (const current of pending) host.mark_eligible_held(current);
      pending.sort((first, second) => {
        const a = host.start_admission.priority(
          first.held_prompts.map((message) => message.sender_message_id),
        );
        const b = host.start_admission.priority(
          second.held_prompts.map((message) => message.sender_message_id),
        );
        return a[0] - b[0] || a[1] - b[1];
      });
      for (const current of pending) {
        const identity = current.record.conversation_id;
        if (host.deferred_start_preparing.has(identity)) {
          host.defer_start_drain(current);
          continue;
        }
        host.deferred_start_preparing.add(identity);
        void own_settlement(current, host.drain_held_prompts(current))
          .finally(() => {
            host.deferred_start_preparing.delete(identity);
          })
          .catch((error) =>
            console.error(`conversation ${identity} could not retry its deferred start`, error),
          );
      }
    },
    host.start_admission.poll_delay(1) * 1000,
  );
}

export function schedule_drain(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): void {
  if (host.shutting_down || state.restart_retired) return;
  host.deferred_start_conversations.delete(state.record.conversation_id);
  host.mark_eligible_held(state);
  void own_settlement(state, host.drain_held_prompts(state)).catch((error) =>
    console.error(
      `conversation ${state.record.conversation_id} could not drain held prompts`,
      error,
    ),
  );
}

export async function drain_held_prompts(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
): Promise<void> {
  if (host.shutting_down || state.restart_retired) return;
  host.require_runtime_ownership();
  if (host.execution_refusal(state.record.conversation_id) !== null) {
    deprioritize_held(host, state);
    return;
  }
  if (conversation_waits_for_deletion(state.record.conversation_id)) {
    if (state.held_prompts.length) host.defer_start_drain(state);
    return;
  }
  if (
    state.held_prompts.length &&
    host.options.store.start_admission_database.read((sql) =>
      recipient_is_closed(sql, state.record.conversation_id),
    )
  ) {
    deprioritize_held(host, state);
    return;
  }
  const taken = await state.lock.run(() => {
    if (state.restart_retired) return false;
    if (
      state.being_killed ||
      state.dispatch_blocked ||
      state.phase !== 'idle' ||
      queue_that_goes_out(host, state).length === 0 ||
      state.waits_for_steer
    )
      return false;
    set_phase(state, 'draining');
    return true;
  });
  if (!taken) {
    if (state.phase !== 'draining') deprioritize_held(host, state);
    return;
  }
  while (true) {
    const next = await state.lock.run(async () => {
      if (host.shutting_down || host.execution_refusal(state.record.conversation_id) !== null) {
        set_phase(state, 'idle');
        deprioritize_held(host, state);
        return null;
      }
      if (
        state.held_prompts.length &&
        conversation_waits_for_deletion(state.record.conversation_id)
      ) {
        set_phase(state, 'idle');
        host.defer_start_drain(state);
        return null;
      }
      const queue = queue_that_goes_out(host, state);
      if (state.being_killed || state.dispatch_blocked || queue.length === 0) {
        set_phase(state, 'idle');
        host.mark_eligible_held(state);
        return null;
      }
      const retry = queue[0]!.delivery_retry;
      if (retry && Date.now() < retry.after_ms) {
        set_phase(state, 'idle');
        deprioritize_held(host, state);
        host.defer_start_drain(state);
        return null;
      }
      const batch = leading_run_that_can_share_a_turn(queue);
      // Task notices enter the held line at event commit, also after a restart.
      register_held_automatic(host, state, batch);
      host.mark_eligible_held(state);
      if (!admit_messages(host, state, batch)) {
        set_phase(state, 'idle');
        host.defer_start_drain(state);
        return null;
      }
      try {
        await host.persist(state, () =>
          host.options.store.mark_held_sender_messages_leaving_queue(
            state.record.conversation_id,
            batch.flatMap((message) =>
              message.sender_message_id ? [message.sender_message_id] : [],
            ),
          ),
        );
        start_sends(host, state, batch);
        return {
          batch,
          reservation: await host.reserve_turn(
            state,
            false,
            batch.map((message) => message.sender_message_id),
          ),
        };
      } catch (error) {
        finish_sends(state, batch);
        set_phase(state, 'idle');
        for (const message of batch) host.hold_prompt(state, message);
        host.defer_start_drain(state);
        throw error;
      }
    });
    if (!next) return;
    const fate = await host.deliver_and_finalize(state, next.reservation, next.batch, true);
    if (fate instanceof PromptDeliveryStarted || fate instanceof PromptDeliveryUncertain) return;
  }
}

export async function record_events_transaction<T>(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  operation: (
    tx: import('../../core/database/contracts.ts').TransactionSql,
  ) => import('../record/contracts.ts').EventMutation<T>,
): Promise<T> {
  return host.write_admission.lease('save', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    const state = host.conversation_state(conversation_id);
    if (!state) throw new Error('conversation is absent');
    return own_settlement(
      state,
      state.lock.run(async () => {
        if (host.shutting_down) throw new DOMException('The operation was aborted', 'AbortError');
        const result = await contention_only_write(() =>
          host.options.store.transact_events(conversation_id, operation),
        );
        host.note_written(state, result.written);
        return result.value;
      }),
    );
  });
}

export async function record_message_to_owner(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: RecordMessageToOwnerOptions,
): Promise<void> {
  require_message_content(content);
  const state = host.conversation_state(conversation_id);
  if (!state) throw new Error('no such conversation');
  const message = () =>
    new MessageToOwnerEventPayload({
      ...options,
      content,
      sent_at_unix_milliseconds:
        options.sent_at_unix_milliseconds ?? Math.floor(host.unix_time_now() * 1000),
    });
  if (options.recording_receipt != null) {
    const receipt = options.recording_receipt;
    return own_settlement(
      state,
      contention_only_write(() => {
        if (host.shutting_down) throw new DOMException('The operation was aborted', 'AbortError');
        const result = host.options.store.transact_events(
          conversation_id,
          (tx) => {
            const previous =
              options.sender_message_id == null
                ? undefined
                : sender_event(tx, conversation_id, options.sender_message_id, 'ASC');
            if (previous !== undefined) {
              const payload = conversation_event_payload_from_canonical_json(
                previous.kind,
                previous.payload,
              );
              if (
                !(payload instanceof MessageToOwnerEventPayload) ||
                !isDeepStrictEqual(
                  [payload.content, payload.sender_label, payload.sender, payload.recipient],
                  [content, options.sender_label, options.sender, options.recipient],
                )
              )
                throw new Error('sender_message_id already names a different message');
              receipt.in_commit?.(tx, conversation_id, payload, null);
              return { value: undefined, payloads: [] };
            }
            return {
              value: undefined,
              payloads: [message()],
            };
          },
          { recording_receipt: receipt },
        );
        // Publish before this attempt yields, so later writes cannot overtake its event.
        host.note_written(state, result.written);
      }),
    );
  }
  return own_settlement(
    state,
    state.lock.run(async () => {
      if (options.sender_message_id != null) {
        const outcome = host.options.store.sender_message_outcome(
          conversation_id,
          options.sender_message_id,
        );
        if (outcome) {
          if (
            !(outcome.payload instanceof MessageToOwnerEventPayload) ||
            !isDeepStrictEqual(
              [
                outcome.payload.content,
                outcome.payload.sender_label,
                outcome.payload.sender,
                outcome.payload.recipient,
              ],
              [content, options.sender_label, options.sender, options.recipient],
            )
          )
            throw new Error('sender_message_id already names a different message');
          return;
        }
      }
      const rows = await host.persist(state, () =>
        host.options.store.append_events(conversation_id, [message()], {
          recording_receipt: options.recording_receipt,
        }),
      );
      host.note_written(state, rows);
    }),
  );
}

/** The sender's record of a message to another agent. Delivery already happened elsewhere. */
export async function record_message_to_agent(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  content: MessageContent,
  options: RecordMessageToAgentOptions,
): Promise<void> {
  require_message_content(content);
  const state = host.conversation_state(conversation_id);
  if (!state) throw new Error('no such conversation');
  return own_settlement(
    state,
    state.lock.run(async () => {
      const rows = await host.persist(state, () =>
        host.options.store.append_events(conversation_id, [
          new MessageToAgentEventPayload({ ...options, content }),
        ]),
      );
      host.note_written(state, rows);
    }),
  );
}
