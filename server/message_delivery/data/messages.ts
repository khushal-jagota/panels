import { MESSAGE_OUTCOMES, isOutcome } from '../../shared/conversation.ts';
import { PROMPT_OUTCOMES } from '../../conversation/record/data/sender.ts';
import { CHIEF_LABEL } from '../../shared/identity.ts';
/**
 * The one record of each message: who sent it, its words, its place in the queue and one state.
 * Home holds a `waiting` message. `sending` means that its delivery started, and its commands say
 * how far it came. Every other state is an answer, and only a later proof changes `uncertain`.
 */
import {
  supervisor_agent_key,
  supervisor_of_agent_key,
  supervisor_with_id,
} from '../../managers/supervisors.ts';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type {
  Database as FullDatabase,
  ReadSql,
  TransactionSql,
} from '../../core/database/contracts.ts';
import { PlannerError, type Principal } from '../../core/contracts.ts';
import type { TurnToken } from '../../conversation/backends/contracts.ts';
import {
  DeploymentRecoveryReference,
  type PromptDeliveryFate,
  type PromptQueueReason,
} from '../../conversation/contracts.ts';
import type { ConversationEventPayload } from '../../conversation/events.ts';
import { delivery_fate_json } from '../../conversation/http.ts';
import { drop_page_answers, pages_answered_by } from '../../conversation/message_pages/data.ts';
import { is_task_notice } from '../../conversation/logic/held_line.ts';
import {
  message_content_from_stored,
  message_content_json_entries,
  message_content_text,
} from '../../conversation/message_content.ts';
import { with_stored_selection_change } from '../../conversation/record/data/run_choice.ts';
import type { Message } from '../../conversation/runtime/contracts.ts';
import { outcome_fate } from '../../conversation/runtime/messages.ts';
import {
  notice_excerpt,
  settle_submission,
  write_delivery_failure_notice,
} from '../../needs/data.ts';
import { push_refused_reply } from '../../notifications/refused_replies.ts';
import { TURN_REFUSAL_TEXT, type TurnRefusal } from '../../tickets/logic/rules/turns.ts';
import { MAX_PENDING_AGENT_MESSAGES, MAX_PENDING_AGENT_MESSAGE_BYTES } from '../configuration.ts';
import {
  DELIVERY_RETRY_DELAYS_MS,
  RecipientDeliveryStale,
  type MessageAttempt,
} from '../contracts.ts';
import {
  recipient_keeps_notices,
  recipient_lifecycle,
  require_recipient_available,
  waits_for_restore,
} from './lifecycles.ts';

type Database = Pick<FullDatabase, 'read' | 'write'>;
export type MessageState =
  'waiting' | 'sending' | 'delivered' | 'refused' | 'uncertain' | 'discarded';
export interface MessageRow {
  readonly message_order: number;
  readonly message_id: string;
  readonly conversation_id: string | null;
  readonly recipient_kind: string;
  readonly recipient_id: string;
  readonly sender_kind: string | null;
  readonly sender_id: string | null;
  readonly state: MessageState;
  readonly queue_order: number | null;
  readonly attempt_id: string;
  readonly payload: string | null;
  readonly outcome: string | null;
  readonly request_digest: string | null;
  readonly receipt: string | null;
}
const OPEN = "state IN ('waiting','sending')";

// ---- Reading -------------------------------------------------------------------------------

export function message_row(
  sql: ReadSql,
  conversation_id: string,
  message_id: string | null,
): MessageRow | undefined {
  return message_id === null
    ? undefined
    : sql.get<MessageRow>('SELECT * FROM messages WHERE conversation_id=? AND message_id=?', [
        conversation_id,
        message_id,
      ]);
}
/**
 * Home saves each message of a sender before its delivery starts. Without its row here, a move took
 * it, and a late delivery must write nothing for it.
 */
