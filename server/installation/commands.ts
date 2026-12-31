import { fsync_directory_sync } from '../core/fsync.ts';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  closeSync,
  fsyncSync,
  linkSync,
  openSync,
  lstatSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { HOME_COMMAND } from './configuration.ts';
import { home_command_wrapper, later_home_command_wrapper } from './logic/home.ts';
import { INSTALLED_NAMES } from './names.ts';

export const STAFF_COMMAND = INSTALLED_NAMES.staff_command.newest;
export const STAFF_LAUNCHER =
  '#!/bin/sh\nexport PLAN_COMMAND_NAME=staff\nexec "${0%/*}/panels" "$@"\n';

/**
 * A line of our `panels` script. The jobs of a home start that script too, so their commands get no
 * hint. A `staff` of somebody else on this computer gets none either.
 */
export const OLD_NAME_HINT =
  'case "${PLAN_COMMAND_NAME-}:${1-}" in :environment|:stalls|:serve|:restart|:executor|:|staff:*) ;; ' +
  `*) staff=$(command -v staff) && grep -q '^export PLAN_COMMAND_NAME=staff' "$staff" 2>/dev/null && ` +
  "echo 'The command is now staff. Use staff in place of panels.' >&2;; esac\n";

/** A joined Mac's manual console uses the original supervisor even after a runtime update. */
export const MAC_STAFF_CONSOLE = `#!/bin/bash
export PLAN_COMMAND_NAME=staff
console="\${0%/*}/panels"
if [[ $# == 0 || \${!#} == --help ]]; then
  set -o pipefail
  "$console" "$@" | /usr/bin/sed -E 's/(^|[[:space:](\x60])panels([[:space:]]|$)/\\1staff\\2/g'
else
  exec "$console" "$@"
fi
`;

function matches(path: string, text: string): boolean {
  const file = lstatSync(path, { throwIfNoEntry: false });
  return (
    !!file?.isFile() && file.size === Buffer.byteLength(text) && readFileSync(path, 'utf8') === text
  );
}

export function owns_staff(
  root: string,
  home: string,
  install: string | null,
  selected: string,
): boolean {
  const path = join(root, 'bin/staff');
  if (!matches(path, STAFF_LAUNCHER)) return false;
  accessSync(path, constants.X_OK);
  accessSync(join(root, 'bin/panels'), constants.X_OK);
  if (selected === path) return true;
  if (!install || selected !== join(home, STAFF_COMMAND)) return false;
  const later = matches(selected, later_home_command_wrapper(install));
  if (!later && !matches(selected, home_command_wrapper(install, 'staff'))) return false;
  accessSync(selected, constants.X_OK);
  accessSync(join(install, later ? 'app/bin/staff' : 'app/bin/panels'), constants.X_OK);
  return true;
}
/** The shared script in ops/panels-environments predates the home installer. */
export function owns_legacy_command(home: string, root: string, content: string): boolean {
  return (
    content === home_command_wrapper(root) ||
    (root === join(home, 'Deployments/Panels/current') &&
      content ===
        '#!/bin/sh\nset -eu\n\nexec "$HOME/Deployments/Panels/current/app/bin/panels" "$@"\n')
  );
}

export function home_legacy_command_selected(
  home: string,
  install: string | null,
  selected: string,
): boolean {
  if (!install || selected !== join(home, HOME_COMMAND) || !lstatSync(selected).isFile())
    return false;
  return owns_legacy_command(home, install, readFileSync(selected, 'utf8'));
}

export function staff_notice(path: string): string {
  return `Regular Staff cannot add staff at ${path}, so use panels instead.`;
}

/** Link a complete file without replacing a command created during the install. */
export function add_staff(
  path: string,
  content: string,
  report: (text: string) => void = console.error,
): void {
  try {
    if (matches(path, content)) {
      accessSync(path, constants.X_OK);
      return;
    }
    const tmp = path + '.' + randomUUID();
    const fd = openSync(tmp, 'wx', 0o755);
    try {
      try {
        writeFileSync(fd, content);
        fsyncSync(fd);
      } finally {
        closeSync(fd);
      }
      linkSync(tmp, path);
      fsync_directory_sync(dirname(path));
    } finally {
      unlinkSync(tmp);
    }
  } catch {
    report(staff_notice(path));
  }
}

export function update_home_command(home: string, root: string): void {
  const path = join(home, STAFF_COMMAND);
  try {
    const panels = join(home, HOME_COMMAND);
    if (!lstatSync(panels, { throwIfNoEntry: false })?.isFile()) return;
    if (owns_legacy_command(home, root, readFileSync(panels, 'utf8')))
      add_staff(path, home_command_wrapper(root, 'staff'));
  } catch {
    console.error(staff_notice(path));
  }
}
