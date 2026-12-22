import type { SchemaStepBody } from './contracts.ts';

/**
 * When a delete or an archive took the rights of a machine agent whose process can still run. The
 * mark stays after a restore, so the old process never gets its rights back.
 */
export const agent_revocation_step: SchemaStepBody = {
  revision: 'ts_20270110_agent_revocation',
  apply(tx) {
    tx.run('ALTER TABLE executor_child_assignments ADD COLUMN revoked_at_ms INTEGER');
    tx.run(
      'CREATE INDEX executor_assignments_open_owner ON executor_child_assignments(principal_kind,principal_id) WHERE closed_at_ms IS NULL',
    );
  },
};