export function message_left(row: MessageRow | undefined, message: Message): boolean {
  return row === undefined && message.sender !== null;
}
/** The message with this ID from one sender, in whichever conversation it went to. */
export function message_from(
  sql: ReadSql,
  message_id: string,
  sender: { kind: string; id: string },
): MessageRow | undefined {
  return sql.get<MessageRow>(
    'SELECT * FROM messages WHERE message_id=? AND sender_kind=? AND sender_id=? ORDER BY message_order DESC LIMIT 1',
    [message_id, sender.kind, sender.id],
  );
}
export function decode_message(sql: ReadSql, conversation_id: string, payload: string): Message {
  const stored = with_stored_selection_change(sql, conversation_id, JSON.parse(payload));
  return {
    ...stored,
    content: message_content_from_stored(stored),
    recovery_references: (stored.recovery_references ?? []).map(
      (values: ConstructorParameters<typeof DeploymentRecoveryReference>[0]) =>
        new DeploymentRecoveryReference(values),
    ),
    recording_receipt: null,
  } as Message;
}
/** The messages that wait in the queue, in the order in which they go out. */
export function read_queue(sql: ReadSql, conversation_id: string): readonly Message[] {
  return sql
    .all<{ payload: string }>(
      "SELECT payload FROM messages WHERE conversation_id=? AND state='waiting' AND queue_order IS NOT NULL ORDER BY queue_order",
      [conversation_id],
    )
    .map((row) => decode_message(sql, conversation_id, row.payload));
}
/** The queue that the runtime works on. The messages of an archived agent are no work until a restore. */
export function read_open_queue(sql: ReadSql, conversation_id: string): readonly Message[] {
  const queue = read_queue(sql, conversation_id);
  return queue.length && waits_for_restore(sql, conversation_recipient(sql, conversation_id))
    ? []
    : queue;
}
export function open_message_ids(sql: ReadSql, conversation_id: string): string[] {
  return sql
    .all<{ message_id: string }>(
      `SELECT message_id FROM messages WHERE conversation_id=? AND ${OPEN}`,
      [conversation_id],
    )
    .map((row) => row.message_id);
}
export function conversation_has_open_messages(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(`SELECT 1 FROM messages WHERE conversation_id=? AND ${OPEN} LIMIT 1`, [
      conversation_id,
    ]) !== undefined
  );
}
/** The time for its answer passed, but the machine can still say that no agent took it. */
export function conversation_awaits_steer_answer(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(
      `SELECT 1 FROM messages m JOIN message_commands l ON l.message_order=m.message_order AND l.attempt_id=m.attempt_id
        JOIN executor_commands c USING(command_id) WHERE m.conversation_id=? AND m.state IN ('sending','uncertain')
        AND c.operation='steer' AND c.state IN ('waiting','delivered') LIMIT 1`,
      [conversation_id],
    ) !== undefined
  );
}
export function conversations_with_queues(sql: ReadSql): string[] {
  return sql
    .all<{ conversation_id: string }>(
      "SELECT DISTINCT conversation_id FROM messages WHERE state IN ('waiting','sending','uncertain') AND state='waiting' AND queue_order IS NOT NULL",
    )
    .map((row) => row.conversation_id);
}
/** With the messages in no queue, and with a steer that the machine can still answer for. */
export function conversations_with_unsettled_messages(sql: ReadSql): string[] {
  return sql
    .all<{ conversation_id: string }>(
      "SELECT DISTINCT conversation_id FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain')",
    )
    .map((row) => row.conversation_id);
}
/** Without the messages that wait for a person, because a Stop before them has no proof, or for a restore. */
export function conversations_with_messages_to_deliver(sql: ReadSql): string[] {
  return sql
    .all<{ conversation_id: string }>(
      "SELECT DISTINCT conversation_id FROM messages WHERE conversation_id IS NOT NULL AND state IN ('waiting','sending','uncertain') AND state='waiting' AND queue_order IS NOT NULL AND json_extract(payload,'$.stop_unconfirmed') IS NULL",
    )
    .map((row) => row.conversation_id)
    .filter((id) => !waits_for_restore(sql, conversation_recipient(sql, id)));
}
/** Accepted messages that are in no queue: they wait for their first try, or go out now. */
export function accepted_unplaced_messages(
  sql: ReadSql,
  conversation_id: string,
): Record<string, unknown>[] {
  return sql
    .all<{ payload: string }>(
      // The two states by name keep the search off the settled messages, which stay for good.
      `SELECT payload FROM messages WHERE conversation_id=? AND ${OPEN} AND (state='sending' OR queue_order IS NULL) ORDER BY message_order`,
      [conversation_id],
    )
    .flatMap(({ payload }) => {
      const stored = JSON.parse(payload) as Record<string, unknown>;
      if (is_task_notice(stored)) return [];
      return [
        {
          sender_message_id: stored.sender_message_id,
          requested_mode: stored.requested_mode,
          sender_label: stored.sender_label,
          sender: stored.sender ?? null,
          recipient: stored.recipient ?? null,
          sent_at_unix_milliseconds: stored.sent_at_unix_milliseconds ?? null,
          ...('text' in stored ? { text: stored.text } : { content: stored.content }),
        },
      ];
    });
}

// ---- Accepting and queueing ----------------------------------------------------------------

