import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Database } from '../../core/database/contracts.ts';

const KEY_BYTES = 32;
/**
 * Read the key of the saved logins and keys. If it is missing or differs from the key that the
 * database knows, keep the unreadable logins aside and show each account as signed out, so that the
 * home still works. Call it before the first `seal`.
 */
export function open_connector_key(
  database: Database,
  paths: { directory: string; key: string },
  now: number,
): string {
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
    database.write((tx) => {
      tx.run(
        'INSERT INTO connection_store(singleton,key_fingerprint) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET key_fingerprint=excluded.key_fingerprint',
        [current],
      );
      if (logins_lost)
        tx.run(
          `UPDATE connection_accounts SET state='signed_out',connector_id=NULL,
            stopped_at=coalesce(stopped_at,?),updated_at=?`,
          [now, now],
        );
    });
  return key!.toString('base64');
}
function fingerprint(key: Buffer): string {
  return createHash('sha256').update('connections:').update(key).digest('hex');
}

const SEAL = 'aes-256-gcm';
const SEAL_IV_BYTES = 12;
const SEAL_TAG_BYTES = 16;
/** Seals a secret that Regular Staff itself must read again, with the key of the saved logins. */
export function seal(key_path: string, text: string): string {
  const iv = randomBytes(SEAL_IV_BYTES);
  const cipher = createCipheriv(SEAL, readFileSync(key_path), iv);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
}
/** Null when the key changed since. The person then gives the secret again. */
export function unseal(key_path: string, sealed: string): string | null {
  const bytes = Buffer.from(sealed, 'base64');
  const text = SEAL_IV_BYTES + SEAL_TAG_BYTES;
  try {
    const decipher = createDecipheriv(
      SEAL,
      readFileSync(key_path),
      bytes.subarray(0, SEAL_IV_BYTES),
    );
    decipher.setAuthTag(bytes.subarray(SEAL_IV_BYTES, text));
    return decipher.update(bytes.subarray(text), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }
}
