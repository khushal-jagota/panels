/** What the memory learns from, beside its approval in Connections: Slack channels and public links. */
import type { SchemaStepBody } from './contracts.ts';

export const memory_sources_step: SchemaStepBody = {
  revision: 'ts_20270215_memory_sources',
  apply(tx) {
    // `person` tells if the channels and the place of the last read belong to who is signed in now.
    tx.run(
      `CREATE TABLE memory_source_accounts (
        account_id TEXT PRIMARY KEY REFERENCES connection_accounts(account_id) ON DELETE CASCADE,
        person TEXT,
        channels TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(channels)),
        last_read TEXT CHECK (last_read IS NULL OR json_valid(last_read)))`,
    );
    tx.run(
      'CREATE TABLE memory_source_links (link_id TEXT PRIMARY KEY, url TEXT NOT NULL UNIQUE, added_at INTEGER NOT NULL)',
    );
  },
};
