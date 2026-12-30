/**
 * The waiting messages of an agent that moves. They leave the old conversation in the write of the
 * move and wait with no conversation. The write that links the next conversation takes them in.
 */
import type { Principal } from '../../core/contracts.ts';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { last_stop } from '../../conversation/cancellations.ts';
import { message_content_from_stored } from '../../conversation/message_content.ts';
import type { Message } from '../../conversation/runtime/contracts.ts';
import { decode_message, message_target, NOT_FETCHED } from './messages.ts';

/** Regular Staff makes its own messages again for the new conversation. */
export const moves_with_its_recipient = (message: Message) => message.sender !== null;

/**
 * Call it in the write that moves the work, before the commands of the old machine settle. A new
 * attempt keeps a late result of the old one away.
 */
export function take_waiting_messages(
  tx: TransactionSql,
  conversation_id: string,
  recipient: Principal,
  options: { sent_by?: 'owner' } = {},
): void {
  const stop = last_stop(tx, conversation_id);
  const held = stop !== null && stop.outcome !== 'succeeded';
  tx.run(
    `UPDATE messages SET conversation_id=NULL,recipient_kind=?,recipient_id=?,state='waiting',
      queue_order=COALESCE(queue_order,message_order),attempt_id=lower(hex(randomblob(16))),
      payload=json_set(payload,'$.moved_from',conversation_id,'$.owner_read_through_sequence',NULL,
        '$.reconciles_sequence',NULL,'$.recovery_references',json('[]')
        ${held ? ",'$.stop_unconfirmed',json('true'),'$.queue_reason','stop_unconfirmed'" : ''})
      WHERE conversation_id=? AND sender_kind IS NOT NULL AND (state='waiting' OR (state='sending' AND ${NOT_FETCHED}))
        AND (? IS NULL OR sender_kind=?)`,
    [
      recipient.kind,
      recipient.id,
      conversation_id,
      options.sent_by ?? null,
      options.sent_by ?? null,
    ],
  );
}

export interface MovedMessage {
  readonly message_order: number;
  readonly moved_from: string;
  readonly stored_file_ids: readonly string[];
}
export function moved_messages(sql: ReadSql, recipient: Principal): readonly MovedMessage[] {
  return sql
    .all<{ message_order: number; payload: string }>(
      "SELECT message_order,payload FROM messages WHERE recipient_kind=? AND recipient_id=? AND state='waiting' AND conversation_id IS NULL",
      [recipient.kind, recipient.id],
    )
    .map(({ message_order, payload }) => {
      const stored = JSON.parse(payload);
      return {
        message_order,
        moved_from: stored.moved_from,
        stored_file_ids: message_content_from_stored(stored).flatMap((piece) =>
          'stored_file_id' in piece ? [piece.stored_file_id] : [],
        ),
      };
    });
}
/** In the write that links the conversation, so a restart finds them in one place. */
export function place_moved_messages(
  tx: TransactionSql,
  conversation_id: string,
  recipient: Principal,
  messages: readonly MovedMessage[],
): void {
  if (messages.length === 0) return;
  tx.run(
    `UPDATE messages SET conversation_id=?,target=? WHERE conversation_id IS NULL AND state='waiting'
      AND message_order IN (SELECT value FROM json_each(?))`,
    [
      conversation_id,
      message_target(tx, conversation_id, recipient),
      JSON.stringify(messages.map(({ message_order }) => message_order)),
    ],
  );
}

const NO_PROMPT_YET =
  "NOT EXISTS (SELECT 1 FROM conversation_events e WHERE e.conversation_id=m.conversation_id AND e.kind='prompt')";
/** Nothing that waits, or can still arrive, will be the first prompt that moved messages wait for. */
const NEEDS_FIRST_PROMPT = `m.state='waiting' AND json_extract(m.payload,'$.moved_from') IS NOT NULL
  AND (m.conversation_id IS NULL OR (${NO_PROMPT_YET}
    AND NOT EXISTS (SELECT 1 FROM messages o WHERE o.conversation_id=m.conversation_id
      AND o.state IN ('waiting','sending','uncertain') AND json_extract(o.payload,'$.moved_from') IS NULL)))`;

export function holds_moved_messages(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(
      "SELECT 1 FROM messages WHERE conversation_id=? AND state='waiting' AND json_extract(payload,'$.moved_from') IS NOT NULL LIMIT 1",
      [conversation_id],
    ) !== undefined
  );
}
/** The first message of a move. A stop drops it, and a prompt before the stop starts nothing now. */
export const FIRST_MESSAGE_PREFIX = 'work-move:';
export function stopped_before_its_first_prompt(sql: ReadSql, conversation_id: string): boolean {
  return (
    sql.get(
      `SELECT 1 FROM messages m WHERE m.conversation_id=? AND m.state='waiting'
        AND json_extract(m.payload,'$.moved_from') IS NOT NULL AND ${NO_PROMPT_YET} LIMIT 1`,
      [conversation_id],
    ) !== undefined
  );
}

