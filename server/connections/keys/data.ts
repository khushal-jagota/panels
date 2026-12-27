import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { pageFacts } from '../../list_reads/logic/index.ts';
import type { Vault } from '../vault.ts';
import { MAX_LIST_LIMIT } from './configuration.ts';
import type {
  CredentialAuthKind,
  CredentialMetadata,
  CredentialReference,
  CredentialSecret,
  CredentialValue,
} from './contracts.ts';
import { invalid } from './logic/validation.ts';
import { secret_of, secret_values, VALUE_NAMES } from './logic/values.ts';

interface KeyRow {
  key_id: string;
  name: string;
  auth_kind: CredentialAuthKind;
  revision: number;
  created_at: number;
  updated_at: number;
}
const COLUMNS = 'key_id,name,auth_kind,revision,created_at,updated_at';
function metadata(row: KeyRow): CredentialMetadata {
  return {
    id: row.key_id,
    reference: { scheme: 'local', name: row.name },
    auth_kind: row.auth_kind,
    revision: row.revision,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}
export function read_metadata(sql: ReadSql, id: string): CredentialMetadata {
  const row = sql.get<KeyRow>(`SELECT ${COLUMNS} FROM connection_keys WHERE key_id=?`, [id]);
  if (!row) throw new PlannerError('not_found', 'credential not found');
  return metadata(row);
}
export function find_metadata(
  sql: ReadSql,
  reference: CredentialReference,
): CredentialMetadata | null {
  const rows = sql.all<KeyRow>(
    `SELECT ${COLUMNS} FROM connection_keys WHERE name=? ORDER BY key_id`,
    [reference.name],
  );
  if (rows.length > 1)
    throw new PlannerError('validation', 'credential reference is ambiguous', {
      candidates: rows.map(metadata),
    });
  return rows.length ? metadata(rows[0]!) : null;
}
/** The vault shows which values can still be read. */
export function list_metadata(sql: ReadSql, limit: number, offset: number, vault: Vault) {
  if (
    !Number.isInteger(limit) ||
    limit < 1 ||
    limit > MAX_LIST_LIMIT ||
    !Number.isInteger(offset) ||
    offset < 0
  )
    throw invalid('invalid bounded credential list');
  const count = sql.get<{ count: number }>('SELECT COUNT(*) AS count FROM connection_keys')!.count;
  const credentials = sql
    .all<KeyRow>(`SELECT ${COLUMNS} FROM connection_keys ORDER BY key_id LIMIT ? OFFSET ?`, [
      limit,
      offset,
    ])
    .map((row) => ({ ...metadata(row), values: read_values(sql, row, vault) }));
  return { credentials, page: pageFacts(count, credentials.length, { limit, offset }) };
}
export function read_sealed_values(
  sql: ReadSql,
  key_id: string,
): Array<{ name: string; sealed: string }> {
  return sql.all('SELECT name,sealed FROM connection_key_values WHERE key_id=? ORDER BY rowid', [
    key_id,
  ]);
}
export function read_value_names(
  sql: ReadSql,
  key_id: string,
  auth_kind: CredentialAuthKind,
): readonly string[] {
  return VALUE_NAMES[auth_kind] ?? read_sealed_values(sql, key_id).map(({ name }) => name);
}
function read_values(sql: ReadSql, { key_id, auth_kind }: KeyRow, vault: Vault): CredentialValue[] {
  const sealed = new Map(read_sealed_values(sql, key_id).map((row) => [row.name, row.sealed]));
  return read_value_names(sql, key_id, auth_kind).map((name) => {
    const value = sealed.get(name);
    return { name, needs_value: value === undefined || vault.unseal(value) === null };
  });
}
export function read_header_name(sql: ReadSql, key_id: string): string | null {
  return sql.get<{ header_name: string | null }>(
    'SELECT header_name FROM connection_keys WHERE key_id=?',
    [key_id],
  )!.header_name;
}
export function write_values(
  tx: TransactionSql,
  key_id: string,
  secret: CredentialSecret,
  vault: Vault,
): void {
  tx.run('UPDATE connection_keys SET header_name=? WHERE key_id=?', [
    secret.kind === 'header' ? secret.header_name : null,
    key_id,
  ]);
  tx.run('DELETE FROM connection_key_values WHERE key_id=?', [key_id]);
  for (const [name, value] of Object.entries(secret_values(secret)))
    write_value(tx, key_id, name, value, vault);
}
export function write_value(
  tx: TransactionSql,
  key_id: string,
  name: string,
  value: string,
  vault: Vault,
): void {
  tx.run(
    `INSERT INTO connection_key_values(key_id,name,sealed) VALUES(?,?,?)
    ON CONFLICT(key_id,name) DO UPDATE SET sealed=excluded.sealed`,
    [key_id, name, vault.seal(tx, value)],
  );
  // An old value that nobody replaced must still move.
  const saved = new Set(read_sealed_values(tx, key_id).map((row) => row.name));
  const { auth_kind } = read_metadata(tx, key_id);
  if (read_value_names(tx, key_id, auth_kind).every((needed) => saved.has(needed)))
    tx.run('DELETE FROM connection_keys_to_move WHERE key_id=?', [key_id]);
}
export function put_back(
  tx: TransactionSql,
  key_id: string,
  { name, sealed }: { name: string; sealed: string },
): void {
  tx.run('UPDATE connection_key_values SET sealed=? WHERE key_id=? AND name=?', [
    sealed,
    key_id,
    name,
  ]);
}
/** Null when a value is missing, or when it was sealed with a connections key that is gone. */
export function read_secret(
  sql: ReadSql,
  { id, auth_kind }: CredentialMetadata,
  vault: Vault,
): CredentialSecret | null {
  const values: Record<string, string> = {};
  const sealed = read_sealed_values(sql, id);
  if (!sealed.length) return null;
  const saved = new Set(sealed.map(({ name }) => name));
  if (!read_value_names(sql, id, auth_kind).every((name) => saved.has(name))) return null;
  for (const row of sealed) {
    const value = vault.unseal(row.sealed);
    if (value === null) return null;
    values[row.name] = value;
  }
  return secret_of(auth_kind, read_header_name(sql, id), values);
}
export function has_moved_in(sql: ReadSql, name: string): boolean {
  return sql.get('SELECT 1 FROM connection_keys_moved_in WHERE name=?', [name]) !== undefined;
}
export function mark_moved_in(tx: TransactionSql, name: string): void {
  tx.run('INSERT INTO connection_keys_moved_in(name) VALUES(?)', [name]);
}
