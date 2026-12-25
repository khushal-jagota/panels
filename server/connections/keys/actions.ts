import { PlannerError } from '../../core/contracts.ts';
import type { TransactionSql } from '../../core/database/contracts.ts';
import { newId } from '../../core/ids.ts';
import { MAX_NAME_LENGTH } from './configuration.ts';
import type { CredentialMetadata, CredentialSecret, CredentialWrite } from './contracts.ts';
import type { Vault } from '../vault.ts';
import * as data from './data.ts';
import {
  invalid,
  pasted_secret,
  text,
  validate_secret,
  validate_write,
} from './logic/validation.ts';
import { is_home_key } from './logic/home_keys.ts';
import { secret_of, secret_values } from './logic/values.ts';

function check_revision(metadata: CredentialMetadata, expected: number): void {
  if (!Number.isInteger(expected) || metadata.revision !== expected)
    throw new PlannerError('stale_claim', 'credential changed');
}
function require_unused_name(tx: TransactionSql, name: string, except_id = ''): void {
  if (tx.get('SELECT 1 FROM connection_keys WHERE name=? AND key_id!=? LIMIT 1', [name, except_id]))
    throw invalid('credential reference already exists');
}
export interface CredentialWriteOptions {
  now: number;
  vault: Vault;
}
export function create_credential(
  tx: TransactionSql,
  write: CredentialWrite,
  { now, vault }: CredentialWriteOptions,
): CredentialMetadata {
  write = { ...write, secret: pasted_secret(write.secret) };
  validate_write(write);
  require_unused_name(tx, write.reference.name);
  const id = newId('credential');
  tx.run(
    `INSERT INTO connection_keys(key_id,name,auth_kind,revision,created_at,updated_at)
    VALUES(?,?,?,1,?,?)`,
    [id, write.reference.name, write.auth_kind, now, now],
  );
  data.write_values(tx, id, write.secret, vault);
  return data.read_metadata(tx, id);
}
export function replace_credential(
  tx: TransactionSql,
  id: string,
  secret: CredentialSecret,
  expected_revision: number,
  { now, vault }: CredentialWriteOptions,
): CredentialMetadata {
  const current = data.read_metadata(tx, id);
  check_revision(current, expected_revision);
  secret = pasted_secret(secret);
  validate_secret(secret, current.auth_kind);
  data.write_values(tx, id, secret, vault);
  return next_revision(tx, id, now);
}
/** The person sees one line for each value. The other values stay, also when they need theirs. */
export function replace_value(
  tx: TransactionSql,
  id: string,
  { name, value }: { name: string; value: string },
  expected_revision: number,
  { now, vault }: CredentialWriteOptions,
): CredentialMetadata {
  const current = data.read_metadata(tx, id);
  check_revision(current, expected_revision);
  if (!data.read_value_names(tx, id, current.auth_kind).includes(name))
    throw invalid('credential has no such value');
  const secret = pasted_secret(
    secret_of(current.auth_kind, data.read_header_name(tx, id), { [name]: value }),
  );
  validate_secret(secret, current.auth_kind);
  data.write_value(tx, id, name, secret_values(secret)[name]!, vault);
  return next_revision(tx, id, now);
}
export function rename_credential(
  tx: TransactionSql,
  id: string,
  name: string,
  expected_revision: number,
  now: number,
): CredentialMetadata {
  text(name, MAX_NAME_LENGTH);
  const current = data.read_metadata(tx, id);
  // Under another name, a script gets the value.
  if (is_home_key(current.reference.name))
    throw invalid(`The saved key "${current.reference.name}" keeps its name.`);
  check_revision(current, expected_revision);
  require_unused_name(tx, name, id);
  tx.run('UPDATE connection_keys SET name=? WHERE key_id=?', [name, id]);
  return next_revision(tx, id, now);
}
export function delete_credential(tx: TransactionSql, id: string): void {
  data.read_metadata(tx, id);
  tx.run('DELETE FROM connection_keys WHERE key_id=?', [id]);
}
function next_revision(tx: TransactionSql, id: string, now: number): CredentialMetadata {
  tx.run('UPDATE connection_keys SET revision=revision+1,updated_at=? WHERE key_id=?', [now, id]);
  return data.read_metadata(tx, id);
}
