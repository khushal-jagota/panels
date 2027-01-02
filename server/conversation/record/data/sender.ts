import { MESSAGE_OUTCOMES } from '../../../shared/conversation.ts';
import type { ReadSql } from '../../../core/database/contracts.ts';
import type { StoredConversationEvent } from '../contracts.ts';

// Match the partial index conversation_owner_sender_message exactly, even when the
// caller further restricts the result to accepted prompts.
export const OUTCOME_KINDS_SQL = Object.keys(MESSAGE_OUTCOMES)
  .map((kind) => "'" + kind + "'")
  .join(',');
export const PROMPT_OUTCOMES = 'kind IN (' + OUTCOME_KINDS_SQL + ')';

/**
 * The sender ID can also name a message to the owner; its separate partial index keeps unrelated
 * events out of the JSON lookup.
 */
export function sender_event(
  sql: ReadSql,
  conversation_id: string,
  sender_message_id: string,
  order: 'ASC' | 'DESC',
) {
  const match = `SELECT conversation_id,sequence,kind,payload,created_at FROM conversation_events
    WHERE conversation_id=? AND json_extract(payload,'$.sender_message_id')=?`;
  return sql.get<Omit<StoredConversationEvent, 'payload'> & { payload: string }>(
    `${match} AND ${PROMPT_OUTCOMES}
     UNION ALL
     ${match} AND kind='message_to_owner'
     ORDER BY sequence ${order} LIMIT 1`,
    [conversation_id, sender_message_id, conversation_id, sender_message_id],
  );
}

/**
 * Whether the User wrote one of the messages that the agent works on. Messages that go out together
 * each have their own prompt, so the turn is all prompts since the end of the turn before.
 */
export function user_wrote_in_turn(sql: ReadSql, conversation_id: string): boolean {
  const last = (kind: string, before: number) =>
    sql.get<{ sequence: number | null }>(
      'SELECT MAX(sequence) AS sequence FROM conversation_events WHERE conversation_id=? AND kind=? AND sequence<?',
      [conversation_id, kind, before],
    )?.sequence ?? 0;
  const turn_before = last('turn_ended', last('prompt', Number.MAX_SAFE_INTEGER));
  return (
    sql.get(
      "SELECT 1 FROM conversation_events WHERE conversation_id=? AND kind='prompt' AND sequence>? AND json_extract(payload,'$.sender.kind')='owner' LIMIT 1",
      [conversation_id, turn_before],
    ) !== undefined
  );
}
