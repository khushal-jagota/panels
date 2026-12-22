import type { SchemaStepBody } from './contracts.ts';

/**
 * What ties a Manager to packages: the one that it came from, its own draft, and the key that lets
 * this home publish that package again. The key is here so that every backup and move carries it.
 */
export const manager_packages_step: SchemaStepBody = {
  revision: 'ts_20270110_manager_packages',
  apply(tx) {
    tx.run(`CREATE TABLE manager_packages (
      manager_id TEXT PRIMARY KEY REFERENCES managers(id) ON DELETE CASCADE,
      added_package_id TEXT,
      draft TEXT, draft_revision INTEGER NOT NULL DEFAULT 0,
      package_id TEXT UNIQUE, publish_key TEXT,
      published_revision INTEGER, published_at INTEGER,
      CHECK ((package_id IS NULL) = (publish_key IS NULL)))`);
  },
};