function conversation_recipient(tx: ReadSql, conversation_id: string): Principal {
  const ticket = tx.get<{ id: string }>('SELECT id FROM tickets WHERE conversation_id=?', [
    conversation_id,
  ]);
  const agent = tx.get<{ agent_key: string }>(
    'SELECT agent_key FROM agents WHERE conversation_id=? ORDER BY agent_key LIMIT 1',
    [conversation_id],
  );
  if (ticket) return { kind: 'ticket', id: ticket.id };
  return ((agent && supervisor_of_agent_key(agent.agent_key)) ?? {
    kind: 'conversation',
    id: conversation_id,
  }) as Principal;
}
function message_payload(message: Message): string {
  const { recording_receipt: _receipt, content: _content, ...values } = message;
  return JSON.stringify({ ...values, ...message_content_json_entries(message.content) });
}
/** A move, a restart or a reset changes this, and a message goes only to the target it was for. */
export function message_target(tx: ReadSql, conversation_id: string, recipient: Principal): string {
  return JSON.stringify({
    lifecycle_generation: recipient_lifecycle(tx, recipient).generation,
    conversation_id,
    machine_id: tx.get<{ machine_id: string }>(
      'SELECT machine_id FROM conversations WHERE conversation_id=?',
      [conversation_id],
    )?.machine_id,
  });
}
export function accept_message(
  tx: TransactionSql,
  conversation_id: string,
  message: Message,
  queue_reason?: PromptQueueReason,
): void {
  if (message_row(tx, conversation_id, message.sender_message_id) !== undefined) return;
  const recipient = message.recipient ?? conversation_recipient(tx, conversation_id);
  require_recipient_available(tx, recipient);
  insert_message(tx, conversation_id, message, recipient);
  message.recording_receipt?.in_admission?.(tx, conversation_id, queue_reason);
}
function insert_message(
  tx: TransactionSql,
  conversation_id: string,
  message: Message,
  recipient: Principal,
): void {
  drop_settled_words(tx);
  tx.run(
    `INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,
      target,payload,state,attempt_id) VALUES(?,?,?,?,?,?,?,?,'waiting',?)`,
    [
      message.sender_message_id,
      conversation_id,
      recipient.kind,
      recipient.id,
      message.sender?.kind ?? null,
      message.sender?.id ?? null,
      message_target(tx, conversation_id, recipient),
      message_payload({ ...message, retry_lost_answer: true }),
      randomUUID(),
    ],
  );
}
/**
 * Put a message in the queue, or back in it. The order of acceptance is the order of the queue. A
 * new try gets a new attempt, so a late command of the old one cannot settle or deliver it.
 */
export function queue_message(
  tx: TransactionSql,
  conversation_id: string,
  message: Message,
  options: { before_all?: boolean } = {},
): void {
  tx.run(
    `UPDATE messages SET payload=?,queue_order=${
      options.before_all
        ? 'COALESCE((SELECT MIN(q.queue_order) FROM messages q WHERE q.conversation_id=messages.conversation_id),1)-1'
        : 'COALESCE(queue_order,message_order)'
    },attempt_id=CASE state WHEN 'waiting' THEN attempt_id ELSE ? END,state='waiting',outcome=NULL,settled_at=NULL
      WHERE conversation_id=? AND message_id=? AND state IN ('waiting','sending','uncertain')`,
    [message_payload(message), randomUUID(), conversation_id, message.sender_message_id],
  );
}
/** A deleted, retiring or archived recipient still records the event, but it gets no notice. */
export function queue_notice(
  tx: TransactionSql,
  conversation_id: string,
  notice: Message,
  options: { before_all?: boolean } = {},
): boolean {
  const recipient = conversation_recipient(tx, conversation_id);
  if (!recipient_keeps_notices(tx, recipient)) return false;
  if (message_row(tx, conversation_id, notice.sender_message_id) === undefined) {
    notice = { ...notice, retry_lost_answer: true };
    insert_message(tx, conversation_id, notice, recipient);
  }
  queue_message(tx, conversation_id, notice, options);
  return true;
}
/** A Stop came before the Worker got the opener of its step. The next message brings the opener. */
export function return_stopped_opener(tx: TransactionSql, conversation_id: string): void {
  tx.run(
    `UPDATE messages SET state='waiting',queue_order=message_order,outcome=NULL,settled_at=NULL,attempt_id=?
      WHERE conversation_id=? AND state='refused' AND payload IS NOT NULL
      AND json_extract(outcome,'$.refusal_reason')='stopped_before_delivery'
      AND message_id IN (SELECT opener_message_id FROM ticket_step_attempts WHERE state='waiting')`,
    [randomUUID(), conversation_id],
  );
}
/**
 * A move raises the generation of its agent before it stops it, and an archive after that. The
 * messages that wait stay for this conversation until the new machine is recorded, or a restore.
 */
export function keep_waiting_messages(
  tx: TransactionSql,
  conversation_id: string,
  recipient: Principal,
): void {
  tx.run(
    "UPDATE messages SET target=?,queue_order=COALESCE(queue_order,message_order) WHERE conversation_id=? AND state='waiting' AND sender_kind IS NOT NULL",
    [message_target(tx, conversation_id, recipient), conversation_id],
  );
}
/** A stop that nobody proved, or that still runs, keeps the agent closed. */
export function recipient_is_closed(sql: ReadSql, conversation_id: string): boolean {
  return recipient_lifecycle(sql, conversation_recipient(sql, conversation_id)).retiring !== 0;
}
/** The delivery of these messages starts. They leave the queue but keep their place in it. */
export function start_sending(
  tx: TransactionSql,
  conversation_id: string,
  messages: readonly Message[],
): void {
  for (const message of messages)
    tx.run(
      "UPDATE messages SET state='sending' WHERE conversation_id=? AND message_id=? AND state='waiting'",
      [conversation_id, message.sender_message_id],
    );
}
/** A home that stopped between the start of a delivery and its command gave nothing to a machine. */
export function return_undispatched_messages(tx: TransactionSql): void {
  tx.run(`DELETE FROM messages WHERE ${NOTE_ON_ITS_WAY} AND ${NOT_DISPATCHED}`);
  tx.run(`UPDATE messages SET state='waiting' WHERE state='sending' AND ${NOT_DISPATCHED}`);
}
const NOT_DISPATCHED = `NOT EXISTS (
  SELECT 1 FROM message_commands m JOIN executor_commands c USING(command_id)
  WHERE m.message_order=messages.message_order AND m.attempt_id=messages.attempt_id
  AND c.operation IN ('write_prompt','steer') AND c.state!='withdrawn')`;
