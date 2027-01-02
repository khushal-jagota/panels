import type { SchemaStepBody } from './contracts.ts';

/** Freeze the choice that an unnamed start made before this update. */
export const saved_accounts_step: SchemaStepBody = {
  revision: 'ts_20270310_saved_accounts',
  apply(tx) {
    for (const [table, prefix, machine] of [
      ['tickets', 'employee', 'machine_id'],
      [
        'managers',
        'manager',
        "(SELECT machine_id FROM agents WHERE agent_key='manager_'||managers.id)",
      ],
      ['manager_launch_defaults', 'employee', 'NULL'],
    ]) {
      const program = prefix + '_backend';
      const account = prefix + '_account_id';
      tx.run(`UPDATE ${table} SET ${account}=CASE
        WHEN ${machine}='cloud' OR ${machine} IN (SELECT machine_id FROM agent_sign_in_machines)
          THEN ${program}
        ELSE COALESCE((SELECT account_id FROM agent_accounts
          WHERE backend_key=${table}.${program} AND is_default=1 AND removed_at IS NULL),${program})
        END WHERE ${account} IS NULL`);
    }
    tx.run('UPDATE conversations SET account_id=backend_key WHERE account_id IS NULL');
  },
};
