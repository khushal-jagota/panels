import type { SchemaStepBody } from './contracts.ts';

/** The Devices list shows when each app was added, and Remove marks an app as removed.
 * The first-seen time of an existing row is its last-seen time: no earlier fact exists. */
export const device_records_step: SchemaStepBody = {
  revision: 'ts_20270103_device_records',
  apply(tx) {
    tx.run('ALTER TABLE client_versions ADD COLUMN first_seen_at INTEGER NOT NULL DEFAULT 0');
    tx.run('UPDATE client_versions SET first_seen_at=last_seen_at');
    tx.run('ALTER TABLE client_versions ADD COLUMN removed_at INTEGER');
  },
};
