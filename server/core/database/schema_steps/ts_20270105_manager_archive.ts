import type { SchemaStepBody } from './contracts.ts';

/** When a Manager was archived. An archived Manager is also settled, so one rule quiets both. */
export const manager_archive_step: SchemaStepBody = {
  revision: 'ts_20270105_manager_archive',
  apply(tx) {
    tx.run(
      'ALTER TABLE managers ADD COLUMN archived_at INTEGER CHECK(archived_at IS NULL OR settled=1)',
    );
  },
};
