import { createCipheriv, createDecipheriv, createHash, randomBytes, scryptSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { CONNECTIONS_DATABASE_FILE, CONNECTIONS_DIRECTORY } from './configuration.ts';
import type { CopiedLogin, CopiedMcpService } from './replica/contracts.ts';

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
  private opener: { of: string; key: Buffer } | null = null;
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
    return seal_with(key, text);
  }
  /** Null when the key is missing or changed since. The person then gives the secret again. */
  unseal(sealed: string): string | null {
    const key = read_key(this.paths.key);
    return key && unseal_with(key, sealed);
  }
  /** When each login that can be renewed ends, and how long it lives, in milliseconds. */
  renewable_logins(): Map<string, { ends_at: number; lifetime: number }> {
    const found = new Map<string, { ends_at: number; lifetime: number }>();
    for (const { id, value } of this.saved_logins().logins) {
      const login = JSON.parse(value) as SavedLogin;
      const ends_at = Date.parse(login.expiresAt ?? '');
      const lifetime = Number(login.metadata?.expires_in) * 1000;
      if (login.refreshToken && ends_at > 0 && lifetime > 0) found.set(id, { ends_at, lifetime });
    }
    return found;
  }
  /** Each login that the key opens, and the services that a person added by an address. */
  saved_logins(): { logins: CopiedLogin[]; mcp_services: CopiedMcpService[] } {
    const key = this.database.read((sql) => this.current(known_fingerprint(sql)));
    const file = logins_file(this.paths.directory);
    if (key === null || !existsSync(file)) return { logins: [], mcp_services: [] };
    const store = new BetterSqlite3(file, { readonly: true, fileMustExist: true });
    try {
      const opened_by = this.connector_key(key);
      const rows = store
        .prepare('SELECT id,service,connection_name,value FROM connections ORDER BY id')
        .all() as CopiedLogin[];
      return {
        logins: rows.flatMap((row) => {
          const value = open_connector_value(row.value, opened_by);
          return value === null ? [] : [{ ...row, value }];
        }),
        mcp_services: store
          .prepare('SELECT * FROM custom_mcp ORDER BY service')
          .all() as CopiedMcpService[],
      };
    } finally {
      store.close();
    }
  }
  /** Kept, because it takes the home 60 milliseconds to make. */
  private connector_key(key: Buffer): Buffer {
    const of = fingerprint(key);
    if (this.opener?.of !== of) this.opener = { of, key: connector_key(key) };
    return this.opener.key;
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
function sealed_parts(key: Buffer, text: string): [iv: Buffer, tag: Buffer, sealed: Buffer] {
  const iv = randomBytes(SEAL_IV_BYTES);
  const cipher = createCipheriv(SEAL, key, iv);
  const sealed = Buffer.concat([cipher.update(text, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), sealed];
}
export const seal_with = (key: Buffer, text: string): string =>
  Buffer.concat(sealed_parts(key, text)).toString('base64');
/** Null when another key made it. */
export function unseal_with(key: Buffer, sealed: string): string | null {
  const bytes = Buffer.from(sealed, 'base64');
  const text = SEAL_IV_BYTES + SEAL_TAG_BYTES;
  try {
    const decipher = createDecipheriv(SEAL, key, bytes.subarray(0, SEAL_IV_BYTES));
    decipher.setAuthTag(bytes.subarray(SEAL_IV_BYTES, text));
    return decipher.update(bytes.subarray(text), undefined, 'utf8') + decipher.final('utf8');
  } catch {
    return null;
  }
}
/** What this file reads of a login that the connector saved. */
interface SavedLogin {
  refreshToken?: string;
  expiresAt?: string;
  metadata?: { expires_in?: unknown };
}
const known_fingerprint = (sql: ReadSql): string | undefined =>
  sql.get<{ key_fingerprint: string }>('SELECT key_fingerprint FROM connection_store')
    ?.key_fingerprint;
export function read_key(path: string): Buffer | null {
  const key = existsSync(path) ? readFileSync(path) : null;
  return key?.length === KEY_BYTES ? key : null;
}
const logins_file = (directory: string): string =>
  join(directory, basename(CONNECTIONS_DATABASE_FILE));
export const passphrase = (key: Buffer): string => key.toString('base64');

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
      const opened_by = connector_key(key);
      return (
        sealed.length === 0 ||
        sealed.some((value) => open_connector_value(value, opened_by) !== null)
      );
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
function open_connector_value(value: string, key: Buffer): string | null {
  if (!value.startsWith(CONNECTOR_PREFIX)) return null;
  const [iv, tag, sealed] = value
    .slice(CONNECTOR_PREFIX.length)
    .split('.')
    .map((part) => Buffer.from(part, 'base64url'));
  if (!iv || !tag || !sealed) return null;
  try {
    const opened = createDecipheriv(SEAL, key, iv);
    opened.setAuthTag(tag);
    return opened.update(sealed, undefined, 'utf8') + opened.final('utf8');
  } catch {
    return null;
  }
}
/** Rows for a store that a connector just made with this key. */
export function fill_store(
  directory: string,
  key: Buffer,
  { logins, mcp_services }: { logins: readonly CopiedLogin[]; mcp_services: CopiedMcpService[] },
): void {
  const store = new BetterSqlite3(logins_file(directory), { fileMustExist: true });
  const insert = (table: string, row: Record<string, string | number | null>) =>
    store
      .prepare(
        `INSERT INTO ${table}(${Object.keys(row).join()}) VALUES(${Object.keys(row)
          .map(() => '?')
          .join()})`,
      )
      .run(...Object.values(row));
  try {
    const sealed_by = connector_key(key);
    store.transaction(() => {
      for (const service of mcp_services)
        insert('custom_mcp', { ...service, sync_connection_id: null });
      for (const { id, service, connection_name, value } of logins)
        insert('connections', {
          id,
          service,
          connection_name,
          value: seal_connector_value(value, sealed_by),
          updated_at: new Date().toISOString(),
          revision: '1',
        });
    })();
  } finally {
    store.close();
  }
}
const seal_connector_value = (text: string, key: Buffer): string =>
  CONNECTOR_PREFIX +
  sealed_parts(key, text)
    .map((part) => part.toString('base64url'))
    .join('.');
export const new_key = (): Buffer => randomBytes(KEY_BYTES);
const connector_key = (key: Buffer): Buffer =>
  scryptSync(passphrase(key), CONNECTOR_SALT, KEY_BYTES);
function fingerprint(key: Buffer): string {
  return createHash('sha256').update('connections:').update(key).digest('hex');
}

const SEAL = 'aes-256-gcm';
const SEAL_IV_BYTES = 12;
const SEAL_TAG_BYTES = 16;
