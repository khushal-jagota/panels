import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';

/** What the installer of Hermes made: the Python packages and the programs. They hold no login. */
const PARTS = ['installs', 'tools'];

/** Hermes then changes neither the shared packages nor its own start files at its start. */
export const KEEPS_SHARED_PARTS = ['HERMES_DISABLE_LAZY_INSTALLS', '1'] as const;
const START_FILES = ['hermes', 'hermes-acp'];

const is_link = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink() ?? false;

/** Without them, Hermes installs about 520 MB into each new home at its first start. */
export function share_installed_parts(
  installed_home: string,
  home: string,
): (readonly [string, string])[] {
  for (const part of PARTS)
    if (existsSync(join(installed_home, part)))
      try {
        symlinkSync(join(installed_home, part), join(home, part));
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
  // Another home has other plugins, and Hermes would rebuild the shared packages for them.
  return PARTS.every((part) => is_link(join(home, part))) ? [KEEPS_SHARED_PARTS] : [];
}

/**
 * After `hermes update` in this home, the start files of the one installed Hermes run its Python
 * through this home. Without this step, they stop working when the home goes.
 */
export function release_start_files(home: string): void {
  const through_home = join(home, 'tools') + '/';
  if (!is_link(join(home, 'tools')) || !existsSync(through_home)) return;
  const tools = realpathSync(through_home);
  for (const name of START_FILES) {
    const file = join(dirname(tools), 'hermes-agent/.hermes/bin', name);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8');
    if (!before.includes(through_home)) continue;
    writeFileSync(file + '.new', before.replaceAll(through_home, tools + '/'), {
      mode: statSync(file).mode,
    });
    renameSync(file + '.new', file);
  }
}