/** An agent can have a message only after its machine took the prompt or the steer. */
export const NOT_FETCHED = `NOT EXISTS (
  SELECT 1 FROM message_commands m JOIN executor_commands c USING(command_id)
  WHERE m.message_order=messages.message_order AND m.attempt_id=messages.attempt_id
  AND c.operation IN ('write_prompt','steer') AND c.state NOT IN ('waiting','withdrawn'))`;
const NOTE_ON_ITS_WAY = "state='sending' AND json_extract(payload,'$.dispatch_note')";
/** Regular Staff adds a note to a prompt as it goes out. No agent got it, and the next prompt gets a new one. */
export function drop_note(tx: TransactionSql, conversation_id: string): void {
  tx.run(`DELETE FROM messages WHERE conversation_id=? AND ${NOTE_ON_ITS_WAY}`, [conversation_id]);
}

// ---- The command that carries a message ----------------------------------------------------

const attempts_in_flight = new AsyncLocalStorage<readonly MessageAttempt[]>();
/** A command that is saved inside this operation is linked to these attempts in the same write. */
export function with_message_attempts<T>(
  attempts: readonly MessageAttempt[],
  operation: () => Promise<T>,
): Promise<T> {
  return attempts_in_flight.run(attempts, operation);
}
export function message_attempts(
  database: Database,
  conversation_id: string,
  messages: readonly Message[],
): readonly MessageAttempt[] {
  return database.read((sql) =>
    messages.flatMap((message) => {
      const row = message_row(sql, conversation_id, message.sender_message_id);
      return row ? [{ message_order: row.message_order, attempt_id: row.attempt_id }] : [];
    }),
  );
}
/** True while no machine fetched the prompt of these messages, so no agent can have them. */
export function no_machine_fetched(
  sql: ReadSql,
  conversation_id: string,
  messages: readonly Message[],
  prompt_was_written: boolean,
): boolean {
  return (
    messages.length > 0 &&
    messages.every(
      (message) =>
        sql.get(
          `SELECT 1 FROM messages WHERE conversation_id=? AND message_id=? AND ${OPEN} AND (?=0 OR EXISTS (
            SELECT 1 FROM message_commands m JOIN executor_commands c USING(command_id)
            WHERE m.message_order=messages.message_order AND m.attempt_id=messages.attempt_id
            AND c.operation='write_prompt' AND c.state IN ('waiting','withdrawn')))`,
          [conversation_id, message.sender_message_id, prompt_was_written ? 1 : 0],
        ) !== undefined,
    )
  );
}
/** A Stop can refuse a message while its agent still loads. Then nothing sends it. */
export function message_is_settled(
  sql: ReadSql,
  conversation_id: string,
  message_id: string | null,
): boolean {
  const row = message_row(sql, conversation_id, message_id);
  return row !== undefined && FINAL.includes(row.state);
}
/** The chat cannot tell this. It keeps the old refusal of a message that goes out again. */
export function message_has_outcome(
  sql: ReadSql,
  conversation_id: string,
  message_id: string | null,
): boolean {
  const row = message_row(sql, conversation_id, message_id);
  return row !== undefined && !['waiting', 'sending'].includes(row.state);
}
/** Each write to the agent is a new attempt. The start that it waited for belongs to it too. */
export function begin_message_attempt(
  database: Database,
  conversation_id: string,
  messages: readonly Message[],
): readonly MessageAttempt[] {
  return database.write((tx) =>
    messages.flatMap((message) => {
      if (message.sender_message_id === null) return [];
      const saved = () => message_row(tx, conversation_id, message.sender_message_id);
      if (message_left(saved(), message))
        throw new RecipientDeliveryStale('The message moved to another conversation');
      if (saved() === undefined)
        insert_message(tx, conversation_id, message, conversation_recipient(tx, conversation_id));
      const row = saved()!;
      if (FINAL.includes(row.state))
        throw new RecipientDeliveryStale('The message has its last state before dispatch');
      const { message_order } = row;
      require_message_target(tx, message_order);
      const attempt_id = randomUUID();
      tx.run("UPDATE messages SET state='sending',attempt_id=? WHERE message_order=?", [
        attempt_id,
        message_order,
      ]);
      tx.run(
        "UPDATE message_commands SET attempt_id=? WHERE message_order=? AND attempt_id=? AND EXISTS (SELECT 1 FROM executor_commands c WHERE c.command_id=message_commands.command_id AND c.operation='start')",
        [attempt_id, message_order, row.attempt_id],
      );
      return [{ message_order, attempt_id }];
    }),
  );
}
export function link_message_command(
  tx: TransactionSql,
  command_id: string,
  operation: string,
): void {
  if (!['start', 'write_prompt', 'steer', 'prepare_steer_files'].includes(operation)) return;
  for (const { message_order, attempt_id } of attempts_in_flight.getStore() ?? []) {
    if (
      tx.get(`SELECT 1 FROM messages WHERE message_order=? AND attempt_id=? AND ${OPEN}`, [
        message_order,
        attempt_id,
      ]) === undefined
    )
      throw new RecipientDeliveryStale('Recipient attempt changed before dispatch');
    require_message_target(tx, message_order);
    tx.run('INSERT OR IGNORE INTO message_commands VALUES(?,?,?)', [
      command_id,
      message_order,
      attempt_id,
    ]);
  }
}
export function require_message_target(tx: ReadSql, message_order: number): void {
  const row = tx.get<{
    recipient_kind: string;
    recipient_id: string;
    conversation_id: string;
    target: string;
  }>(
    'SELECT recipient_kind,recipient_id,conversation_id,target FROM messages WHERE message_order=?',
    [message_order],
  )!;
  const recipient = { kind: row.recipient_kind, id: row.recipient_id } as Principal;
  if (recipient_lifecycle(tx, recipient).retiring)
    throw new RecipientDeliveryStale('Recipient lifecycle changed before dispatch');
  if (message_target(tx, row.conversation_id, recipient) !== row.target)
    throw new RecipientDeliveryStale('Recipient generation changed before dispatch');
  if (row.recipient_kind === 'conversation') return;
  const current =
    row.recipient_kind === 'ticket'
      ? tx.get<{ conversation_id: string | null }>(
          'SELECT conversation_id FROM tickets WHERE id=?',
          [row.recipient_id],
        )
      : tx.get<{ conversation_id: string | null }>(
          'SELECT conversation_id FROM agents WHERE agent_key=?',
          [supervisor_agent_key(supervisor_with_id(row.recipient_id))],
        );
  if (current?.conversation_id !== row.conversation_id)
    throw new RecipientDeliveryStale('Recipient conversation changed before dispatch');
}
export function require_message_target_of(
  sql: ReadSql,
  conversation_id: string,
  message_id: string | null,
): void {
  const row = message_row(sql, conversation_id, message_id);
  if (row !== undefined) require_message_target(sql, row.message_order);
}
/** The machine fetches a command only while each message it carries still wants it. */
export function message_command_is_current(
  sql: ReadSql,
  command_id: string,
  prepares_files = false,
): boolean {
  const links = sql.all<{
    message_order: number;
    linked_attempt: string;
    attempt_id: string;
    state: MessageState;
    operation: string;
  }>(
    'SELECT m.message_order,c.attempt_id AS linked_attempt,m.attempt_id,m.state,e.operation FROM message_commands c JOIN messages m USING(message_order) JOIN executor_commands e USING(command_id) WHERE c.command_id=?',
    [command_id],
  );
  if (links.length === 0) return !prepares_files;
  const shared_start = links[0]!.operation === 'start';
  // One start serves every message of its batch, so a discarded one does not cancel it.
  const required = shared_start ? links.filter((link) => link.state !== 'discarded') : links;
  const states: readonly MessageState[] =
    shared_start || prepares_files ? ['waiting', 'sending'] : ['sending'];
  return (
    required.length > 0 &&
    required.every((link) => {
      if (link.linked_attempt !== link.attempt_id || !states.includes(link.state)) return false;
      try {
        require_message_target(sql, link.message_order);
        return true;
      } catch (error) {
        if (error instanceof RecipientDeliveryStale) return false;
        throw error;
      }
    })
  );
}
const CARRIED =
  'FROM executor_commands c JOIN message_commands l USING(command_id) ' +
  'JOIN messages m ON m.message_order=l.message_order AND m.attempt_id=l.attempt_id ';
