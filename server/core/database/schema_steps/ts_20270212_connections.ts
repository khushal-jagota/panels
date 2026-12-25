/** The accounts that every agent can use, their permissions, and the cards that ask about them. */
import type { SchemaStepBody } from './contracts.ts';

export const connections_step: SchemaStepBody = {
  revision: 'ts_20270212_connections',
  apply(tx) {
    // `custom_base` says what a tool without its own choice does under Custom. It is null until the
    // person selects Custom.
    tx.run(
      "CREATE TABLE connection_accounts (account_id TEXT PRIMARY KEY, service TEXT NOT NULL, service_name TEXT NOT NULL, connector_service TEXT NOT NULL, mcp_address TEXT, connector_id TEXT UNIQUE, provider_account_id TEXT, name TEXT, auth_type TEXT NOT NULL, sealed_setup TEXT, permission TEXT NOT NULL CHECK (permission IN ('none','changes','custom')), custom_base TEXT CHECK (custom_base IN ('none','changes')), state TEXT NOT NULL CHECK (state IN ('active','signed_out')), stopped_at INTEGER, checked_at INTEGER, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    tx.run(
      "CREATE TABLE connection_tool_choices (account_id TEXT NOT NULL REFERENCES connection_accounts(account_id) ON DELETE CASCADE, tool TEXT NOT NULL, choice TEXT NOT NULL CHECK (choice IN ('allow','ask','off')), PRIMARY KEY (account_id, tool))",
    );
    // A built-in script has no SHA-256, because each update of Regular Staff would end its approval.
    tx.run(
      "CREATE TABLE connection_script_approvals (approval_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES connection_accounts(account_id) ON DELETE CASCADE, built_in INTEGER NOT NULL CHECK (built_in IN (0,1)), script_id TEXT NOT NULL, name TEXT NOT NULL, script_sha256 TEXT, covers TEXT NOT NULL CHECK (covers IN ('reading','everything')), approved_at INTEGER NOT NULL, UNIQUE (account_id, built_in, script_id), CHECK ((script_sha256 IS NULL) = (built_in = 1)))",
    );
    tx.run(
      'CREATE TABLE connection_permission_changes (change_id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES connection_accounts(account_id) ON DELETE CASCADE, before_json TEXT NOT NULL, after_json TEXT NOT NULL, changed_at INTEGER NOT NULL)',
    );
    tx.run(
      'CREATE TABLE connection_cards (card_id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, requester_kind TEXT NOT NULL, requester_id TEXT NOT NULL, account_id TEXT, body TEXT NOT NULL, result TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)',
    );
    tx.run('CREATE INDEX connection_cards_conversation ON connection_cards(conversation_id)');
    tx.run(
      'CREATE TABLE connection_card_delivery_attempts (attempt_id TEXT PRIMARY KEY, card_id TEXT NOT NULL REFERENCES connection_cards(card_id), sender_message_id TEXT NOT NULL UNIQUE, prompt TEXT NOT NULL, status TEXT NOT NULL, refusal_reason TEXT, created_at INTEGER NOT NULL)',
    );
    tx.run(
      'CREATE TABLE connection_files (file_id TEXT PRIMARY KEY, owner_kind TEXT NOT NULL, owner_id TEXT NOT NULL, name TEXT NOT NULL, created_at INTEGER NOT NULL)',
    );
    tx.run(
      'CREATE TABLE connection_dangerous_mode (id INTEGER PRIMARY KEY CHECK (id=1), enabled INTEGER NOT NULL CHECK (enabled IN (0,1)), changed_at INTEGER NOT NULL)',
    );
    tx.run(
      'CREATE TABLE connection_store (singleton INTEGER PRIMARY KEY CHECK (singleton=1), key_fingerprint TEXT NOT NULL, voice_key_moved INTEGER NOT NULL DEFAULT 0 CHECK (voice_key_moved IN (0,1)))',
    );
  },
};
