/**
 * The identity of a conversation, in the home that its agent program has for it alone. A program can
 * start a helper without the variables of the conversation. The helper still has the home variable.
 */
import { is_setting } from '../core/setting_names.ts';
import { lstatSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { is_record } from '../core/records.ts';
import { LAUNCH_TOKEN_ENVIRONMENT_NAME, UNIDENTIFIED_LAUNCH_TOKEN } from './contracts.ts';

export const KEPT_IDENTITY_FILE = '.regular-staff-identity.json';
const is_ours = is_setting;

export function keep_identity(home: string, environment: Readonly<Record<string, string>>): void {
  const identity = Object.entries(environment).filter(([name]) => is_ours(name));
  const file = join(home, KEPT_IDENTITY_FILE);
  writeFileSync(file + '.new', JSON.stringify(Object.fromEntries(identity)), { mode: 0o600 });
  renameSync(file + '.new', file);
}
/** What the caller already has stays. A file that nobody can read gives no rights. */
export function with_kept_identity(environment: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  if (LAUNCH_TOKEN_ENVIRONMENT_NAME in environment) return environment;
  for (const [name, home] of Object.entries(environment)) {
    if (!name.endsWith('_HOME') || !home || !isAbsolute(home)) continue;
    const file = join(home, KEPT_IDENTITY_FILE);
    try {
      if (lstatSync(file, { throwIfNoEntry: false }) === undefined) continue;
    } catch {
      // A system-wide variable can name another account's folder.
      continue;
    }
    let kept: unknown;
    try {
      kept = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      // The token below says that nobody is known.
    }
    return {
      [LAUNCH_TOKEN_ENVIRONMENT_NAME]: UNIDENTIFIED_LAUNCH_TOKEN,
      ...Object.fromEntries(
        Object.entries(is_record(kept) ? kept : {}).filter(([key]) => is_ours(key)),
      ),
      ...environment,
    };
  }
  return environment;
}
