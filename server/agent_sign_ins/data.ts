import type { ReadSql, TransactionSql } from '../core/database/contracts.ts';

export function mark(tx: TransactionSql, machine_id: string): void {
  tx.run('INSERT INTO agent_sign_in_machines(machine_id) VALUES(?) ON CONFLICT DO NOTHING', [
    machine_id,
  ]);
}
export const is_marked = (sql: ReadSql, machine_id: string): boolean =>
  sql.get('SELECT 1 FROM agent_sign_in_machines WHERE machine_id=?', [machine_id]) !== undefined;

/** The open Tickets and Managers of this agent on machines that use the sign-ins of the home. */
export const task_count = (sql: ReadSql, account_id: string): number =>
  sql.get<{ tasks: number }>(
    `SELECT count(*) AS tasks FROM agent_sign_in_machines JOIN (
       SELECT machine_id,employee_account_id AS account_id FROM tickets WHERE done_at IS NULL
       UNION ALL
       SELECT a.machine_id,m.manager_account_id FROM managers m
         JOIN agents a ON a.agent_key='manager_'||m.id WHERE m.settled=0
     ) USING(machine_id) WHERE account_id=?`,
    [account_id],
  )!.tasks;