function carried(
  database: Database,
  where: string,
  parameters: readonly (string | number)[],
): readonly Message[] {
  return database.read((sql) =>
    sql
      .all<{ payload: string; conversation_id: string }>(
        `SELECT DISTINCT m.message_order,m.payload,m.conversation_id ${CARRIED} WHERE ${where} ORDER BY m.message_order`,
        [...parameters],
      )
      .map((row) => decode_message(sql, row.conversation_id, row.payload)),
  );
}
export const messages_of_command = (database: Database, command_id: string) =>
  carried(database, 'c.command_id=?', [command_id]);
const STEERS = "c.conversation_id=? AND c.turn_number=? AND c.operation='steer'";
export const turn_has_steers = (database: Database, turn: TurnToken) =>
  carried(database, STEERS, [turn.conversation_id, turn.turn_number]).length > 0;
export const delivered_steer = (database: Database, turn: TurnToken, command_id: string) =>
  carried(database, `${STEERS} AND c.command_id=? AND m.state IN ('delivered','uncertain')`, [
    turn.conversation_id,
    turn.turn_number,
    command_id,
  ])[0] ?? null;
/**
 * An agent reads a steer after a tool call ends. Another call after that end proves nothing: one
 * model answer can hold several calls. Only text after it does.
 */
export function steers_without_proof_of_reading(
  database: Database,
  turn: TurnToken,
): readonly Message[] {
  const { conversation_id, turn_number } = turn;
  const steers = carried(database, `${STEERS} AND m.state='delivered'`, [
    conversation_id,
    turn_number,
  ]);
  return database.read((sql) =>
    steers.filter((message) => {
      const taken = sql.get<{ sequence: number }>(
        "SELECT MAX(sequence) AS sequence FROM conversation_events WHERE json_extract(payload,'$.sender_message_id')=? AND conversation_id=? " +
          `AND kind='prompt' AND ${PROMPT_OUTCOMES}`,
        [message.sender_message_id, conversation_id],
      )!;
      const next_in_turn = (kind: string, after: number) => {
        const event = sql.get<{ kind: string; sequence: number }>(
          "SELECT kind,sequence FROM conversation_events WHERE conversation_id=? AND sequence>? AND kind IN (?,'turn_ended') ORDER BY sequence LIMIT 1",
          [conversation_id, after, kind],
        );
        return event?.kind === kind ? event.sequence : null;
      };
      const call_ended = next_in_turn('tool_call_finished', taken.sequence);
      return call_ended === null || next_in_turn('agent_message', call_ended) === null;
    }),
  );
}
/**
 * A withdrawn prompt never reached the agent. A doubt gives a message a new attempt, so this joins
 * on the message alone.
 */
