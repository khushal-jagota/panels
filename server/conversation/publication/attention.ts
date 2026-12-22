/** The one reader of what a conversation needs from the User. Screens and alerts use it. */
import type { ReadSql } from '../../core/database/contracts.ts';
import type { ConversationAttention } from '../contracts.ts';
import { pendingCredentialConversations } from './coordinator.ts';
import { readDurableFactsFor } from './durable.ts';
import { idle_attention } from './idle.ts';
import { published_attention } from './persistence.ts';

/** A conversation with no publication yet reads as idle. An unknown conversation has no entry. */
export function current_attention(
  sql: ReadSql,
  conversation_ids: Iterable<string>,
): ReadonlyMap<string, ConversationAttention> {
  const ids = [...new Set(conversation_ids)];
  const result = new Map(published_attention(sql, ids));
  const missing = ids.filter((id) => !result.has(id));
  if (missing.length === 0) return result;
  const pending_keys = pendingCredentialConversations(sql, new Set(missing));
  for (const { conversation_id, durable } of readDurableFactsFor(sql, missing))
    result.set(conversation_id, {
      ...idle_attention(durable),
      awaiting_answer: pending_keys.has(conversation_id),
    });
  return result;
}
