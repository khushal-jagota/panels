import { bind_schedule_accounts } from '../../../schedules/accounts.ts';
import type { SchemaStepBody } from './contracts.ts';

export const schedule_accounts_step: SchemaStepBody = {
  revision: 'ts_20270312_schedule_accounts',
  apply(tx, data) {
    if (!data) throw new Error('Schedule upgrades need the previous account choices.');
    const defaults = new Map(
      data
        .all<{ backend_key: string; account_id: string }>(
          "SELECT backend_key,account_id FROM agent_accounts WHERE is_default=1 AND owner_kind='person' AND owner_id='owner'",
        )
        .map((row) => [row.backend_key, row.account_id]),
    );
    const cloud = new Set(
      data
        .all<{ machine_id: string }>('SELECT machine_id FROM agent_sign_in_machines')
        .map((row) => row.machine_id),
    );
    cloud.add('cloud');
    data.text_function('schedule_accounts', (raw) => {
      const ticket: unknown = JSON.parse(raw);
      let changed = false;
      bind_schedule_accounts(ticket, (program, machine) => {
        changed = true;
        return cloud.has(machine) ? program : (defaults.get(program) ?? program);
      });
      return changed ? JSON.stringify(ticket) : raw;
    });
    tx.run(
      'UPDATE manager_schedules SET ticket=schedule_accounts(ticket) WHERE ticket IS NOT NULL',
    );
  },
};
