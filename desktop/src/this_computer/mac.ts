// The facts of a Mac that setup needs.
import { lstatSync, readFileSync } from 'node:fs';
import { homedir, release as kernelRelease, tmpdir } from 'node:os';
import { join } from 'node:path';
import { INSTALLED_NAMES } from '../installation_names';
import type { System } from './system';

/** A home in its usual place. */
export const mac: System = {
  root: join(homedir(), INSTALLED_NAMES.mac_home_folder.newest),
  service: INSTALLED_NAMES.home_service.newest,
  temporaryFolder: tmpdir,
};
/** Machine code that a join installed for another home. */
export const JOINED_MACHINE_ROOT = join(homedir(), INSTALLED_NAMES.mac_joined_machine_data_folder.newest);
/** What the release's join refuses to replace: `mac_installation_paths` in server/executor/machine/platform.ts. */
export const JOIN_PATHS = [
  JOINED_MACHINE_ROOT,
  join(homedir(), INSTALLED_NAMES.mac_joined_machine_program_folder.newest),
  join(homedir(), 'Applications', INSTALLED_NAMES.mac_joined_machine_app.newest),
  join(homedir(), 'Library/LaunchAgents', `${INSTALLED_NAMES.mac_joined_machine_job.newest}.plist`),
];
/** macOS 15 is Darwin 24, the oldest system the home release supports. */
const MINIMUM_DARWIN_MAJOR = 24;
/** macOS holds a Unix socket path in 104 bytes, its end byte included. */
const SOCKET_PATH_BYTES = 104;

/**
 * The install folder check: the machine code reaches the server through a socket inside the
 * folder, and a path that macOS cannot hold fails only at the end of the install, after the
 * whole download. Give it the folder as the installer will resolve it. A refusal in plain words, or null.
 */
export function installFolderPathTooLong(root: string): string | null {
  const socket = join(root, 'data/executor-link/server.sock');
  if (Buffer.byteLength(socket) < SOCKET_PATH_BYTES) return null;
  return `The install folder's path is too long for macOS: ${root}. Regular Staff needs a shorter path, such as a macOS account with a shorter name.`;
}

export const macIsTooOld = () =>
  process.platform === 'darwin' && Number(kernelRelease().split('.')[0]) < MINIMUM_DARWIN_MAJOR;

export function refuseOldMac(): void {
  if (macIsTooOld())
    throw new Error('Regular Staff needs macOS 15 or newer on this Mac.');
}

/** The port in the start file of a home, which only that file names. Null when the file is of another folder. */
export function portInStartFile(service: string, folder: string): string | null {
  let file: string;
  try { file = readFileSync(join(homedir(), 'Library/LaunchAgents', `${service}.plist`), 'utf8'); } catch { return null; }
  const value = (name: string) => new RegExp(`<key>${name}</key>\\s*<string>([^<]*)</string>`).exec(file)?.[1];
  const port = value('PLAN_PORT');
  return port && /^\d+$/.test(port) && value('PLAN_DB_PATH')?.endsWith(`/${folder}/data/planner.db`) ? port : null;
}

/** True for any entry at the path, a broken link included. */
export function present(path: string): boolean {
  try { lstatSync(path); return true; } catch { return false; }
}