export function uncertain_messages_of_turns(
  sql: ReadSql,
  conversation_id: string,
  turn_numbers: readonly number[],
): readonly (Message & { sent_at_ms: number })[] {
  return sql
    .all<{ payload: string; created_at_ms: number }>(
      'SELECT m.payload,MIN(c.created_at_ms) AS created_at_ms ' +
        'FROM executor_commands c JOIN message_commands l USING(command_id) JOIN messages m USING(message_order) ' +
        "WHERE c.conversation_id=? AND c.turn_number IN (SELECT value FROM json_each(?)) AND m.state='uncertain' " +
        "AND (c.operation='steer' OR (c.operation='write_prompt' AND c.state!='withdrawn')) " +
        'GROUP BY m.message_order ORDER BY m.message_order',
      [conversation_id, JSON.stringify(turn_numbers)],
    )
    .map((row) => {
      const message = decode_message(sql, conversation_id, row.payload);
      return { ...message, sent_at_ms: message.sent_at_unix_milliseconds ?? row.created_at_ms };
    });
}
export function read_steer_file_preparation(
  sql: ReadSql,
  attempt: { message_order: number; attempt_id: string },
) {
  return sql.get<{ state: string; command_json: string; outcome_json: string | null }>(
    'SELECT e.state,e.command_json,e.outcome_json FROM message_commands c JOIN executor_commands e USING(command_id) ' +
      "WHERE c.message_order=? AND c.attempt_id=? AND e.operation='read_model_list' " +
      "AND json_extract(e.command_json,'$.child_command.operation')='prepare_steer_files' " +
      'ORDER BY e.command_sequence DESC LIMIT 1',
    [attempt.message_order, attempt.attempt_id],
  );
}

// ---- Settling ------------------------------------------------------------------------------

const FINAL: readonly MessageState[] = ['delivered', 'refused', 'discarded'];

/** The row that the chat gets for a message settles the message, in the same write. */
export function settle_message(
  tx: TransactionSql,
  conversation_id: string,
  payload: ConversationEventPayload,
): void {
  const state = isOutcome(payload) ? MESSAGE_OUTCOMES[payload.kind].state : undefined;
  if (state === undefined || !('sender_message_id' in payload) || !payload.sender_message_id)
    return;
  const before = message_row(tx, conversation_id, payload.sender_message_id);
  // Keep the command link until the machine answers. A retry is still the same submission.
  if (
    state === 'uncertain' &&
    before?.payload &&
    JSON.parse(before.payload).retry_lost_answer &&
    (before.state === 'sending' || before.state === 'waiting')
  ) {
    tx.run("UPDATE messages SET state='sending' WHERE message_order=?", [before.message_order]);
    return;
  }
  const outcome: Record<string, unknown> = delivery_fate_json(outcome_fate(payload));
  if (payload.kind === 'prompt_delivery_refused' && payload.refusal_detail !== null)
    outcome.reason = payload.refusal_detail;
  if (payload.kind === 'prompt_delivery_refused' && payload.refusal_code !== undefined)
    outcome.refusal_code = payload.refusal_code;
  if (payload.kind === 'prompt_delivery_refused' && payload.saved_session_missing)
    outcome.saved_session_missing = true;
  // The agent took it and possibly dropped it unread. The needs already heard the delivery.
  const doubted = state === 'uncertain' && before?.state === 'delivered';
  if (before !== undefined) write_outcome(tx, before.message_order, state, outcome, doubted);
  if (doubted) return;
  tell_of_outcome(tx, before, payload.sender_message_id, state, outcome);
}
/** A refusal or a drop that wrote no row in the chat still ends the message. */
export function settle_message_without_row(
  database: Database,
  conversation_id: string,
  message_id: string | null,
  fate: PromptDeliveryFate,
): void {
  const outcome: Record<string, unknown> = delivery_fate_json(fate);
  const state: MessageState | null =
    outcome.fate === 'refused' ? 'refused' : outcome.fate === 'suppressed' ? 'discarded' : null;
  if (state === null) return;
  database.write((tx) => {
    const row = message_row(tx, conversation_id, message_id);
    if (row === undefined || FINAL.includes(row.state)) return;
    write_outcome(tx, row.message_order, state, outcome, false);
    tell_of_outcome(tx, row, row.message_id, state, outcome);
  });
}
/** In the write that takes away the conversation of a first message that no agent took. */
export function mark_conversation_removed(tx: TransactionSql, conversation_id: string): void {
  tx.run(
    `UPDATE messages SET outcome=json_set(outcome,'$.conversation_removed',json('true'))
      WHERE conversation_id=? AND outcome IS NOT NULL`,
    [conversation_id],
  );
}
/** One marked message answers for each message there, also for one that settled later. */
export function conversation_was_removed(sql: ReadSql, conversation_id: string | null): boolean {
  return (
    conversation_id !== null &&
    sql.get(
      "SELECT 1 FROM messages WHERE conversation_id=? AND json_extract(outcome,'$.conversation_removed') LIMIT 1",
      [conversation_id],
    ) !== undefined
  );
}
/**
 * A reset, a restart or the end of a Ticket drops the messages that wait for a next conversation,
 * as it drops a queue. A delete refuses them.
 */
