/** How the User wants The Boss and the Managers to work with them. */
import type { SchemaStepBody } from './contracts.ts';

export const working_texts_step: SchemaStepBody = {
  revision: 'ts_20270222_working_texts',
  apply(tx) {
    // The text for all has no Manager.
    tx.run(`CREATE TABLE working_texts (
      manager_id TEXT REFERENCES managers(id) ON DELETE CASCADE,
      locked INTEGER NOT NULL DEFAULT 0 CHECK(locked IN (0,1)),
      waiting TEXT CHECK(waiting IS NULL OR json_valid(waiting)),
      versions TEXT NOT NULL DEFAULT '[]' CHECK(json_valid(versions)))`);
    tx.run("CREATE UNIQUE INDEX working_texts_owner ON working_texts(coalesce(manager_id,''))");
  },
};
