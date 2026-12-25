/** Accounts exist at home, and each choice and each conversation can hold one. */
import type { SchemaStepBody } from './contracts.ts';

export const agent_accounts_step: SchemaStepBody = {
  revision: 'ts_20270216_agent_accounts',
  apply(tx, data) {
    tx.run(`CREATE TABLE agent_accounts (
      account_id TEXT PRIMARY KEY, backend_key TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE,
      owner_kind TEXT NOT NULL CHECK(owner_kind IN ('person','team')), owner_id TEXT NOT NULL,
      is_default INTEGER NOT NULL CHECK(is_default IN (0,1)), created_at INTEGER NOT NULL, removed_at INTEGER,
      CHECK(is_default=0 OR removed_at IS NULL))`);
    tx.run(`CREATE UNIQUE INDEX agent_accounts_name
      ON agent_accounts(backend_key,owner_kind,owner_id,name) WHERE removed_at IS NULL`);
    tx.run(`CREATE UNIQUE INDEX agent_accounts_default
      ON agent_accounts(backend_key,owner_kind,owner_id) WHERE is_default=1`);

    // Empty means that nobody named an account.
    tx.run('ALTER TABLE tickets ADD COLUMN employee_account_id TEXT');
    tx.run('ALTER TABLE managers ADD COLUMN manager_account_id TEXT');
    tx.run('ALTER TABLE manager_launch_defaults ADD COLUMN employee_account_id TEXT');

    // Every conversation stays on the login that it has: the first account of its program.
    tx.run('ALTER TABLE conversations ADD COLUMN account_id TEXT');
    // This trigger would publish every conversation again.
    const [trigger] = data!.all<{ sql: string }>(
      "SELECT sql FROM sqlite_schema WHERE type='trigger' AND name='signal_source_conversations_update'",
    );
    tx.run('DROP TRIGGER signal_source_conversations_update');
    tx.run('UPDATE conversations SET account_id=backend_key');
    tx.run(trigger.sql);
  },
};
