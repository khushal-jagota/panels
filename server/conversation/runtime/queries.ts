import { open_message_ids } from '../../message_delivery/data/messages.ts';
import { is_task_notice } from '../logic/held_line.ts';
import { has_agent_program, same_turn, state_holds_work_in_flight } from './state.ts';
import type { TurnToken } from '../backends/contracts.ts';
import { open_start_command } from '../start_admission/index.ts';
import type { RunningTurn } from '../record/contracts.ts';
import { backend_supports_active_steering, HeldPrompt } from '../contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';

export function runtime_turn(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): RunningTurn | null {
  return host.conversations.get(conversation_id)?.running_turn ?? null;
}

export async function pending_permission_ask_ids(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<ReadonlySet<string>> {
  const state = host.conversation_state(conversation_id);
  host.options.require_signal_current?.();
  return new Set(state?.running_turn?.pending_permission_ask_ids ?? []);
}

export async function pending_user_input_request_ids(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<ReadonlySet<string>> {
  const state = host.conversation_state(conversation_id);
  host.options.require_signal_current?.();
  return new Set(state?.running_turn?.pending_user_input_questions.keys() ?? []);
}

export async function held_prompts(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<readonly HeldPrompt[]> {
  const state = host.conversation_state(conversation_id);
  if (!state) return [];
  return state.lock.run(() =>
    state.held_prompts
      .filter((message) => !is_task_notice(message))
      .map(
        (message) =>
          new HeldPrompt({
            ...message,
            held_prompt_id: message.sender_message_id!,
            sent_at_unix_milliseconds:
              message.sent_at_unix_milliseconds ?? message.accepted_at_unix_milliseconds,
          }),
      ),
  );
}

export async function sender_message_ids_awaiting_outcome(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<ReadonlySet<string>> {
  host.require_runtime_ownership();
  return new Set(
    host.options.store.start_admission_database.read((sql) =>
      open_message_ids(sql, conversation_id),
    ),
  );
}

/**
 * No reserved or running turn of its conversation is this one any more, and no program starts for
 * it. After a home restart, a start command can still wait for its machine without its turn.
 */
export function turn_is_over(host: SqliteProcessConversationSystem, turn: TurnToken): boolean {
  const state = host.conversations.get(turn.conversation_id);
  return (
    !same_turn(state?.reserved_turn?.token ?? null, turn) &&
    !same_turn(state?.running_turn?.token ?? null, turn) &&
    host.options.store.start_admission_database.read((sql) =>
      open_start_command(sql, turn.conversation_id),
    ) === null
  );
}

export async function agent_program_runs(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<boolean> {
  const state = host.conversations.get(conversation_id);
  return state !== undefined && (state.running_turn !== null || has_agent_program(state));
}

export function running_conversations(host: SqliteProcessConversationSystem): string[] {
  return [...host.conversations].flatMap(([id, state]) => (state.running_turn ? [id] : []));
}

/** Also a program that starts now, that waits idle, or whose end is not known. */
export function conversations_with_a_program(host: SqliteProcessConversationSystem): string[] {
  return [...host.conversations].flatMap(([id, state]) =>
    state.child ||
    state.preparing_child ||
    state.child_is_quarantined ||
    state.reserved_turn ||
    state.running_turn ||
    state.sends_running.size
      ? [id]
      : [],
  );
}

export function any_turn_runs(host: SqliteProcessConversationSystem): boolean {
  return [...host.conversations.values()].some((state) => state.running_turn !== null);
}

export async function is_running(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<boolean> {
  host.require_runtime_ownership();
  const state = host.conversations.get(conversation_id);
  host.options.require_signal_current?.();
  return state?.running_turn != null;
}

export function supports_active_steering(
  host: SqliteProcessConversationSystem,
  backend_key: BackendInstanceId,
): boolean {
  return backend_supports_active_steering(host.options.backend_registry, backend_key);
}

export async function has_pending_permission_ask(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<boolean> {
  host.require_runtime_ownership();
  const state = host.conversations.get(conversation_id);
  host.options.require_signal_current?.();
  return (state?.running_turn?.pending_permission_ask_ids.size ?? 0) > 0;
}

export async function has_pending_user_input(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<boolean> {
  host.require_runtime_ownership();
  const state = host.conversations.get(conversation_id);
  host.options.require_signal_current?.();
  return (state?.running_turn?.pending_user_input_questions.size ?? 0) > 0;
}

export function workspace_activity(
  host: SqliteProcessConversationSystem,
): 'idle' | 'busy' | 'unknown' {
  if (host.shutting_down || host.write_admission.sealed) return 'unknown';
  if (host.write_admission.active) return 'busy';
  for (const state of host.conversations.values())
    if (state_holds_work_in_flight(state)) return 'busy';
  return host.options.store.read_live_background_task_ids().size > 0 ? 'busy' : 'idle';
}
