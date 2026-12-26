/** Says if two Claude login folders hold the same login. It shows and logs no value. */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { is_record } from '../../../core/records.ts';
import { share_a_credential } from '../../core/shared_credentials.ts';

/** Null if the file cannot be read. On a Mac, the login can be in the Keychain, and no file is here. */
function credentials(folder: string): readonly string[] | null {
  let document: unknown;
  try {
    document = JSON.parse(readFileSync(join(folder, '.credentials.json'), 'utf8'));
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? [] : null;
  }
  if (!is_record(document)) return null;
  const login = document.claudeAiOauth ?? {};
  if (!is_record(login)) return null;
  const found: string[] = [];
  for (const value of [login.refreshToken, login.accessToken]) {
    if (value != null && typeof value !== 'string') return null;
    if (value) found.push(value);
  }
  return found;
}
/** True also if one of the folders cannot be read. */
export function a_logout_can_end_a_login_of(leaving: string, other: string): boolean {
  return share_a_credential(credentials(leaving), credentials(other)) !== false;
}