export function end_messages_without_conversation(
  tx: TransactionSql,
  recipient: Principal,
  end: 'discarded' | 'refused',
): void {
  const outcome =
    end === 'refused'
      ? { fate: 'refused', refusal_reason: 'recipient_unavailable' }
      : { fate: 'suppressed' };
  for (const row of tx.all<MessageRow>(
    "SELECT * FROM messages WHERE recipient_kind=? AND recipient_id=? AND state='waiting' AND conversation_id IS NULL ORDER BY queue_order",
    [recipient.kind, recipient.id],
  )) {
    write_outcome(tx, row.message_order, end, outcome, false);
    tell_of_outcome(tx, row, row.message_id, end, outcome);
  }
}
function write_outcome(
  tx: TransactionSql,
  message_order: number,
  state: MessageState,
  outcome: Record<string, unknown>,
  new_attempt: boolean,
): void {
  tx.run(
    'UPDATE messages SET state=?,outcome=?,settled_at=?,attempt_id=COALESCE(?,attempt_id) WHERE message_order=?',
    [
      state,
      JSON.stringify(outcome),
      FINAL.includes(state) ? Date.now() : null,
      new_attempt ? randomUUID() : null,
      message_order,
    ],
  );
}
/**
 * The needs that a prompt carried hear its outcome in the same write. The first time an agent's
 * message is refused or dropped, its sender hears of it.
 */
function tell_of_outcome(
  tx: TransactionSql,
  before: MessageRow | undefined,
  message_id: string,
  state: MessageState,
  outcome: Record<string, unknown>,
): void {
  // The core's times are Unix seconds.
  const now = Math.floor(Date.now() / 1000);
  const cause = outcome.refusal_reason ?? outcome.reason;
  const reason = typeof cause === 'string' ? cause : null;
  // A new notice or step opener would restart the same work with a fresh retry count.
  const exhausted =
    state === 'refused' &&
    reason === 'write_to_backend_failed' &&
    before?.payload &&
    JSON.parse(before.payload).delivery_retry?.failures === DELIVERY_RETRY_DELAYS_MS.length;
  settle_submission(
    tx,
    message_id,
    outcome.fate === 'injected' ? 'joined' : state,
    now,
    exhausted ? 'delivery_attempts_exhausted' : reason,
  );
  if (
    before !== undefined &&
    !FINAL.includes(before.state) &&
    (state === 'refused' || state === 'discarded')
  ) {
    tell_the_sender_it_failed(
      tx,
      before,
      state,
      exhausted && typeof outcome.reason === 'string' ? outcome.reason.replace(/\.$/, '') : reason,
      now,
    );
    if (before.sender_kind === 'owner') {
      // The page is open again, and only the message can still say what it answered.
      const pages = state === 'refused' ? pages_answered_by(tx, message_id, before.outcome) : [];
      if (pages.length)
        tx.run(
          "UPDATE messages SET outcome=json_set(outcome,'$.answers_pages',json(?)) WHERE message_order=?",
          [JSON.stringify(pages), before.message_order],
        );
      drop_page_answers(tx, message_id);
    }
    // A message that the User withdrew has no reason.
    if (state === 'refused' || reason !== null) push_refused_reply(tx, before.message_order);
  }
}
/** The User sees each outcome on screen, and Regular Staff' own messages carry no sender. */
function tell_the_sender_it_failed(
  tx: TransactionSql,
  row: MessageRow,
  state: 'refused' | 'discarded',
  reason: string | null,
  now: number,
): void {
  if (row.payload === null || !['chief', 'manager', 'ticket'].includes(row.sender_kind ?? ''))
    return;
  const title = (table: 'tickets' | 'managers') =>
    tx.get<{ title: string }>(`SELECT title FROM ${table} WHERE id=?`, [row.recipient_id])?.title;
  const recipient =
    row.recipient_kind === 'ticket'
      ? `Ticket \`${row.recipient_id}\` (${title('tickets') ?? 'deleted'})`
      : row.recipient_kind === 'manager'
        ? `Manager ${title('managers') ?? row.recipient_id}`
        : row.recipient_kind === 'chief'
          ? CHIEF_LABEL
          : 'its recipient';
  const why =
    reason !== null && reason in TURN_REFUSAL_TEXT
      ? `the Ticket ${TURN_REFUSAL_TEXT[reason as TurnRefusal]}`
      : (reason ?? (state === 'refused' ? 'its backend refused it' : 'it was dropped'));
  const text = message_content_text(message_content_from_stored(JSON.parse(row.payload))).trim();
  const excerpt = notice_excerpt(text);
  write_delivery_failure_notice(tx, {
    submission_id: `${row.conversation_id}:${row.message_id}`,
    sender: { kind: row.sender_kind, id: row.sender_id } as Principal,
    summary: `Your message to ${recipient} was not delivered: ${why}. It began: "${excerpt}"`,
    now,
  });
}
const KEPT_MILLISECONDS = 7 * 24 * 60 * 60 * 1000;
/**
 * The chat keeps the words of a settled message, so its row drops them after seven days. A row
 * with a sender stays without them: a repeated send gets its first answer. The rest goes.
 */
