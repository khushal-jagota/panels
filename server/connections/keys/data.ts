import type { ReadSql, TransactionSql } from '../../core/database/contracts.ts';
import { PlannerError } from '../../core/contracts.ts';
import { pageFacts } from '../../list_reads/logic/index.ts';
import { seal, unseal } from '../connector/key.ts';
import { MAX_LIST_LIMIT } from './configuration.ts';
import type {
  CredentialAuthKind,
  CredentialMetadata,
  CredentialReference,
  CredentialSecret,
  CredentialValue,
} from './contracts.ts';
import { invalid } from './logic/validation.ts';
import { secret_values, VALUE_NAMES } from './logic/values.ts';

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
/** `key_path` is the file of the connections key. It shows which values can still be read. */
export function list_metadata(sql: ReadSql, limit: number, offset: number, key_path: string) {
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
    .map((row) => ({ ...metadata(row), values: read_values(sql, row, key_path) }));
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
  const saved = read_sealed_values(sql, key_id).map(({ name }) => name);
  return saved.length ? saved : (VALUE_NAMES[auth_kind] ?? []);
}
function read_values(
  sql: ReadSql,
  { key_id, auth_kind }: KeyRow,
  key_path: string,
): CredentialValue[] {
  const sealed = new Map(read_sealed_values(sql, key_id).map((row) => [row.name, row.sealed]));
  return read_value_names(sql, key_id, auth_kind).map((name) => {
    const value = sealed.get(name);
    return { name, needs_value: value === undefined || unseal(key_path, value) === null };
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
  key_path: string,
): void {
  tx.run('UPDATE connection_keys SET header_name=? WHERE key_id=?', [
    secret.kind === 'header' ? secret.header_name : null,
    key_id,
  ]);
  tx.run('DELETE FROM connection_key_values WHERE key_id=?', [key_id]);
  for (const [name, value] of Object.entries(secret_values(secret)))
    write_value(tx, key_id, name, value, key_path);
}
export function write_value(
  tx: TransactionSql,
  key_id: string,
  name: string,
  value: string,
  key_path: string,
): void {
  tx.run(
    `INSERT INTO connection_key_values(key_id,name,sealed) VALUES(?,?,?)
    ON CONFLICT(key_id,name) DO UPDATE SET sealed=excluded.sealed`,
    [key_id, name, seal(key_path, value)],
  );
  tx.run('DELETE FROM connection_keys_to_move WHERE key_id=?', [key_id]);
}
