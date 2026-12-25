import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { CONNECTIONS_DATABASE_FILE, CONNECTIONS_DIRECTORY } from './configuration.ts';

/** Kept apart from the logins, so that a backup never holds both. */
export const CONNECTIONS_KEY_FILE = 'connection-secrets/key';
export function connection_paths(database_path: string) {
  const root = dirname(database_path);
  return {
    directory: join(root, CONNECTIONS_DIRECTORY),
    key: join(root, CONNECTIONS_KEY_FILE),
  };
}
const KEY_BYTES = 32;

/**
 * Holds the one key of the saved logins and keys. It opens itself at each use, and only here is it
 * decided that the logins are lost.
 */
export class Vault {
  private readonly database: Database;
  private readonly paths: ReturnType<typeof connection_paths>;
  private readonly now: () => number;
  constructor(database: Database, database_path: string, now: () => number) {
    this.database = database;
    this.paths = connection_paths(database_path);
    this.now = now;
  }
  /** The key as the connector takes it, for the logins in its folder. */
  open_for_connector(): string {
    const known = this.database.read(known_fingerprint);
    const key = this.current(known) ?? this.database.write((tx) => this.renew(tx, known));
    mkdirSync(this.paths.directory, { recursive: true, mode: 0o700 });
    return passphrase(key);
  }
  seal(tx: TransactionSql, text: string): string {
    const known = known_fingerprint(tx);
    const key = this.current(known) ?? this.renew(tx, known);
    const iv = randomBytes(SEAL_IV_BYTES);
    const cipher = createCipheriv(SEAL, key, iv);
    const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString('base64');
  }
  /** Null when the key is missing or changed since. The person then gives the secret again. */
  unseal(sealed: string): string | null {
    const bytes = Buffer.from(sealed, 'base64');
    const text = SEAL_IV_BYTES + SEAL_TAG_BYTES;
    try {
      const decipher = createDecipheriv(
        SEAL,
        readFileSync(this.paths.key),
        bytes.subarray(0, SEAL_IV_BYTES),
      );
      decipher.setAuthTag(bytes.subarray(SEAL_IV_BYTES, text));
      return decipher.update(bytes.subarray(text), undefined, 'utf8') + decipher.final('utf8');
    } catch {
      return null;
    }
  }
  private current(known: string | undefined): Buffer | null {
    const key = read_key(this.paths.key);
    return key !== null && fingerprint(key) === known ? key : null;
  }
  /**
   * The first key, or a key that the database does not know. If the logins are there and no key
   * opens them, they and the wrong key go aside and each account shows as signed out, so that the
   * home still works. The folder alone says nothing, because a file for a tool also makes it.
   */
  private renew(tx: TransactionSql, known: string | undefined): Buffer {
    const { paths } = this;
    const found = read_key(paths.key);
    // A restored database can know an older key than the logins that stayed on the home.
    const works = found !== null && (known === undefined || saved_logins_open(paths));
    const has_logins = existsSync(logins_file(paths.directory));
    const logins_lost = !works && (known !== undefined || has_logins);
    if (logins_lost && has_logins) {
      const aside = paths.directory + '.no-key';
      rmSync(aside, { recursive: true, force: true });
      renameSync(paths.directory, aside);
    }
    const key = works ? found : randomBytes(KEY_BYTES);
    if (!works) {
      mkdirSync(dirname(paths.key), { recursive: true, mode: 0o700 });
      if (existsSync(paths.key)) renameSync(paths.key, paths.key + '.before');
      writeFileSync(paths.key + '.next', key, { mode: 0o600, flush: true });
      renameSync(paths.key + '.next', paths.key);
    }
    tx.run(
      'INSERT INTO connection_store(singleton,key_fingerprint) VALUES(1,?) ON CONFLICT(singleton) DO UPDATE SET key_fingerprint=excluded.key_fingerprint',
      [fingerprint(key)],
    );
    if (logins_lost)
      tx.run(
        `UPDATE connection_accounts SET state='signed_out',connector_id=NULL,
          stopped_at=coalesce(stopped_at,?),updated_at=?`,
        [this.now(), this.now()],
      );
    return key;
  }
}
const known_fingerprint = (sql: ReadSql): string | undefined =>
  sql.get<{ key_fingerprint: string }>('SELECT key_fingerprint FROM connection_store')
    ?.key_fingerprint;
function read_key(path: string): Buffer | null {
  const key = existsSync(path) ? readFileSync(path) : null;
  return key?.length === KEY_BYTES ? key : null;
}
const logins_file = (directory: string): string =>
  join(directory, basename(CONNECTIONS_DATABASE_FILE));
const passphrase = (key: Buffer): string => key.toString('base64');

/** True if the logins on this home are whole and their key opens them. Nothing else may run then. */
export function saved_logins_open(paths: { directory: string; key: string }): boolean {
  const file = logins_file(paths.directory);
  const key = read_key(paths.key);
  if (key === null || !existsSync(file)) return false;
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
