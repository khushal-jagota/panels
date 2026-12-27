/** An agent takes a steer before it reads it, and an interrupt drops the ones that it still holds. */
import type { WireValue } from '../../executor/contracts.ts';
import { Deferred } from '../../core/deferred.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { RecipientDeliveryStale } from '../../message_delivery/contracts.ts';
import {
  delivered_steer,
  queue_message,
  require_message_target_of,
  steers_without_proof_of_reading,
  turn_has_steers,
} from '../../message_delivery/data/messages.ts';
import { PromptQueueReason } from '../contracts.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { TurnToken } from '../backends/contracts.ts';
import { release_proven_stop } from './cancellations.ts';
import { CANCELLED_TURN_ENDING_TIMEOUT_SECONDS } from './configuration.ts';
import type { Message } from './contracts.ts';
import { discarded_row, uncertain_row } from './messages.ts';
import { own_settlement, type ConversationState } from './state.ts';
import { acquire_after_steers, type LockLease } from './synchronization.ts';

/** Holds the queue until the agent answers, so a later message cannot pass a returned steer. */
export function await_unread_steers(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  command_id: string,
): void {
  if (!turn_has_steers(host.options.store.start_admission_database, turn)) return;
  const answered = new Deferred<void>();
  // A move waits for this answer and takes the steer along.
  const discard = state.being_killed && !state.moving;
  state.cancelled_steers.set(command_id, { answered, discard });
  if (discard) return;
  const task = observe_promise(answered.promise, CANCELLED_TURN_ENDING_TIMEOUT_SECONDS * 1000).then(
    () => {
      if (!state.unread_answers.delete(task) || host.shutting_down) return;
      host.schedule_drain(state);
    },
  );
  state.unread_answers.add(task);
}

export function release_unread_steers(state: ConversationState, command_id: string): void {
  state.cancelled_steers.get(command_id)?.answered.resolve();
  state.cancelled_steers.delete(command_id);
}

export async function settle_cancelled_steers(
  host: SqliteProcessConversationSystem,
  command: WireValue<'ChildCommand'>,
  outcome: WireValue<'CommandOutcome'>,
): Promise<void> {
  const turn = command.turn;
  const state = host.conversation_state_for_admitted_remote_acknowledgement(
    command.child.conversation_id,
  );
  if (state === null || turn === null) return;
  const { unread_steers, reason } = outcome.result;
  await own_settlement(
    state,
    (async () => {
      const lease = await lease_after_ending(state);
      try {
        if (Array.isArray(unread_steers)) {
          const discard = state.cancelled_steers.get(command.command_id)?.discard ?? false;
          for (const steer_id of unread_steers)
            await return_steer(host, state, turn, String(steer_id), discard);
        } else if (reason !== 'cancel_turn_no_longer_active')
          await doubt_unproven_steers(host, state, turn);
        // After the returned steers, so that no later message passes them.
        release_proven_stop(host, state, command.command_id);
      } finally {
        lease.release();
        release_unread_steers(state, command.command_id);
      }
      if (!host.shutting_down) host.schedule_drain(state);
    })(),
  );
}

/** The answer can come before the core records that the turn ended. A steer goes back after that. */
async function lease_after_ending(state: ConversationState): Promise<LockLease> {
  while (true) {
    const lease = await acquire_after_steers(state, undefined, { admitted_settlement: true });
    if (state.phase !== 'ending' || state.closing) return lease;
    lease.release();
    await state.phase_settled.promise;
  }
}

async function return_steer(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  steer_id: string,
  discard: boolean,
): Promise<void> {
  const database = host.options.store.start_admission_database;
  // A steer that already went back has a new attempt, so a repeated answer finds nothing.
  const message = delivered_steer(database, turn, steer_id);
  if (message === null) return;
  // The stop of a move closed its agent. A steer that is named in time gets its target with the
  // rest of the queue. A later one is for a conversation that possibly has no agent any more.
  if (!discard && !state.stop_waits_for_steers)
    try {
      database.read((sql) =>
        require_message_target_of(sql, state.record.conversation_id, message.sender_message_id),
      );
    } catch (error) {
      if (!(error instanceof RecipientDeliveryStale)) throw error;
      discard = true;
    }
  const { conversation_id } = state.record;
  const returned = {
    ...message,
    recording_receipt: null,
    queue_reason: PromptQueueReason.steer_refused,
  };
  // It waits again in the same write, because a home that stops after the uncertain row alone
  // never finds it.
  const written = await host.persist(state, () =>
    discard
      ? host.options.store.append_events(conversation_id, [
          uncertain_row(message, 'steer'),
          discarded_row(message),
        ])
      : host.options.store.append_events(conversation_id, [uncertain_row(message, 'steer')], {
          recording_receipt: {
            sender_id: conversation_id,
            submission_id: message.sender_message_id!,
            in_commit: (tx) => queue_message(tx, conversation_id, returned),
          },
        }),
  );
  // The chat reads the row after the message waits, so it never shows the uncertain step.
  if (!discard) host.hold_prompt(state, returned);
  host.note_written(state, written);
}

export async function doubt_unproven_steers(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
): Promise<void> {
  const messages: readonly Message[] = steers_without_proof_of_reading(
    host.options.store.start_admission_database,
    turn,
  );
  if (messages.length === 0) return;
  const written = await host.persist(state, () =>
    host.options.store.append_events(
      state.record.conversation_id,
      messages.map((message) => uncertain_row(message, 'steer')),
    ),
  );
  host.note_written(state, written);
}
