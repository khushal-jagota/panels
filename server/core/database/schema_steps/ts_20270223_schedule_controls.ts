import type { SchemaStepBody } from './contracts.ts';

export const schedule_controls_step: SchemaStepBody = {
  revision: 'ts_20270223_schedule_controls',
  apply(tx) {
    tx.run(
      "ALTER TABLE manager_schedules ADD COLUMN paused_by TEXT CHECK(paused_by IN ('owner','agent'))",
    );
    tx.run('ALTER TABLE measure_sources ADD COLUMN paused_by_user INTEGER NOT NULL DEFAULT 0');
    tx.run('ALTER TABLE measure_sources ADD COLUMN schedule_from INTEGER');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN timing TEXT');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN completed_at INTEGER');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN last_usage TEXT');
    tx.run('ALTER TABLE watch_scripts ADD COLUMN timer_revision INTEGER NOT NULL DEFAULT 0');
  },
};