export function drop_settled_words(tx: TransactionSql): void {
  // The plus takes the column type off, because SQLite searches this index only without one.
  const old = `state IN ('delivered','refused','discarded') AND settled_at<${Date.now() - KEPT_MILLISECONDS}
    AND payload IS NOT NULL AND NOT EXISTS (SELECT 1 FROM message_commands l JOIN executor_commands c USING(command_id)
      WHERE l.message_order=messages.message_order AND c.state IN ('waiting','delivered'))
    AND EXISTS (SELECT 1 FROM conversation_events e WHERE json_extract(e.payload,'$.sender_message_id')=+messages.message_id
      AND e.conversation_id=messages.conversation_id
      AND e.${PROMPT_OUTCOMES}
      AND json_extract(e.payload,'$.text') IS json_extract(messages.payload,'$.text')
      AND json_extract(e.payload,'$.content') IS json_extract(messages.payload,'$.content'))`;
  tx.run(`DELETE FROM messages WHERE sender_kind IS NULL AND ${old}`);
  tx.run(
    `DELETE FROM message_commands WHERE message_order IN (SELECT message_order FROM messages WHERE ${old})`,
  );
  tx.run(`UPDATE messages SET payload=NULL WHERE ${old}`);
}

// ---- What the sender hears -----------------------------------------------------------------

export function request_digest(request: string): string {
  return createHash('sha256').update(request).digest('hex');
}
/** A sender repeats a send with the same words, or it names another message by mistake. */
export function save_request(
  tx: TransactionSql,
  conversation_id: string,
  message_id: string,
  digest: string,
  receipt: unknown = null,
): void {
  tx.run(
    'UPDATE messages SET request_digest=?,receipt=? WHERE conversation_id=? AND message_id=?',
    [digest, receipt === null ? null : JSON.stringify(receipt), conversation_id, message_id],
  );
}
/** A message that never waited: a refusal before acceptance, or a message that the User reads. */
export function save_settled_message(
  tx: TransactionSql,
  message: {
    message_id: string;
    conversation_id: string | null;
    recipient: { kind: string; id: string };
    sender: { kind: string; id: string };
    state: 'delivered' | 'refused';
    outcome: Record<string, unknown>;
    digest: string;
    receipt?: unknown;
  },
): void {
  tx.run(
    `INSERT INTO messages(message_id,conversation_id,recipient_kind,recipient_id,sender_kind,sender_id,target,state,
      attempt_id,outcome,settled_at,request_digest,receipt) VALUES(?,?,?,?,?,?,'',?,'',?,?,?,?)`,
    [
      message.message_id,
      message.conversation_id,
      message.recipient.kind,
      message.recipient.id,
      message.sender.kind,
      message.sender.id,
      message.state,
      JSON.stringify(message.outcome),
      Date.now(),
      message.digest,
      message.receipt === undefined ? null : JSON.stringify(message.receipt),
    ],
  );
}
/** One recipient that takes no messages must not fill the home of every other. */
export function require_room_for_agent_message(tx: ReadSql, recipient: Principal): void {
  const open = tx.get<{ count: number; bytes: number }>(
    `SELECT COUNT(*) AS count,COALESCE(SUM(length(CAST(payload AS BLOB))),0) AS bytes FROM messages
      WHERE recipient_kind=? AND recipient_id=? AND ${OPEN} AND receipt IS NOT NULL`,
    [recipient.kind, recipient.id],
  )!;
  if (open.count >= MAX_PENDING_AGENT_MESSAGES || open.bytes > MAX_PENDING_AGENT_MESSAGE_BYTES)
    throw new PlannerError(
      'validation',
      'Home cannot retain more pending messages for this recipient',
    );
}
