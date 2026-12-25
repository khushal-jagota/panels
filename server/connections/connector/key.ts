import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { Database } from '../../core/database/contracts.ts';
import { CONNECTIONS_DATABASE_FILE } from '../configuration.ts';

const KEY_BYTES = 32;
/**
 * Read the key of the saved logins and keys. If it is missing or does not open the logins, keep the
 * logins and the key aside and show each account as signed out, so that the home still works. Call
 * it before the first `seal`.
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
  // A restored database can know an older key than the logins that stayed on the home.
  const matches =
    key !== null && (known === undefined || fingerprint(key) === known || saved_logins_open(paths));
  const logins_lost =
    !matches &&
    (known !== undefined || existsSync(join(paths.directory, basename(CONNECTIONS_DATABASE_FILE))));
  if (logins_lost && existsSync(paths.directory)) {
    const aside = paths.directory + '.no-key';
    rmSync(aside, { recursive: true, force: true });
    renameSync(paths.directory, aside);
  }
  if (!matches) {
    key = randomBytes(KEY_BYTES);
    mkdirSync(dirname(paths.key), { recursive: true, mode: 0o700 });
    if (existsSync(paths.key)) renameSync(paths.key, paths.key + '.before');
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
  return passphrase(key!);
}
const passphrase = (key: Buffer): string => key.toString('base64');

/** True if the logins on this home are whole and their key opens them. Nothing else may run then. */
export function saved_logins_open(paths: { directory: string; key: string }): boolean {
  const file = join(paths.directory, basename(CONNECTIONS_DATABASE_FILE));
  if (!existsSync(paths.key) || !existsSync(file)) return false;
  const key = readFileSync(paths.key);
  if (key.length !== KEY_BYTES) return false;
  try {
    const logins = new BetterSqlite3(file, { fileMustExist: true });
    try {
      if (logins.pragma('quick_check', { simple: true }) !== 'ok') return false;
      const sealed = logins
        .prepare('SELECT value FROM connections UNION ALL SELECT value FROM oauth_client_configs')
        .pluck()
        .all() as string[];
      const opened_by = scryptSync(passphrase(key), CONNECTOR_SALT, KEY_BYTES);
      return sealed.length === 0 || sealed.some((value) => connector_value_opens(value, opened_by));
    } finally {
      logins.close();
    }
  } catch (error) {
    console.warn('the saved logins could not be read', error instanceof Error ? error.name : '');
    return false;
  }
}
// The connector gives out no way to try a key, so this repeats its own form of a sealed value.
const CONNECTOR_SALT = 'oomol-connect-local-secret-store-v1';
const CONNECTOR_PREFIX = 'enc:v1:';
function connector_value_opens(value: string, key: Buffer): boolean {
  if (!value.startsWith(CONNECTOR_PREFIX)) return false;
  const [iv, tag, sealed] = value
    .slice(CONNECTOR_PREFIX.length)
    .split('.')
    .map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !sealed) return false;
  try {
    const opened = createDecipheriv(SEAL, key, iv);
    opened.setAuthTag(tag);
    opened.update(sealed);
    opened.final();
    return true;
  } catch {
    return false;
  }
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
