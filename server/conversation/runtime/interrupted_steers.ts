/**
 * An agent takes a steer before it reads it. An interrupt drops the ones that it still holds, so
 * the record says delivered for a message that nobody read. The agent's answer to the interrupt
 * names them: each goes back into the queue, as a late steer does. Without that answer the record
 * says that the delivery is uncertain, and nothing is sent again.
 */
import type { WireValue } from '../../executor/contracts.ts';
import { Deferred } from '../../core/deferred.ts';
import { observe_promise } from '../../core/promise_observer.ts';
import { RecipientDeliveryStale } from '../../message_delivery/contracts.ts';
import {
  delivered_steer,
  require_recipient_target,
  steers_without_proof_of_reading,
  turn_has_steers,
} from '../../message_delivery/data/recipient_deliveries.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import type { TurnToken } from '../backends/contracts.ts';
import { CANCELLED_TURN_ENDING_TIMEOUT_SECONDS } from './configuration.ts';
import type { Message } from './contracts.ts';
import { hold_unread_steer } from './controls.ts';
import { discarded_row, uncertain_row } from './messages.ts';
import { own_settlement, type ConversationState } from './state.ts';
import { acquire_after_steers, type LockLease } from './synchronization.ts';

/**
 * Holds the queue until the agent says which steers it did not read, so a message that was queued
 * later cannot pass them. A machine that does not answer holds it only for the usual wait.
 */
export function await_unread_steers(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
  command_id: string,
): void {
  if (!turn_has_steers(host.options.store.start_admission_database, turn)) return;
  const answered = new Deferred<void>();
  state.cancelled_steers.set(command_id, { answered, discard: state.being_killed });
  if (state.being_killed) return;
  const task = observe_promise(answered.promise, CANCELLED_TURN_ENDING_TIMEOUT_SECONDS * 1000).then(
    () => {
      if (!state.late_steers.delete(task) || host.shutting_down) return;
      host.schedule_drain(state);
    },
  );
  state.late_steers.add(task);
}

/** The cancel has its result, or never reached the machine. The queue can move again. */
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
  if (!discard)
    try {
      database.read((sql) =>
        require_recipient_target(
          sql,
          `${state.record.conversation_id}:${message.sender_message_id}`,
        ),
      );
    } catch (error) {
      if (!(error instanceof RecipientDeliveryStale)) throw error;
      discard = true;
    }
  const written = await host.persist(state, () =>
    host.options.store.append_events(state.record.conversation_id, [
      uncertain_row(message, 'steer'),
      // A new conversation or a restarted Worker drops its queue, and the row says so.
      ...(discard ? [discarded_row(message)] : []),
    ]),
  );
  // The chat reads the row after the message waits, so it never shows the uncertain step.
  if (!discard) hold_unread_steer(host, state, message);
  host.note_written(state, written);
}

/**
 * The turn stopped and the agent gave no list. A steer that the agent provably read stays
 * delivered. It can hold each other one unread, so those are uncertain.
 */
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
