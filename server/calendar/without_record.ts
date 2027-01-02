/**
 * Stands in for `apply` of the shared record (`server/things/`) until that can write. It puts a
 * change of our own reading into the copy and notes nothing. "Saving" takes this file out and hands
 * the real `apply` to `Events`.
 */
import type { TransactionSql } from '../core/database/contracts.ts';
import type { Act } from '../things/index.ts';
import { write } from './write.ts';
import type { EventChange } from './write.ts';

export type Apply = (tx: TransactionSql, act: Act, changes: readonly EventChange[]) => void;
export const apply_without_record: Apply = (tx, act, changes) => {
  for (const answer of write(tx, act, changes).stopped.values())
    throw new Error(`The copy did not take what the service says: ${JSON.stringify(answer)}`);
};
