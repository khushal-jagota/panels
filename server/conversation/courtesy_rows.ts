import type { TransactionSql } from '../core/database/contracts.ts';
import type { ConversationSystem } from './contracts.ts';
import type { EventMutation } from './record/contracts.ts';

/**
 * Rethrow a failure after the domain write, since its transaction already rolled back; swallowing
 * it would report a lost write as saved.
 */
export async function write_with_chat_rows<T>(
  conversations: ConversationSystem | null | undefined,
  conversation_id: string | null,
  recorded: (tx: TransactionSql) => EventMutation<T>,
  plain: () => T | Promise<T>,
): Promise<T> {
  if (conversation_id === null || !conversations?.record_events_transaction) return plain();
  let ran = false;
  try {
    return await conversations.record_events_transaction(conversation_id, (tx) => {
      ran = true;
      return recorded(tx);
    });
  } catch (error) {
    if (ran) throw error;
    console.error(
      `Chat ${conversation_id} refused its rows; the write commits without them.`,
      error,
    );
    return plain();
  }
}
