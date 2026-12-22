/** Persistent target generations separate admission from slow lifecycle work. */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';

function archived_manager(sql: ReadSql, target: Principal): { id: string; title: string } | null {
  if (target.kind !== 'manager') return null;
  return (
    sql.get<{ id: string; title: string }>(
      'SELECT id,title FROM managers WHERE id=? AND archived_at IS NOT NULL',
      [target.id],
    ) ?? null
  );
}
/** Whether a recipient can take a prompt now: no lifecycle change holds it, and it is not archived. */
export function recipient_is_available(sql: ReadSql, target: Principal): boolean {
  return !recipient_lifecycle(sql, target).retiring && archived_manager(sql, target) === null;
}
interface HeldTickets {
  readonly ticket_ids: ReadonlySet<string>;
  readonly conversation_ids: ReadonlySet<string | null>;
}
/** The Tickets that wait for their delete with their Manager, one entry for each running delete. */
const tickets_being_deleted = new Set<HeldTickets>();
/**
 * Take no message and start no work on these Tickets until the release. This is not stored, so a
 * delete that fails or a server that stops leaves no Ticket closed.
 */
export function hold_tickets_for_deletion(
  tickets: readonly { id: string; conversation_id: string | null }[],
): () => void {
  const held = {
    ticket_ids: new Set(tickets.map((ticket) => ticket.id)),
    conversation_ids: new Set(tickets.map((ticket) => ticket.conversation_id)),
  };
  tickets_being_deleted.add(held);
  return () => tickets_being_deleted.delete(held);
}
/** Messages that already wait in this conversation stay there: its Ticket can remain. */
export function conversation_waits_for_deletion(conversation_id: string): boolean {
  return [...tickets_being_deleted].some((held) => held.conversation_ids.has(conversation_id));
}
export function recipient_lifecycle(
  sql: ReadSql,
  target: Principal,
): { generation: number; retiring: number } {
  const stored = stored_lifecycle(sql, target);
  if (target.kind === 'ticket')
    for (const held of tickets_being_deleted)
      if (held.ticket_ids.has(target.id)) return { ...stored, retiring: 1 };
  return stored;
}
function stored_lifecycle(
  sql: ReadSql,
  target: Principal,
): { generation: number; retiring: number } {
  return (
    sql.get<{ generation: number; retiring: number }>(
      'SELECT generation,retiring FROM recipient_lifecycles WHERE recipient_kind=? AND recipient_id=?',
      [target.kind, target.id],
    ) ?? { generation: 0, retiring: 0 }
  );
}
export function require_recipient_available(sql: ReadSql, target: Principal): void {
  // A crash or failed cleanup retains the fence until an explicit lifecycle retry proves it.
  // Refuse this send terminally so the sender's inbox can admit its later writes.
  if (recipient_lifecycle(sql, target).retiring)
    throw new PlannerError(
      'validation',
      'The recipient has an unfinished restart, reset, cleanup, deletion, or move. Retry that lifecycle operation before sending another message.',
    );
  const archived = archived_manager(sql, target);
  if (archived !== null)
    throw new PlannerError(
      'validation',
      `Manager "${archived.title}" is archived. Restore it before you send it a message.`,
      { manager_id: archived.id },
    );
}
export function begin_recipient_lifecycle(tx: TransactionSql, target: Principal): number {
  tx.run(
    'INSERT INTO recipient_lifecycles VALUES(?,?,1,1) ON CONFLICT(recipient_kind,recipient_id) DO UPDATE SET generation=generation+1,retiring=1',
    [target.kind, target.id],
  );
  return recipient_lifecycle(tx, target).generation;
}
export function finish_recipient_lifecycle(
  tx: TransactionSql,
  target: Principal,
  generation: number,
): void {
  const result = tx.run(
    'UPDATE recipient_lifecycles SET retiring=0 WHERE recipient_kind=? AND recipient_id=? AND generation=?',
    [target.kind, target.id, generation],
  );
  if (!result.changes)
    throw new PlannerError('retry_later', 'A newer lifecycle operation owns the recipient.');
}
