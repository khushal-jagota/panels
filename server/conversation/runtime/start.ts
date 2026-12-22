/** Conversation starts and automatic start admission. */
import type { StartRequest } from '../start_admission/contracts.ts';
import { ConversationState, has_agent_program } from './state.ts';
import type { Message } from './contracts.ts';
import type { TurnToken } from '../backends/contracts.ts';
import type { ConversationStartRequest } from '../contracts.ts';
import { resolve_conversation_start_request } from '../logic/conversation_start_resolution.ts';
import type { SqliteProcessConversationSystem } from '../system.ts';
import { conversation_machine_id } from '../../machines/conversation_machine.ts';
import { machine_was_away_since } from '../../tickets/locale_configuration.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';

export async function automatic_start_request(
  host: SqliteProcessConversationSystem,
  identity: string,
  conversation_id: string,
): Promise<StartRequest> {
  host.require_runtime_ownership();
  return host.options.store.automatic_start_request(identity, conversation_id);
}

function brings_user_decision(message: Message): boolean {
  return message.step_decisions?.some((decision) => decision.decided_by.kind === 'owner') === true;
}

/**
 * A place is only for the start of an agent program, and a program that runs needs none. What the
 * User writes never waits behind an automatic message of the same conversation. His decision
 * starts at once, unless it waited for its machine.
 */
export function admit_messages(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  messages: readonly Message[],
): boolean {
  const starts = host.start_admission;
  const identities = messages.map((message) => message.sender_message_id);
  if (has_agent_program(state)) {
    starts.pass_without_place(identities);
    return true;
  }
  for (const message of messages)
    if (brings_user_decision(message))
      starts.user_decided(message.sender_message_id, {
        waited_for_machine: waited_for_machine(host, state, message),
      });
  if ([...messages, ...state.held_prompts].some((message) => message.sender?.kind === 'owner'))
    starts.user_wrote(identities);
  return starts.begin_queued(identities);
}

/** A held message knows since when it waits. */
function waited_for_machine(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  message: Message,
): boolean {
  const held_at = message.held_prompt_id ? message.snapshot_sent_at_unix_milliseconds : 0;
  if (!held_at) return false;
  return host.options.store.start_admission_database.read((sql) =>
    machine_was_away_since(
      sql,
      held_at,
      conversation_machine_id(sql, state.record.conversation_id) ?? HOME_MACHINE_ID,
    ),
  );
}

/** After a restart, held automatic messages ask for a place again. No sender means automatic. */
export function register_held_automatic(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  messages: readonly Message[],
): void {
  for (const message of messages) {
    const id = message.sender_message_id;
    if (id === null || message.sender !== null || host.start_admission.has_requests([id])) continue;
    host.start_admission.register_queued(
      host.options.store.automatic_start_request(id, state.record.conversation_id),
    );
    host.start_admission.handoff(id);
  }
}

export function accept_automatic_start(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  turn: TurnToken,
): Promise<void> {
  return host.persist(state, () =>
    host.start_admission.accept(host.options.store.start_admission_database, turn),
  );
}

export function settle_automatic_ids(
  host: SqliteProcessConversationSystem,
  state: ConversationState,
  identities: Iterable<string | null>,
): Promise<void> {
  const keys = [...identities];
  if (!host.start_admission.has_requests(keys)) return Promise.resolve();
  return host.persist(state, () =>
    host.start_admission.settle_ids(host.options.store.start_admission_database, keys),
  );
}

export async function start_conversation(
  host: SqliteProcessConversationSystem,
  request: ConversationStartRequest,
): Promise<void> {
  return host.write_admission.lease('send', async (admitted) => {
    if (!admitted) throw host.write_admission.refusal();
    host.require_runtime_ownership();
    const refusal = host.admission_refusal(request.conversation_id);
    if (refusal !== null) throw refusal;
    const resolved = resolve_conversation_start_request(request);
    // The record is the first effect, before an in-memory identity can exist.
    const record = host.options.store.create_conversation(resolved, request.machine_id);
    if (!host.conversations.has(record.conversation_id)) {
      const state = new ConversationState(record);
      state.local_child_retirement_proven = true;
      state.custody_ready = Promise.resolve();
      host.conversations.set(record.conversation_id, state);
    }
  });
}
