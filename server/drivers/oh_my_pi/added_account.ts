/**
 * Oh My Pi reads provider keys from `~/.env` and `~/.omp/.env`, before it loads anything of ours. So
 * an added account starts with a home of its own without these files. The add-on then gives the
 * agent the home of the person back, for its tools and every program that it starts.
 */
import { mkdirSync, readdirSync, symlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ADDED_ACCOUNT_ENV } from '../../worker_supervision/config.ts';

const ADD_ON = fileURLToPath(new URL('./added_account_addon.ts', import.meta.url));
const SETTINGS = fileURLToPath(new URL('./added_account_settings.yml', import.meta.url));
/** Of the first account: its keys, and its login. */
const NOT_SHARED = ['.env', 'agent'];
/** Oh My Pi can make these later, and a link must lead to the same place for each account. */
const ALWAYS_SHARED = ['plugins', 'remote', 'run', 'worktrees'];

export const added_account_arguments = (env: Readonly<NodeJS.ProcessEnv>): string[] =>
  env[ADDED_ACCOUNT_ENV] ? ['--extension', ADD_ON, '--config', SETTINGS] : [];

/** Empty for the first account. `login_folder` holds the login of the added one. */
export function added_account_environment(
  env: Readonly<NodeJS.ProcessEnv>,
  login_folder: string,
): (readonly [string, string])[] {
  if (!env[ADDED_ACCOUNT_ENV]) return [];
  const real_home = env.HOME || homedir();
  const shared = join(real_home, '.omp');
  const own_home = join(login_folder, 'home');
  mkdirSync(join(own_home, '.omp'), { recursive: true, mode: 0o700 });
  for (const name of ALWAYS_SHARED) mkdirSync(join(shared, name), { recursive: true });
  for (const name of readdirSync(shared))
    if (!NOT_SHARED.includes(name))
      try {
        symlinkSync(join(shared, name), join(own_home, '.omp', name));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
  return [
    ['HOME', own_home],
    ['REGULAR_STAFF_OMP_REAL_HOME', real_home],
    // Loaded from two paths, its native code fails. Its path must not follow the home.
    ['PI_NATIVES_DIR', join(shared, 'natives')],
    ['OMP_AUTH_ENCRYPT', '0'],
  ];
}
