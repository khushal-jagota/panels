/** The one reader of what a conversation needs from the User. Screens and alerts use it. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { ConversationAttention } from '../contracts.ts';
import { connection_waits, sign_in_rows } from '../../connections/waiting.ts';
import type { ConnectionWait, ReviewSignIn } from '../../connections/waiting.ts';
import { readDurableFactsFor } from './durable.ts';
import { idle_attention } from './idle.ts';
import { published_attention } from './persistence.ts';

/** The facts that Connections adds. A question of the turn comes before what Connections asks. */
export function connection_attention(
  wait: ConnectionWait | undefined,
  review_sign_ins: readonly ReviewSignIn[] = [],
  open_question: boolean,
): Pick<
  ConversationAttention,
  'awaiting_answer' | 'review_ask' | 'review_sign_ins' | 'waiting_sign_ins'
> {
  return {
    awaiting_answer: open_question || wait !== undefined,
    review_ask:
      open_question || wait?.question
        ? { kind: 'question' }
        : review_sign_ins.length
          ? { kind: 'sign_in', card_id: review_sign_ins[0].card_id }
          : null,
    review_sign_ins,
    waiting_sign_ins: wait?.sign_ins ?? [],
  };
}

/** A conversation with no publication yet reads as idle. An unknown conversation has no entry. */
export function current_attention(
  sql: ReadSql,
  conversation_ids: Iterable<string>,
): ReadonlyMap<string, ConversationAttention> {
  const ids = [...new Set(conversation_ids)];
  const result = new Map(published_attention(sql, ids));
  const missing = ids.filter((id) => !result.has(id));
  if (missing.length === 0) return result;
  const waits = connection_waits(sql, missing);
  const { rows } = sign_in_rows(sql);
  for (const { conversation_id, durable } of readDurableFactsFor(sql, missing))
    result.set(conversation_id, {
      ...idle_attention(durable),
      ...connection_attention(waits.get(conversation_id), rows.get(conversation_id), false),
    });
  return result;
}
