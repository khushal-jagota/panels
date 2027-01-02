import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';

const TRIGGERS =
  "SELECT name,sql FROM sqlite_schema WHERE type='trigger' AND tbl_name='conversations' ORDER BY name";
const DIRTY =
  "SELECT conversation_id FROM signal_publication_dirty WHERE conversation_id IN ('rose','fern')";

/** Old conversations keep their login, and older choices keep the original login. */
export function agent_accounts_upgrade(tx: TransactionSql) {
  tx.run(`INSERT INTO conversations(conversation_id,backend_key,workspace_folder,access,created_at)
    VALUES('rose','claude','garden','full',1),('fern','garden-agent','garden','full',2)`);
  tx.run(`INSERT INTO tickets(id,title,employee_backend,stage,ceiling,field_values,created_at,updated_at,workflow_json)
    VALUES('t_rose','Prune','claude','done','none','{}',1,1,'{"stages":[{"id":"done"}]}')`);
  const has_signals = tx.get("SELECT 1 FROM sqlite_schema WHERE name='signal_publication_dirty'");
  if (has_signals)
    tx.run("DELETE FROM signal_publication_dirty WHERE conversation_id IN ('rose','fern')");
  return {
    read: (sql: ReadSql) => ({
      conversations: sql.all(
        "SELECT conversation_id,backend_key,account_id FROM conversations WHERE conversation_id IN ('rose','fern') ORDER BY conversation_id",
      ),
      without_account: sql.get(
        'SELECT count(*) AS count FROM conversations WHERE account_id IS NULL',
      ),
      ticket: sql.get("SELECT title,employee_account_id FROM tickets WHERE id='t_rose'"),
      managers_without_account: sql.get(
        'SELECT count(*) AS count FROM managers WHERE manager_account_id IS NULL',
      ),
      accounts: sql.all('SELECT * FROM agent_accounts'),
      update_trigger: sql
        .all<{ name: string }>(TRIGGERS)
        .some(({ name }) => name === 'signal_source_conversations_update'),
      published_again: has_signals ? sql.all(DIRTY) : [],
    }),
    expected: {
      conversations: [
        { conversation_id: 'fern', backend_key: 'garden-agent', account_id: 'garden-agent' },
        { conversation_id: 'rose', backend_key: 'claude', account_id: 'claude' },
      ],
      without_account: { count: 0 },
      ticket: { title: 'Prune', employee_account_id: 'claude' },
      managers_without_account: { count: 0 },
      accounts: [],
      update_trigger: true,
      published_again: [],
    },
  };
}
