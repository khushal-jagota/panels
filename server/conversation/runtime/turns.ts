/** Turn attempts, request revocation, and turn endings. */
import { ConversationState, cancel_no_turn_fallback, turn_is_maintenance } from './state.ts';
import type { TurnToken } from '../backends/contracts.ts';
import type { LifecycleFact } from '../record/lifecycle.ts';
import type { RuntimeMutation } from './contracts.ts';
import { LifecycleKind as K, LifecycleStatus as S } from '../record/lifecycle.ts';
import { randomUUID } from 'node:crypto';
import type { RunningTurn, StoredConversationEvent } from '../record/contracts.ts';
import { interpret_backend_event } from '../logic/backend_events.ts';
import { TurnEnded } from '../backends/contracts.ts';
import { TurnEndedEventPayload } from '../events.ts';
import { field_mutation } from './save_attempt.ts';
import { doubt_unproven_steers } from './interrupted_steers.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

export async function begin_attempt(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  token: TurnToken,
  operation: LifecycleFact['operation'],
  provider_identity: string | null = null,
  related: readonly LifecycleFact[] = [],
  mutations: readonly RuntimeMutation[] = [],
): Promise<LifecycleFact> {
  const attempt: LifecycleFact = {
    kind: K.attempt,
    identity: randomUUID().replaceAll('-', ''),
    turn_number: token.turn_number,
    operation,
    status: S.intent,
    provider_identity,
  };
  await host.persist(
    state,
    () =>
      host.options.store.transition_lifecycle(state.record.conversation_id, [attempt, ...related]),
    mutations,
  );
  return attempt;
}

export async function revoke_turn_requests(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  running: RunningTurn,
): Promise<void> {
  const facts = host.options.store
    .open_requests(state.record.conversation_id)
    .filter((fact) => fact.turn_number === running.token.turn_number)
    .map((fact) => ({ ...fact, status: S.unavailable }));
  await host.persist(state, () =>
    host.options.store.transition_lifecycle(state.record.conversation_id, facts),
  );
  running.callbacks_revoked = true;
}

export interface TurnEndingOptions {
  readonly saved_session_missing?: boolean;
}
export async function end_turn(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  running: RunningTurn,
  ending: import('../events.ts').ConversationTurnEnding,
  error: string | null,
  cancel_fact: LifecycleFact | null = null,
  { saved_session_missing = false }: TurnEndingOptions = {},
): Promise<StoredConversationEvent | null> {
  if (running.ended) return null;
  cancel_no_turn_fallback(state);
  await host.revoke_turn_requests(state, running);
  // A home restart can adopt a turn before any acceptance is saved. It is still at intent.
  const start_never_recorded = host.options.store.is_at_intent(
    state.record.conversation_id,
    K.turn,
    String(running.token.turn_number),
  );
  // Before the ending: it can open the next attempt of a step, which takes the unread notes. An
  // accepted cancel brings the agent's own answer later.
  if (ending === 'interrupted' && cancel_fact?.status !== S.accepted)
    await doubt_unproven_steers(host, state, running.token);
  const interpreted = interpret_backend_event(
    running.token,
    new TurnEnded({ ending, error_summary: error }),
    running,
    host.options.store.open_requests(state.record.conversation_id),
  );
  const payloads = saved_session_missing
    ? interpreted.payloads.map((payload) =>
        payload instanceof TurnEndedEventPayload
          ? new TurnEndedEventPayload({ ...payload, saved_session_missing })
          : payload,
      )
    : interpreted.payloads;
  const written = await host.persist(
    state,
    () =>
      host.options.store.append_turn_ending(state.record.conversation_id, payloads, {
        lifecycle: [
          // Only a turn with a recorded start can fail or be interrupted. The event still tells why.
          start_never_recorded
            ? { ...interpreted.lifecycle[0], status: S.unavailable }
            : interpreted.lifecycle[0],
          ...(cancel_fact ? [cancel_fact] : []),
          ...interpreted.lifecycle.slice(1),
        ],
        agent_activity: !turn_is_maintenance(running),
        automatic_compaction_confirmed: running.compaction_confirmed,
        working_turn_compaction_confirmed:
          running.compaction_confirmed && !running.automatic_compaction,
        automatic_compaction_result: interpreted.compaction_result,
      }),
    [
      field_mutation(running, 'ended', true),
      field_mutation(running, 'pending_permission_ask_ids', new Set()),
      field_mutation(running, 'pending_user_input_questions', new Map()),
      field_mutation(running, 'pending_user_input_can_decline', new Set()),
      field_mutation(running, 'answering_request_ids', new Set()),
      field_mutation(running, 'permission_provider_ids', new Map()),
      field_mutation(running, 'user_input_provider_ids', new Map()),
      field_mutation(state, 'last_ended_turn_token', running.token),
      field_mutation(
        state,
        'last_ended_turn_was_automatic_compaction',
        running.automatic_compaction,
      ),
      field_mutation(state, 'running_turn', null),
    ],
  );
  host.note_written(state, written);
  // The saved record owns activity time and the compaction marks. Memory reads it back.
  if (written.length > 0)
    state.record =
      host.options.store.read_conversation(state.record.conversation_id) ?? state.record;
  if (!host.shutting_down) host.options.emit_change?.();
  return written[written.length - 1] ?? null;
}
