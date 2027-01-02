/** What home does with a message that it accepted before a restart, or whose answer came late. */
import { supervisor_agent_key, supervisor_with_id } from '../managers/supervisors.ts';
import { steer_never_arrived } from '../executor/data/mailbox.ts';
import { decode_json } from '../executor/protocol.ts';
import type { WireValue } from '../executor/contracts.ts';
import {
  DEFAULT_DELIVERY_MODE,
  PromptDeliveryMode,
  PromptDeliveryRefusalReason as R,
  PromptDeliveryRefused,
  PromptQueueReason,
} from '../conversation/contracts.ts';
import type { ConversationEventPayload } from '../conversation/events.ts';
import { Deferred } from '../core/deferred.ts';
import { recorded_failure_detail } from '../conversation/logic/backend_events.ts';
import { read_safe_backend_failure } from '../conversation/backends/safe_failures.ts';
import type { Message } from '../conversation/runtime/contracts.ts';
import { settle_cancelled_steers } from '../conversation/runtime/interrupted_steers.ts';
import {
  discarded_row,
  prompt_row,
  refused_row,
  uncertain_row,
} from '../conversation/runtime/messages.ts';
import { resume_accepted } from '../conversation/runtime/send.ts';
import type { SqliteProcessConversationSystem } from '../conversation/system.ts';
import { release_admission_leases } from '../runtime/admission_locks.ts';
import { conversation_link_lock } from '../runtime/conversation_start.ts';
import { DELIVERY_RETRY_DELAYS_MS, RecipientDeliveryStale } from './contracts.ts';
import {
  conversations_with_queues,
  decode_message,
  drop_settled_words,
  message_row,
  messages_of_command,
  read_steer_file_preparation,
  require_message_target,
  settle_message_without_row,
  type MessageRow,
} from './data/messages.ts';
import { own_recipient_delivery } from './lifetime.ts';

type OpenMessage = MessageRow & { conversation_id: string; payload: string };

/** What the commands of the current try prove. Elapsed time and equal words prove nothing. */
type Proof =
  | { readonly kind: 'none' | 'unfinished' }
  | { readonly kind: 'unknown'; readonly safe_reason: string | null; readonly replaced: boolean }
  | { readonly kind: 'accepted'; readonly mode: PromptDeliveryMode }
  | {
      readonly kind: 'never_arrived';
      readonly steer: boolean;
      readonly safe_reason: string | null;
      /** A child that asks to be replaced has not failed to start. */
      readonly asked_for_new_child: boolean;
    };
function proof_of_delivery(host: SqliteProcessConversationSystem, row: OpenMessage): Proof {
  const commands = host.options.store.start_admission_database.read((sql) =>
    sql.all<{ operation: string; state: string; command_json: string; outcome_json: string }>(
      "SELECT c.operation,c.state,c.command_json,c.outcome_json FROM message_commands l JOIN executor_commands c USING(command_id) WHERE l.message_order=? AND l.attempt_id=? AND c.operation IN ('write_prompt','steer') ORDER BY c.command_sequence",
      [row.message_order, row.attempt_id],
    ),
  );
  if (commands.length === 0) return { kind: 'none' };
  // The observer of the command, or its late result, comes back here.
  if (commands.some(({ state }) => state === 'waiting' || state === 'delivered'))
    return { kind: 'unfinished' };
  const outcomes = commands.map((command) => ({
    command,
    outcome: JSON.parse(command.outcome_json ?? '{}').child_outcome as
      WireValue<'CommandOutcome'> | undefined,
  }));
  const accepted = outcomes.find(
    ({ outcome }) =>
      outcome?.disposition === 'succeeded' &&
      ['prompt_accepted', 'steer_accepted'].includes(String(outcome.result.kind)),
  );
  if (accepted) {
    const { child_command } = decode_json(accepted.command.command_json, 'MailboxCommand');
    return {
      kind: 'accepted',
      mode:
        child_command?.arguments.kind === 'write_prompt'
          ? child_command.arguments.mode
          : PromptDeliveryMode.steer,
    };
  }
  const safe_reason =
    outcomes
      .map(({ outcome }) => read_safe_backend_failure(outcome?.result.error_message))
      .find((known) => known !== null)?.sentence ?? null;
  return outcomes.every(({ outcome }) => steer_never_arrived(outcome ?? null))
    ? {
        kind: 'never_arrived',
        steer: commands.every(({ operation }) => operation === 'steer'),
        safe_reason,
        asked_for_new_child: outcomes.some(
          ({ outcome }) => outcome?.result.error_type === 'NeedsRebind',
        ),
      }
    : {
        kind: 'unknown',
        safe_reason,
        replaced: outcomes.some(
          ({ outcome }) => outcome?.result.reason === 'executor_process_replaced',
        ),
      };
}

