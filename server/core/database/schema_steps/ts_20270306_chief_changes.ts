import type { SchemaStepBody } from './contracts.ts';

/** What The Boss changed with the rights of the User, and `chief` as the one who turned a script off.
 * SQLite cannot change the check of a column, so a new column takes its place. */
export const chief_changes_step: SchemaStepBody = {
  revision: 'ts_20270306_chief_changes',
  apply(tx) {
    tx.run(`CREATE TABLE chief_changes (change_id INTEGER PRIMARY KEY AUTOINCREMENT,
      changed_at INTEGER NOT NULL, method TEXT NOT NULL, path TEXT NOT NULL)`);
    tx.run(
      "ALTER TABLE watch_scripts ADD COLUMN off_by_next TEXT CHECK(off_by_next IN ('owner','agent','chief'))",
    );
    tx.run('UPDATE watch_scripts SET off_by_next=off_by');
    tx.run('ALTER TABLE watch_scripts DROP COLUMN off_by');
    tx.run('ALTER TABLE watch_scripts RENAME COLUMN off_by_next TO off_by');
  },
};
