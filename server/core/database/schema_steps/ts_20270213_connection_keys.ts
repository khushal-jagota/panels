/**
 * Saved keys and key requests become part of Connections. The installer cannot read a key file, so
 * the old values wait in `connection_keys_to_move`, and the first start seals them again.
 */
import type { SchemaStepBody } from './contracts.ts';

export const connection_keys_step: SchemaStepBody = {
  revision: 'ts_20270213_connection_keys',
  apply(tx) {
    tx.run(
      "CREATE TABLE connection_keys (key_id TEXT PRIMARY KEY, name TEXT NOT NULL, auth_kind TEXT NOT NULL CHECK (auth_kind IN ('bearer','header','basic','fields')), header_name TEXT, revision INTEGER NOT NULL CHECK (revision>0), created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL)",
    );
    tx.run('CREATE INDEX connection_keys_name ON connection_keys(name)');
    tx.run(
      'CREATE TABLE connection_key_values (key_id TEXT NOT NULL REFERENCES connection_keys(key_id) ON DELETE CASCADE, name TEXT NOT NULL, sealed TEXT NOT NULL, PRIMARY KEY (key_id, name))',
    );
    tx.run(
      'CREATE TABLE connection_keys_to_move (key_id TEXT PRIMARY KEY REFERENCES connection_keys(key_id) ON DELETE CASCADE, encryption_context BLOB NOT NULL, nonce BLOB NOT NULL, ciphertext BLOB NOT NULL)',
    );
    tx.run('CREATE TABLE connection_keys_moved_in (name TEXT PRIMARY KEY)');
    tx.run(
      'INSERT INTO connection_keys (key_id,name,auth_kind,revision,created_at,updated_at) SELECT id,name,auth_kind,revision,created_at,updated_at FROM credentials',
    );
    tx.run(
      'INSERT INTO connection_keys_to_move (key_id,encryption_context,nonce,ciphertext) SELECT id,encryption_context,nonce,ciphertext FROM credentials',
    );
    tx.run('DROP TABLE credentials');
    tx.run('ALTER TABLE credential_requests RENAME TO connection_key_requests');
    tx.run(
      'ALTER TABLE credential_request_delivery_attempts RENAME TO connection_key_request_delivery_attempts',
    );
  },
};