/** Write the outcome in the chat, unless another try or a stronger proof came first. */
async function record_outcome(
  host: SqliteProcessConversationSystem,
  row: OpenMessage,
  message: Message,
  payload: ConversationEventPayload,
): Promise<void> {
  const state = host.conversation_state(row.conversation_id)!;
  await state.lock.run(async () => {
    const current = host.options.store.start_admission_database.read((sql) =>
      message_row(sql, row.conversation_id, row.message_id),
    );
    if (current?.attempt_id !== row.attempt_id) return;
    if (!['waiting', 'sending', 'uncertain'].includes(current.state)) return;
    const written = await host.persist(state, () =>
      host.options.store.append_events(row.conversation_id, [payload], {
        owner_read_through_sequence:
          message.sender?.kind === 'owner' &&
          (payload.kind === 'prompt' || message.acknowledge_owner_on_failure)
            ? message.owner_read_through_sequence
            : null,
      }),
    );
    host.note_written(state, written);
  });
}

async function recover(host: SqliteProcessConversationSystem, row: OpenMessage): Promise<void> {
  if (host.shutting_down) return;
  const database = host.options.store.start_admission_database;
  const state = host.conversation_state(row.conversation_id);
  if (state === null)
    return settle_message_without_row(
      database,
      row.conversation_id,
      row.message_id,
      new PromptDeliveryRefused({ refusal_reason: R.no_such_conversation }),
    );
  const proof = row.state === 'waiting' ? null : proof_of_delivery(host, row);
  if (proof?.kind === 'unfinished') return;
  if (row.state === 'uncertain' && proof?.kind !== 'accepted') return;
  const message = database.read((sql) => decode_message(sql, row.conversation_id, row.payload));
  const mode = message.requested_mode ?? DEFAULT_DELIVERY_MODE;
  if (proof?.kind === 'accepted')
    return record_outcome(host, row, message, prompt_row(message, proof.mode));
  const retry = message.retry_lost_answer && (proof?.kind === 'unknown' || proof?.kind === 'none');
  if (!retry && proof !== null && (proof.kind !== 'never_arrived' || !proof.steer))
    return record_outcome(
      host,
      row,
      message,
      proof.kind === 'never_arrived'
        ? refused_row(
            message,
            mode,
            proof.safe_reason !== null && !proof.asked_for_new_child
              ? R.backend_did_not_start
              : R.write_to_backend_failed,
            proof.safe_reason,
          )
        : uncertain_row(
            message,
            mode,
            (proof.kind === 'unknown' ? proof.safe_reason : null) ?? 'delivery uncertain',
          ),
    );
  if (
    retry &&
    database.read((sql) =>
      sql.get(
        `SELECT 1 FROM message_commands l JOIN executor_commands c USING(command_id)
     JOIN conversation_turn_cancellations t ON t.conversation_id=c.conversation_id AND t.turn_number=c.turn_number
     WHERE l.message_order=? AND l.attempt_id=? AND c.operation='write_prompt'
       AND t.reason='explicit_interrupt'`,
        [row.message_order, row.attempt_id],
      ),
    )
  )
    return record_outcome(host, row, message, discarded_row(message));
  const failures = (message.delivery_retry?.failures ?? 0) + 1;
  // An answered command can leave its old agent quarantined. Wait for proof of its stop before starting another.
  if (
    retry &&
    state.delivery_uncertain &&
    state.child_is_quarantined &&
    state.child &&
    state.retained_child_reference &&
    !state.being_killed
  )
    host.discard_child(state, state.child);
  if (retry && failures > DELIVERY_RETRY_DELAYS_MS.length) {
    const reason =
      proof.kind === 'unknown' && proof.replaced
        ? 'The machine process ended before it confirmed delivery.'
        : 'The agent did not confirm delivery after three attempts.';
    await record_outcome(
      host,
      row,
      message,
      refused_row(
        message,
        mode,
        R.write_to_backend_failed,
        (proof.kind === 'unknown' && proof.safe_reason) || reason,
      ),
    );
    host.schedule_drain(state);
    return;
  }
  const file_failure = row.state === 'waiting' ? failed_file_preparation(host, row) : null;
  if (file_failure !== null)
    return record_outcome(
      host,
      row,
      message,
      refused_row(
        message,
        PromptDeliveryMode.steer,
        R.write_to_backend_failed,
        recorded_failure_detail(file_failure) ?? undefined,
      ),
    );
  try {
    database.read((sql) => require_message_target(sql, row.message_order));
    if (proof === null) return await resume_accepted(host, state, message);
    // A withdrawal, a correction or a late answer can win while we wait for this lock.
    await state.lock.run(() => {
      const current = database.read((sql) => message_row(sql, row.conversation_id, row.message_id));
      if (current?.attempt_id !== row.attempt_id || current.state !== 'sending') return;
      database.read((sql) => require_message_target(sql, row.message_order));
      host.hold_prompt(
        state,
        retry
          ? {
              ...message,
              delivery_retry: {
                failures,
                after_ms: Date.now() + DELIVERY_RETRY_DELAYS_MS[failures - 1]!,
              },
            }
          : { ...message, queue_reason: PromptQueueReason.steer_refused },
      );
    });
    release_admission_leases();
    host.schedule_drain(state);
  } catch (error) {
    if (!(error instanceof RecipientDeliveryStale)) throw error;
    await record_outcome(
      host,
      row,
      message,
      refused_row(message, mode, R.no_such_conversation, error.message),
    );
  }
}
/** A file that the machine could not get refuses its steer, also when the turn ended since. */
function failed_file_preparation(
  host: SqliteProcessConversationSystem,
  row: OpenMessage,
): string | null {
  const preparation = host.options.store.start_admission_database.read((sql) =>
    read_steer_file_preparation(sql, row),
  );
  const outcome = JSON.parse(preparation?.outcome_json ?? '{}').child_outcome;
  return outcome?.disposition === 'refused' &&
    outcome.result?.error_type === 'PromptWriteRefused' &&
    typeof outcome.result.error_message === 'string'
    ? outcome.result.error_message
    : null;
}

