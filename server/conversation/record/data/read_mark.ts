import type { TransactionSql } from '../../../core/database/contracts.ts';
import { USER_MESSAGE } from '../../../shared/conversation.ts';

/**
 * Every message up to the read mark is finished. A message that the User finished while an older
 * one still waits stands beside the mark, until the mark reaches it.
 */
export function finish_owner_messages(
  tx: TransactionSql,
  conversation_id: string,
  { through, sequences = [] }: { through: number; sequences?: readonly number[] },
): void {
  const held = tx.get<{ mark: number; finished: string }>(
    'SELECT owner_read_through_sequence mark,owner_finished_sequences finished FROM conversations WHERE conversation_id=?',
    [conversation_id],
  );
  if (!held) return;
  let mark = Math.max(held.mark, through);
  const beside = JSON.parse(held.finished) as number[];
  const finished = new Set<number>();
  if (beside.length || sequences.length) {
    const named = new Set([...beside, ...sequences]);
    const waiting = tx.all<{ sequence: number }>(
      `SELECT sequence FROM conversation_events WHERE conversation_id=? AND kind='${USER_MESSAGE}' AND sequence>? ORDER BY sequence`,
      [conversation_id, mark],
    );
    let reached = true;
    for (const { sequence } of waiting) {
      if (!named.has(sequence)) reached = false;
      else if (reached) mark = sequence;
      else finished.add(sequence);
    }
  }
  tx.run(
    'UPDATE conversations SET owner_read_through_sequence=?,owner_finished_sequences=? WHERE conversation_id=?',
    [mark, JSON.stringify([...finished]), conversation_id],
  );
}
