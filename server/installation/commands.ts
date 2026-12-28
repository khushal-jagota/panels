import { fsync_directory_sync } from '../core/fsync.ts';
import { randomUUID } from 'node:crypto';
import {
  accessSync,
  constants,
  linkSync,
  lstatSync,
  readFileSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { HOME_COMMAND } from './configuration.ts';
import { home_command_wrapper } from './logic/home.ts';

export const STAFF_COMMAND = join(dirname(HOME_COMMAND), 'staff');
export const STAFF_LAUNCHER =
  '#!/bin/sh\nexport PLAN_COMMAND_NAME=staff\nexec "${0%/*}/panels" "$@"\n';

export function home_staff_wrapper(root: string): string {
  return home_command_wrapper(root, 'staff');
}

function matches(path: string, text: string): boolean {
  const file = lstatSync(path, { throwIfNoEntry: false });
  return (
    !!file?.isFile() && file.size === Buffer.byteLength(text) && readFileSync(path, 'utf8') === text
  );
}

/** Only the sealed runtime, ahead of any account command, can advertise this capability. */
export function staff_ready(environment: Readonly<NodeJS.ProcessEnv>): boolean {
  const root = environment.PLAN_APP_ROOT;
  if (!root || environment.PATH?.split(':', 1)[0] !== join(root, 'bin')) return false;
  const path = join(root, 'bin/staff');
  try {
    if (!matches(path, STAFF_LAUNCHER)) return false;
    accessSync(path, constants.X_OK);
    accessSync(join(root, 'bin/panels'), constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
export function owns_panels(home: string, root: string): boolean {
  const path = join(home, HOME_COMMAND);
  return (
    matches(path, home_command_wrapper(root)) ||
    (root === join(home, 'Deployments/Panels/current') &&
      matches(
        path,
        '#!/bin/sh\nset -eu\n\nexec "$HOME/Deployments/Panels/current/app/bin/panels" "$@"\n',
      ))
  );
}

function staff_notice(path: string): string {
  return `Regular Staff cannot add staff at ${path}, so use panels instead.`;
}

/** Link a complete file without replacing a command created during the install. */
export function add_staff(
  path: string,
  content: string,
  report: (text: string) => void = console.error,
): void {
  try {
    if (matches(path, content)) return;
    const tmp = path + '.' + randomUUID();
    writeFileSync(tmp, content, { flag: 'wx', mode: 0o755, flush: true });
    try {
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
    if (owns_panels(home, root)) add_staff(path, home_staff_wrapper(root));
  } catch {
    console.error(staff_notice(path));
  }
}