/** The lock that a send to this recipient holds. */
function recipient_lock(row: OpenMessage) {
  return conversation_link_lock(
    row.recipient_kind === 'ticket'
      ? `ticket:${row.recipient_id}`
      : row.recipient_kind === 'chief' || row.recipient_kind === 'manager'
        ? `agent:${supervisor_agent_key(supervisor_with_id(row.recipient_id))}`
        : `conversation:${row.conversation_id}`,
  );
}
/** A cold disk needs many seconds for all commands of a big home, so other work runs between reads. */
const COMMANDS_IN_ONE_READ = 100;
const let_other_work_run = () => new Promise<void>((resolve) => setImmediate(resolve));
interface SavedAnswer {
  readonly command_json: string;
  readonly outcome_json: string;
}
/** The search does not use the cancel records, because a cancel from before that table has none. */
function answers_with_unread_steers(
  host: SqliteProcessConversationSystem,
  commands: string,
  parameters: readonly (string | number)[],
): SavedAnswer[] {
  return host.options.store.start_admission_database.read((sql) =>
    sql.all<SavedAnswer>(
      `SELECT DISTINCT c.command_json,c.outcome_json FROM executor_commands c
        CROSS JOIN json_each(c.outcome_json,'$.child_outcome.result.unread_steers') u
        CROSS JOIN executor_commands s ON s.command_id=u.value AND s.operation='steer'
          AND s.conversation_id=c.conversation_id AND s.turn_number=c.turn_number
        CROSS JOIN message_commands l ON l.command_id=s.command_id
        CROSS JOIN messages m ON m.message_order=l.message_order AND m.attempt_id=l.attempt_id
          AND m.state='delivered'
        WHERE ${commands} AND c.operation='cancel_running_turn' AND c.state='finished'
        ORDER BY c.command_sequence`,
      [...parameters],
    ),
  );
}
async function return_steers(
  host: SqliteProcessConversationSystem,
  answers: readonly SavedAnswer[],
): Promise<void> {
  for (const { command_json, outcome_json } of answers)
    await settle_cancelled_steers(
      host,
      decode_json(command_json, 'MailboxCommand').child_command!,
      decode_json(outcome_json, 'CommandResult').child_outcome!,
    );
}
/**
 * An agent answers a Stop with the steers that it did not read, and home returns them. A home that
 * stopped between the two returns them here. A returned steer has a new attempt, so it is not
 * found again.
 */
