import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { Principal } from '../../core/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { reviewedStage } from '../../shared/agentReviewer.ts';
import { conversation_owner_is_gone } from '../../agent_identity/data.ts';

/** The archived Manager that this recipient is, or works for. */
function archived_manager(sql: ReadSql, target: Principal): { id: string; title: string } | null {
  const manager_id =
    target.kind === 'manager'
      ? target.id
      : target.kind === 'ticket' || target.kind === 'reviewer'
        ? sql.get<{ manager_id: string }>('SELECT manager_id FROM tickets WHERE id=?', [
            target.kind === 'ticket' ? target.id : reviewedStage(target.id).ticket_id,
          ])?.manager_id
        : undefined;
  if (manager_id === undefined) return null;
  return (
    sql.get<{ id: string; title: string }>(
      'SELECT id,title FROM managers WHERE id=? AND archived_at IS NOT NULL',
      [manager_id],
    ) ?? null
  );
}
/**
 * Whether a notice for this recipient is worth keeping: it can take a prompt now, or it waits for
 * its own delete. A delete can fail, and then the notice must still be there.
 */
export function recipient_keeps_notices(sql: ReadSql, target: Principal): boolean {
  return (
    !stored_lifecycle(sql, target).retiring &&
    archived_manager(sql, target) === null &&
    !conversation_is_orphaned(sql, target)
  );
}
/** Its waiting messages stay in the queue and do not go out before a restore. */
export function waits_for_restore(sql: ReadSql, target: Principal): boolean {
  return archived_manager(sql, target) !== null;
}
/** The Ticket or the Manager that this conversation worked for is deleted. */
function conversation_is_orphaned(sql: ReadSql, target: { kind: string; id: string }): boolean {
  return target.kind === 'conversation' && conversation_owner_is_gone(sql, target.id);
}
/** An agent that stops for good, until a restore, or while its home goes to another machine. */
export interface AgentToStop {
  readonly kind: 'ticket' | 'manager' | 'chief' | 'reviewer';
  readonly id: string;
  readonly conversation_id: string | null;
}
/** The agents that wait for their delete, archive or move, one entry for each that runs. */
const being_stopped = new Set<readonly AgentToStop[]>();
/**
 * Take no message and start no work for these agents until the release. This is not stored, so a
 * delete or a move that fails, or a server that stops, leaves nothing closed.
 */
export function hold_agents_that_stop(agents: readonly AgentToStop[]): () => void {
  being_stopped.add(agents);
  return () => being_stopped.delete(agents);
}
function is_being_stopped(matches: (agent: AgentToStop) => boolean): boolean {
  return [...being_stopped].some((agents) => agents.some(matches));
}
/** Messages that already wait in this conversation stay there: its owner can remain. */
export function conversation_waits_for_deletion(conversation_id: string): boolean {
  return is_being_stopped((agent) => agent.conversation_id === conversation_id);
}
export function recipient_lifecycle(
  sql: ReadSql,
  target: Principal,
): { generation: number; retiring: number } {
  const stored = stored_lifecycle(sql, target);
  return is_being_stopped((agent) => agent.kind === target.kind && agent.id === target.id)
    ? { ...stored, retiring: 1 }
    : stored;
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
/** A conversation outlives its Ticket or Manager as a record. It starts nothing more. */
export function conversation_has_no_owner(): PlannerError {
  return new PlannerError('not_found', 'The Ticket or Manager of this conversation is deleted.');
}
export function require_recipient_available(sql: ReadSql, target: Principal): void {
  // A crash or failed cleanup retains the fence until an explicit lifecycle retry proves it.
  // Refuse this send terminally so the sender's inbox can admit its later writes.
  if (recipient_lifecycle(sql, target).retiring)
    throw new PlannerError(
      'validation',
      'The recipient has an unfinished restart, reset, cleanup, deletion, or move. Retry that lifecycle operation before sending another message.',
    );
  if (conversation_is_orphaned(sql, target)) throw conversation_has_no_owner();
  const archived = archived_manager(sql, target);
  if (archived !== null)
    throw new PlannerError(
      'validation',
      target.kind === 'manager'
        ? `Manager "${archived.title}" is archived. Restore it before you send it a message.`
        : `This Worker is archived with its Manager "${archived.title}". Restore the Manager before you send it a message.`,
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
