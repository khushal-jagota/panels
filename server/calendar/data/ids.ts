/**
 * Our ids beside those of a service. The outside id is a hash, so that it can be compared and not
 * read: it can hold a mail address. The rows stay when an account goes, so that old links work
 * after a new sign-in.
 */
import { createHash, randomUUID } from 'node:crypto';
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';

/** The person at the service and not the account, because a new sign-in can make a new account. */
export interface OutsidePerson {
  readonly service: string;
  readonly outside_person: string;
}
export type OutsideName =
  | { readonly calendar: string }
  | { readonly calendar: string; readonly event: string }
  | { readonly uid: string; readonly day_alone: string | null };

function hash({ service, outside_person }: OutsidePerson, name: OutsideName): string {
  const parts =
    'uid' in name
      ? ['uid', name.uid, name.day_alone]
      : 'event' in name
        ? ['event', name.calendar, name.event]
        : ['calendar', name.calendar];
  return createHash('sha256')
    .update(JSON.stringify([service, outside_person, ...parts]))
    .digest('base64url');
}
export const new_id = (): string => randomUUID();
export const known_id = (sql: ReadSql, person: OutsidePerson, name: OutsideName): string | null =>
  sql.get<{ id: string }>('SELECT id FROM calendar_outside_ids WHERE outside=?', [
    hash(person, name),
  ])?.id ?? null;
/** The newest one counts, because a service can give an event a new id. */
export function keep_id(
  tx: TransactionSql,
  person: OutsidePerson,
  name: OutsideName,
  id: string,
): void {
  if (known_id(tx, person, name) === id) return;
  tx.run('INSERT OR REPLACE INTO calendar_outside_ids(outside,id) VALUES (?,?)', [
    hash(person, name),
    id,
  ]);
}