async function return_steers_of_saved_answers(
  host: SqliteProcessConversationSystem,
  other_searches: Promise<void>,
) {
  const newest = host.options.store.start_admission_database.read(
    (sql) =>
      sql.get<{ sequence: number | null }>(
        'SELECT MAX(command_sequence) AS sequence FROM executor_commands',
      )!.sequence,
  );
  for (let last = newest ?? 0; last > 0; last -= COMMANDS_IN_ONE_READ) {
    await return_steers(
      host,
      answers_with_unread_steers(host, 'c.command_sequence>? AND c.command_sequence<=?', [
        last - COMMANDS_IN_ONE_READ,
        last,
      ]),
    );
    await other_searches;
    await let_other_work_run();
    if (host.shutting_down) return;
  }
}
interface ConversationSearch {
  readonly row: OpenMessage;
  /** Settles when the unread steers of the conversation are back in its queue. */
  readonly steers_returned: Deferred<void>;
}
/** The unread steers of one conversation, from all its commands. */
async function find_unread_steers(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
): Promise<SavedAnswer[]> {
  const answers: SavedAnswer[] = [];
  if (host.shutting_down) return answers;
  const sequences = host.options.store.start_admission_database
    .read((sql) =>
      sql.all<{ command_sequence: number }>(
        "SELECT command_sequence FROM executor_commands WHERE conversation_id=? AND state='finished'",
        [conversation_id],
      ),
    )
    .map((command) => command.command_sequence);
  for (let at = 0; at < sequences.length && !host.shutting_down; at += COMMANDS_IN_ONE_READ) {
    answers.push(
      ...answers_with_unread_steers(
        host,
        'c.command_sequence IN (SELECT value FROM json_each(?))',
        [JSON.stringify(sequences.slice(at, at + COMMANDS_IN_ONE_READ))],
      ),
    );
    await let_other_work_run();
  }
  return answers;
}
async function return_steers_before_other_messages(
  host: SqliteProcessConversationSystem,
  searches: Iterable<ConversationSearch>,
): Promise<void> {
  for (const { row, steers_returned } of searches) {
    let answers: readonly SavedAnswer[] = [];
    try {
      answers = await find_unread_steers(host, row.conversation_id);
    } catch (error) {
      console.error('Unread messages of an interrupt were not found', error);
    }
    // A return can wait for its conversation. The other conversations do not wait for that.
    void own_recipient_delivery(host, () => return_steers(host, answers))
      .catch((error) => console.error('Unread messages of an interrupt were not returned', error))
      .finally(() => steers_returned.resolve());
  }
}
const is_in_no_queue = (row: MessageRow) =>
  ['sending', 'uncertain'].includes(row.state) ||
  (row.state === 'waiting' && row.queue_order === null);
