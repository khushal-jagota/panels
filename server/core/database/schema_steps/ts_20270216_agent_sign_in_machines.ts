/** The machines whose agents use the sign-ins of the home. */
import type { SchemaStepBody } from './contracts.ts';

export const agent_sign_in_machines_step: SchemaStepBody = {
  revision: 'ts_20270216_agent_sign_in_machines',
  apply(tx) {
    tx.run(
      'CREATE TABLE agent_sign_in_machines (machine_id TEXT PRIMARY KEY REFERENCES machines(machine_id) ON DELETE CASCADE)',
    );
  },
};
