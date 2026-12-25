import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Database } from '../../core/database/contracts.ts';

const KEY_BYTES = 32;
export interface ConnectorKey {
  value: string;
  /** The saved logins cannot be read, because their key is gone. */
  logins_lost: boolean;
}
/**
 * Read the key of the saved logins. If it is missing or differs from the key that the database
 * knows, keep the unreadable logins aside and start empty, so that the home still works.
 */
export function open_connector_key(
  database: Database,
  paths: { directory: string; key: string },
): ConnectorKey {
  const known = database.read(
    (sql) =>
      sql.get<{ key_fingerprint: string }>('SELECT key_fingerprint FROM connection_store')
        ?.key_fingerprint,
  );
  let key = existsSync(paths.key) ? readFileSync(paths.key) : null;
  if (key !== null && key.length !== KEY_BYTES) key = null;
  const matches = key !== null && (known === undefined || fingerprint(key) === known);
  const logins_lost = !matches && (known !== undefined || existsSync(paths.directory));
  if (logins_lost && existsSync(paths.directory)) {
    const aside = paths.directory + '.no-key';
    rmSync(aside, { recursive: true, force: true });
    renameSync(paths.directory, aside);
  }
  if (!matches) {
    key = randomBytes(KEY_BYTES);
    mkdirSync(dirname(paths.key), { recursive: true, mode: 0o700 });
    writeFileSync(paths.key + '.next', key, { mode: 0o600, flush: true });
    renameSync(paths.key + '.next', paths.key);
  }
  mkdirSync(paths.directory, { recursive: true, mode: 0o700 });
  const current = fingerprint(key!);
  if (current !== known)
    database.write((tx) =>
      tx.run(
        'INSERT INTO connection_store(singleton,key_fingerprint) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET key_fingerprint=excluded.key_fingerprint',
        [current],
      ),
    );
  return { value: key!.toString('base64'), logins_lost };
}
function fingerprint(key: Buffer): string {
  return createHash('sha256').update('connections:').update(key).digest('hex');
}