/** A send can take the message, or end it, while this waits for the lock. That send owns it. */
async function resume(
  host: SqliteProcessConversationSystem,
  { conversation_id, message_id }: OpenMessage,
) {
  if (host.conversation_state(conversation_id)?.sends_running.has(message_id)) return;
  const row = host.options.store.start_admission_database.read((sql) =>
    message_row(sql, conversation_id, message_id),
  );
  if (row !== undefined && is_in_no_queue(row)) await recover(host, row as OpenMessage);
}
export function resume_recipient_deliveries(host: SqliteProcessConversationSystem): void {
  const database = host.options.store.start_admission_database;
  database.write(drop_settled_words);
  const rows = database.read((sql) =>
    sql.all<OpenMessage>(
      "SELECT * FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain') ORDER BY +message_order",
    ),
  );
  // An uncertain message is settled, and a home keeps many of them.
  const searches = new Map<string, ConversationSearch>();
  for (const row of rows)
    if (row.state !== 'uncertain' && !searches.has(row.conversation_id))
      searches.set(row.conversation_id, { row, steers_returned: new Deferred<void>() });
  for (const row of rows.filter(is_in_no_queue))
    void own_recipient_delivery(host, () =>
      recipient_lock(row).run(async () => {
        await searches.get(row.conversation_id)?.steers_returned.promise;
        await resume(host, row);
      }),
    ).catch((error) => console.error('Recipient delivery recovery failed', error));
  // After the messages that were not placed, so that they keep their order.
  for (const conversation_id of database.read(conversations_with_queues)) {
    const state = host.conversation_state(conversation_id);
    if (state === null) continue;
    const { row, steers_returned } = searches.get(conversation_id)!;
    state.unread_answers.add(steers_returned.promise);
    void own_recipient_delivery(host, async () => {
      await steers_returned.promise;
      state.unread_answers.delete(steers_returned.promise);
      await recipient_lock(row).run(async () => host.schedule_drain(state));
    }).catch((error) => console.error('Held delivery recovery failed', error));
  }
  const searched = own_recipient_delivery(host, () =>
    return_steers_before_other_messages(host, searches.values()),
  );
  void own_recipient_delivery(host, () => return_steers_of_saved_answers(host, searched)).catch(
    (error) => console.error('Unread messages of an interrupt were not returned', error),
  );
}

export async function reconcile_recipient_message(
  host: SqliteProcessConversationSystem,
  conversation_id: string,
  message_id: string | null,
): Promise<void> {
  if (host.shutting_down) return;
  const row = host.options.store.start_admission_database.read((sql) =>
    message_row(sql, conversation_id, message_id),
  );
  if (row !== undefined && ['sending', 'uncertain'].includes(row.state))
    await own_recipient_delivery(host, () => recover(host, row as OpenMessage));
}
export async function reconcile_recipient_native_result(
  host: SqliteProcessConversationSystem,
  command: WireValue<'ChildCommand'>,
): Promise<void> {
  if (host.shutting_down) return;
  const { conversation_id } = command.child;
  const database = host.options.store.start_admission_database;
  for (const { sender_message_id: id } of messages_of_command(database, command.command_id))
    // The send that runs now reads this answer itself.
    if (!host.conversation_state(conversation_id)?.sends_running.has(id!))
      await reconcile_recipient_message(host, conversation_id, id);
}
