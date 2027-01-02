import { createHash } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { WrittenThing } from '../contracts.ts';

/** An outside id can hold a mail address, and the pair stays after the account is gone. */
const sha256 = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');

export function thing_with_outside_id(
  sql: ReadSql,
  kind: string,
  outside_id: string,
): string | null {
  return (
    sql.get<{ thing_id: string }>(
      'SELECT thing_id FROM thing_outside_ids WHERE kind=? AND outside_id_sha256=?',
      [kind, sha256(outside_id)],
    )?.thing_id ?? null
  );
}
/** One thing can get several, because a service can give it a new id. */
export function keep_outside_id(
  tx: TransactionSql,
  { kind, id, outside_id }: Required<WrittenThing>,
): void {
  const other = thing_with_outside_id(tx, kind, outside_id);
  if (other === id) return;
  if (other !== null) throw new Error(`The outside id of ${kind} ${id} belongs to ${other}.`);
  tx.run('INSERT INTO thing_outside_ids(kind,outside_id_sha256,thing_id) VALUES (?,?,?)', [
    kind,
    sha256(outside_id),
    id,
  ]);
}