export function recipients_that_need_a_first_prompt(sql: ReadSql): Principal[] {
  return sql.all<Principal & { kind: 'ticket' | 'manager' | 'chief' }>(
    `SELECT m.recipient_kind AS kind,m.recipient_id AS id FROM messages m WHERE ${NEEDS_FIRST_PROMPT}
      GROUP BY kind,id ORDER BY MIN(m.message_order)`,
  );
}
export function needs_a_first_prompt(sql: ReadSql, recipient: Principal): boolean {
  return (
    sql.get(
      `SELECT 1 FROM messages m WHERE m.recipient_kind=? AND m.recipient_id=? AND ${NEEDS_FIRST_PROMPT} LIMIT 1`,
      [recipient.kind, recipient.id],
    ) !== undefined
  );
}

export interface QuotedMessage {
  readonly conversation_id: string;
  readonly message_id: string;
}
/**
 * What a person or an agent sent, and the old agent did not finish: the messages of the turn that the
 * last move cut, and those that the last first message quoted without a normal end of a turn after
 * it. A part can be done, so they do not go out again.
 */
export function unfinished_messages(
  sql: ReadSql,
  recipient: Principal,
): readonly (Message & QuotedMessage & { sent_at_ms: number })[] {
  const cut = sql.all<QuotedMessage>(
    `WITH turns AS (
      SELECT m.message_order,m.message_id,m.conversation_id,m.sender_kind,c.turn_number,c.created_at_ms
      FROM messages m JOIN message_commands l USING(message_order) JOIN executor_commands c USING(command_id)
      WHERE m.recipient_kind=? AND m.recipient_id=? AND m.state IN ('delivered','uncertain')
        AND c.conversation_id=m.conversation_id AND c.operation IN ('write_prompt','steer') AND c.state!='withdrawn'),
    last AS (SELECT conversation_id,turn_number FROM turns ORDER BY created_at_ms DESC,message_order DESC LIMIT 1)
    SELECT DISTINCT t.conversation_id,t.message_id FROM turns t JOIN last USING(conversation_id,turn_number)
    WHERE t.sender_kind IS NOT NULL AND EXISTS (
      SELECT 1 FROM conversation_turn_cancellations x WHERE x.conversation_id=t.conversation_id
      AND x.turn_number=t.turn_number AND x.reason='work_moved')`,
    [recipient.kind, recipient.id],
  );
  const quoted = sql.get<{ quoted: string | null }>(
    `SELECT json_extract(m.payload,'$.quoted_messages') AS quoted FROM (
      SELECT * FROM messages WHERE recipient_kind=? AND recipient_id=? AND message_id LIKE '${FIRST_MESSAGE_PREFIX}%'
      ORDER BY message_order DESC LIMIT 1) m
    WHERE NOT EXISTS (
      SELECT 1 FROM conversation_events p JOIN conversation_events e ON e.conversation_id=p.conversation_id
        AND e.sequence>p.sequence AND e.kind='turn_ended' AND json_extract(e.payload,'$.ending')='completed'
      WHERE p.conversation_id=m.conversation_id AND p.kind='prompt'
        AND json_extract(p.payload,'$.sender_message_id')=m.message_id)`,
    [recipient.kind, recipient.id],
  )?.quoted;
  return sql
    .all<QuotedMessage & { payload: string; sent_at_ms: number }>(
      `SELECT m.conversation_id,m.message_id,m.payload,(SELECT MIN(c.created_at_ms) FROM message_commands l
          JOIN executor_commands c USING(command_id) WHERE l.message_order=m.message_order) AS sent_at_ms
        FROM messages m WHERE m.payload IS NOT NULL AND EXISTS (SELECT 1 FROM json_each(?) q
          WHERE json_extract(q.value,'$.conversation_id')=m.conversation_id AND json_extract(q.value,'$.message_id')=m.message_id)
        ORDER BY m.message_order`,
      [JSON.stringify([...cut, ...(JSON.parse(quoted ?? '[]') as QuotedMessage[])])],
    )
    .map(({ conversation_id, message_id, payload, sent_at_ms }) => {
      const message = decode_message(sql, conversation_id, payload);
      return {
        ...message,
        conversation_id,
        message_id,
        sent_at_ms: message.sent_at_unix_milliseconds ?? sent_at_ms,
      };
    });
}
