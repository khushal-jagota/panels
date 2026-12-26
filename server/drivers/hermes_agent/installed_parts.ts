import { existsSync, lstatSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';

/** What the installer of Hermes made: the Python packages and the programs. They hold no login. */
const PARTS = ['installs', 'tools'];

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
  return PARTS.every((part) => is_link(join(home, part)))
    ? [['HERMES_DISABLE_LAZY_INSTALLS', '1']]
    : [];
}
