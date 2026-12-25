import type { ReadSql } from '../../core/database/contracts.ts';
import { unseal } from '../connector/key.ts';
import type { CredentialMetadata, CredentialResolver, CredentialSecret } from './contracts.ts';
import * as data from './data.ts';
import { invalid } from './logic/validation.ts';
import { secret_of } from './logic/values.ts';

/** Null when a value is missing, or when it was sealed with a connections key that is gone. */
export function read_secret(
  sql: ReadSql,
  { id, auth_kind }: CredentialMetadata,
  key_path: string,
): CredentialSecret | null {
  const values: Record<string, string> = {};
  const sealed = data.read_sealed_values(sql, id);
  if (!sealed.length) return null;
  for (const row of sealed) {
    const value = unseal(key_path, row.sealed);
    if (value === null) return null;
    values[row.name] = value;
  }
  return secret_of(auth_kind, data.read_header_name(sql, id), values);
}
/** `key_path` is the file of the connections key. */
export function saved_key_resolver(sql: ReadSql, key_path: string): CredentialResolver {
  return {
    resolve(reference) {
      const metadata = data.find_metadata(sql, reference);
      if (!metadata) throw invalid('credential is unavailable');
      const secret = read_secret(sql, metadata, key_path);
      if (!secret)
        throw invalid(
          `The saved key "${reference.name}" needs its value again. Ask for it with panels credential request and the same name.`,
        );
      return { metadata, secret };
    },
  };
}
