// The facts of a Mac that setup needs.
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { homedir, release as kernelRelease, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { every_form, INSTALLED_NAMES } from '../installation_names';
import type { System } from './system';

export const TAILSCALE_APP = '/Applications/Tailscale.app';

/** macOS holds a Unix socket path in 104 bytes, its end byte included. */
const SOCKET_PATH_BYTES = 104;

export function homeRoot(account: string): string {
  const folders = INSTALLED_NAMES.mac_home_folder;
  const root = join(account, folders.newest);
  return installFolderPathTooLong(root) ? join(account, folders.earlier[0]!) : root;
}

/** A home in its usual place. */
export const mac: System = {
  root: homeRoot(homedir()),
  service: INSTALLED_NAMES.home_service.newest,
  temporaryFolder: tmpdir,
  homePackage: 'mac_home',
  machinePackage: 'mac',
  joinEntry: 'server/environments/mac_executor/join_main.ts',
  joinPaths: () => joinPaths(),
  hasMachine: () => every_form(INSTALLED_NAMES.mac_joined_machine_data_folder).some(folder => present(join(homedir(), folder))),
  joinOptions: () => ({}),
  port: portInStartFile,
  off: () => false,
  canHold: canHoldRegularStaff,
  supported: () => process.platform === 'darwin' && process.arch === 'arm64' && !macIsTooOld(),
  pathProblem: installFolderPathTooLong,
  check: refuseOldMac,
  notification: {},
  tailscale: [`${TAILSCALE_APP}/Contents/MacOS/Tailscale`, '/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'],
  runtime(payload, revision, machine) {
    const data = JSON.parse(readFileSync(join(payload, machine ? 'mac-runtime.json' : 'manifest.json'), 'utf8'));
    const target = machine ? data : data.runtime_contract;
    if (machine ? data.application_revision !== revision || data.platform !== 'darwin' || data.architecture !== 'arm64'
      : data.app_sha !== revision || target?.system !== 'darwin' || target.architecture !== 'arm64' || target.role !== 'home' || target.version !== 2)
      throw new Error('This download is not for this Mac. Download Regular Staff again.');
    return join(payload, 'node/bin/node');
  },
};
/** Machine code that a join installed for another home. */
export const JOINED_MACHINE_ROOT = join(homedir(), INSTALLED_NAMES.mac_joined_machine_data_folder.newest);
/** What the release's join refuses to replace: `mac_installation_paths` in server/executor/machine/platform.ts. */
export const joinPaths = () => [
  ...every_form(INSTALLED_NAMES.mac_joined_machine_data_folder).map(folder => join(homedir(), folder)),
  ...every_form(INSTALLED_NAMES.mac_joined_machine_program_folder).map(folder => join(homedir(), folder)),
  ...every_form(INSTALLED_NAMES.mac_joined_machine_app).map(name => join(homedir(), 'Applications', name)),
  ...every_form(INSTALLED_NAMES.mac_joined_machine_job).map(name => join(homedir(), 'Library/LaunchAgents', name + '.plist')),
];
/** macOS 15 is Darwin 24, the oldest system the home release supports. */
const MINIMUM_DARWIN_MAJOR = 24;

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

/** The folders in a home that its start files are links to. Their names stand in no file. */
const START_FILE_FOLDERS = ['agents', 'update-agent'];
/** Each start file of a home or of machine code holds at least one of these. */
const START_FILE_WORDS = ['PLAN_', 'PANELS_', 'REGULAR_STAFF_', 'panels-launcher', ...[
  INSTALLED_NAMES.home_service, INSTALLED_NAMES.mac_joined_machine_job, INSTALLED_NAMES.mac_home_folder,
  INSTALLED_NAMES.mac_joined_machine_program_folder, INSTALLED_NAMES.machine_update_job_prefix,
].flatMap(every_form)];

/** Like `present`, but it throws when the system does not say. */
function isThere(path: string): boolean {
  try { lstatSync(path); return true; } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return false;
    throw error;
  }
}
const namesIn = (folder: string): string[] => isThere(folder) ? readdirSync(folder) : [];

/**
 * Whether this account can hold a home, a part of one, a removal that did not end, or machine code.
 * Also true when the app may not look. Only a home knows all homes, and none is here to ask.
 */
export function canHoldRegularStaff(root: string): boolean {
  const starts = [basename(root), INSTALLED_NAMES.installer_hidden_folder_prefix.newest];
  const command = join(homedir(), INSTALLED_NAMES.command.newest);
  const startFiles = join(homedir(), 'Library/LaunchAgents');
  try {
    return namesIn(dirname(root)).some((name) => starts.some((start) => name.startsWith(start)))
      || [...joinPaths(), command].some(isThere)
      || namesIn(startFiles).some((name) => startsRegularStaff(join(startFiles, name)));
  } catch { return true; }
}

function startsRegularStaff(path: string): boolean {
  const info = lstatSync(path);
  // The jobs of a home are links into its folder. To open one there can make macOS ask the person.
  if (info.isSymbolicLink()) {
    const target = readlinkSync(path);
    return START_FILE_FOLDERS.includes(basename(dirname(target))) || START_FILE_WORDS.some((word) => `${path} ${target}`.includes(word));
  }
  if (!info.isFile()) return false;
  // A binary file keeps a text as ASCII, or as UTF-16 when the text has other letters.
  const bytes = readFileSync(path);
  return START_FILE_WORDS.some((word) => path.includes(word) || bytes.includes(word)
    || bytes.includes(Buffer.from(word, 'utf16le').swap16()));
}
