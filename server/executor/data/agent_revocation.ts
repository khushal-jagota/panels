/**
 * A delete or an archive does not wait for a process that does not stop. It takes the rights of
 * the process in its own write. The mark then keeps the stop open until the process is gone.
 */
import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import type { ChildReference } from '../../conversation/backends/contracts.ts';
import { STOP_REPEAT_SECONDS } from '../configuration.ts';

/** Every process that can still act for this Ticket, Manager or review loses its rights. */
export function revoke_agents(
  tx: TransactionSql,
  owner: { kind: 'ticket' | 'manager' | 'reviewer'; id: string; conversation_id: string | null },
  now: number,
): void {
  tx.run(
    'UPDATE executor_child_assignments SET revoked_at_ms=? WHERE principal_kind=? AND principal_id=? AND closed_at_ms IS NULL AND revoked_at_ms IS NULL',
    [now * 1000, owner.kind, owner.id],
  );
  tx.run('DELETE FROM agent_launch_tokens WHERE conversation_id=?', [owner.conversation_id]);
}

/** The processes of every conversation on this account lose their rights. Returns those that run. */
export function revoke_agents_of_account(
  tx: TransactionSql,
  account_id: string,
  now: number,
): string[] {
  const of_account =
    'conversation_id IN (SELECT conversation_id FROM conversations WHERE account_id=?)';
  tx.run(
    `UPDATE executor_child_assignments SET revoked_at_ms=? WHERE closed_at_ms IS NULL AND revoked_at_ms IS NULL AND ${of_account}`,
    [now * 1000, account_id],
  );
  tx.run(`DELETE FROM agent_launch_tokens WHERE ${of_account}`, [account_id]);
  return tx
    .all<{ conversation_id: string }>(
      `SELECT conversation_id FROM machine_runs WHERE stop_state<>'closed' AND ${of_account}`,
      [account_id],
    )
    .map((row) => row.conversation_id);
}

export function is_revoked(sql: ReadSql, child: ChildReference): boolean {
  return (
    sql.get(
      'SELECT 1 FROM executor_child_assignments WHERE executor_incarnation=? AND child_id=? AND revoked_at_ms IS NOT NULL',
      [child.executor_incarnation, child.child_id],
    ) !== undefined
  );
}

/** Revoked agents of this machine process that still have no proof of their stop and no open one. */
export function agents_to_stop_again(
  sql: ReadSql,
  executor_incarnation: string,
  now_ms: number,
): ChildReference[] {
  return sql.all<ChildReference>(
    `SELECT a.executor_incarnation,a.child_id,a.conversation_id
     FROM executor_child_assignments a JOIN machine_runs r USING(executor_incarnation,child_id,conversation_id)
     WHERE a.closed_at_ms IS NULL AND a.revoked_at_ms IS NOT NULL AND a.executor_incarnation=?
       AND r.stop_state<>'closed' AND NOT EXISTS(
         SELECT 1 FROM executor_commands c WHERE c.conversation_id=a.conversation_id
           AND c.child_id=a.child_id AND c.operation='stop'
           AND (c.state IN ('waiting','delivered') OR c.finished_at_ms>?))`,
    [executor_incarnation, now_ms - STOP_REPEAT_SECONDS * 1000],
  );
}

/** Managers that were deleted while their process ran, and whose processes are all gone now. */
export function deleted_managers_without_process(sql: ReadSql): string[] {
  return sql
    .all<{ id: string }>(
      `SELECT DISTINCT principal_id AS id FROM executor_child_assignments
       WHERE principal_kind='manager' AND revoked_at_ms IS NOT NULL
         AND principal_id NOT IN (SELECT id FROM managers)
         AND principal_id NOT IN (SELECT legacy_id FROM manager_id_replacements)
         AND principal_id NOT IN (SELECT principal_id FROM executor_child_assignments
           WHERE principal_kind='manager' AND closed_at_ms IS NULL)`,
    )
    .map((row) => row.id);
}
