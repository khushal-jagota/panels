/**
 * The update keeps each value of the old key store as it was, because the installer cannot read a
 * key file. The first start after it seals the values with the connections key.
 */
import { createDecipheriv } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import type { Config } from '../../core/config.ts';
import type { Database, ReadSql } from '../../core/database/contracts.ts';
import { VOICE_KEY_FILE } from '../../core/moved_settings.ts';
import { connection_paths } from '../configuration.ts';
import { open_connector_key } from '../connector/key.ts';
import type { CredentialSecret } from './contracts.ts';
import * as data from './data.ts';
import { decode_secret, validate_secret } from './logic/validation.ts';
import { read_secret } from './resolver.ts';

interface OldValue {
  key_id: string;
  encryption_context: Buffer;
  nonce: Buffer;
  ciphertext: Buffer;
}
const TAG_BYTES = 16;
export function decrypt_old_value(
  key: Buffer,
  old: Pick<OldValue, 'encryption_context' | 'nonce' | 'ciphertext'>,
): CredentialSecret {
  const decipher = createDecipheriv('aes-256-gcm', key, old.nonce);
  decipher.setAAD(old.encryption_context);
  decipher.setAuthTag(old.ciphertext.subarray(-TAG_BYTES));
  return decode_secret(
    Buffer.concat([decipher.update(old.ciphertext.subarray(0, -TAG_BYTES)), decipher.final()]),
  );
}
type MoveConfig = Pick<Config, 'db_path' | 'old_credential_key_path' | 'backup_dir'>;
const values_to_move = (sql: ReadSql): OldValue[] =>
  sql.all<OldValue>(
    'SELECT key_id,encryption_context,nonce,ciphertext FROM connection_keys_to_move ORDER BY key_id',
  );
/** True once the key of the voice service is a saved key. */
export const voice_key_moved = (sql: ReadSql): boolean =>
  sql.get<{ voice_key_moved: number }>('SELECT voice_key_moved FROM connection_store')
    ?.voice_key_moved === 1;
/** A value that cannot be read stays, so that it moves when its key file is back. */
export function move_old_values(database: Database, config: MoveConfig, now: number): void {
  const waiting = database.read(values_to_move);
  if (!waiting.length) return;
  const readable: Array<{ key_id: string; secret: CredentialSecret }> = [];
  for (const row of waiting) {
    try {
      const old = {
        encryption_context: Buffer.from(row.encryption_context),
        nonce: Buffer.from(row.nonce),
        ciphertext: Buffer.from(row.ciphertext),
      };
      const secret = decrypt_old_value(readFileSync(config.old_credential_key_path), old);
      validate_secret(
        secret,
        database.read((sql) => data.read_metadata(sql, row.key_id)).auth_kind,
      );
      readable.push({ key_id: row.key_id, secret });
    } catch (error) {
      console.error('a saved key could not move to Connections', row.key_id, error);
    }
  }
  if (!readable.length) return;
  const paths = connection_paths(config.db_path);
  open_connector_key(database, paths, now);
  database.write((tx) => {
    for (const { key_id, secret } of readable) {
      data.write_values(tx, key_id, secret, paths.key);
      if (!isDeepStrictEqual(read_secret(tx, data.read_metadata(tx, key_id), paths.key), secret))
        throw new Error(`The saved key ${key_id} changed during its move to Connections`);
    }
  });
}
/**
 * An update that fails, or a restore by hand, goes back to a backup whose keys need the old file.
 * So the file goes only when no backup holds the old store. The same holds for the file of the
 * voice key, which is a saved key now.
 */
export function remove_old_key_files(database: Database, config: MoveConfig): void {
  const files = [
    ...(database.read(values_to_move).length ? [] : [config.old_credential_key_path]),
    ...(database.read(voice_key_moved) ? [join(dirname(config.db_path), VOICE_KEY_FILE)] : []),
  ].filter((file) => existsSync(file));
  if (!files.length || a_backup_needs_the_old_key(config.backup_dir)) return;
  for (const file of files) {
    rmSync(file);
    try {
      rmdirSync(dirname(file));
    } catch {
      // Another file is in the folder.
    }
  }
}
function a_backup_needs_the_old_key(backup_dir: string): boolean {
  if (!existsSync(backup_dir)) return false;
  return readdirSync(backup_dir, { withFileTypes: true }).some((entry) => {
    const path = join(backup_dir, entry.name, 'database.sqlite');
    if (!entry.isDirectory() || !existsSync(path)) return false;
    try {
      const url = pathToFileURL(path);
      url.search = 'immutable=1';
      const backup = new DatabaseSync(url, { readOnly: true });
      try {
        return (
          backup
            .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='credentials'")
            .get() !== undefined
        );
      } finally {
        backup.close();
      }
    } catch (error) {
      console.warn('a backup could not be read, so the old key file stays', path, error);
      return true;
    }
  });
}
