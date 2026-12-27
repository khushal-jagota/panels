/**
 * The mark of an installation that has not finished, and the removal of what a power loss left.
 *
 * The mark is in the installation root from its first moment until just before the installer
 * enables the home. So a marked home never started, and a home that ever started has no mark.
 * Nothing outside the folder names a marked home. The mark is outside `data/`, so no move,
 * backup or restore carries it. An empty folder, or one with only the half-written mark, comes from
 * a power loss before the mark.
 */
import { createHash } from 'node:crypto';
import {
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  openSync,
  closeSync,
  readFileSync,
  readdirSync,
  writeFileSync,
} from 'node:fs';
import { uptime } from 'node:os';
import { basename, dirname, join, relative } from 'node:path';
import { is_record } from '../core/records.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import {
  close_native_descriptor,
  directory_open_flags,
  open_relative,
  rename_relative,
  unlink_relative,
} from '../executor/machine/platform.ts';
import { InstallationFiles, current_directory } from './home.ts';
import type { DirectoryProof } from './home.ts';
import { process_runs } from './leftovers.ts';
import { home_start_files } from './service_definition.ts';
import type { StartedHome } from './service_definition.ts';

/** `desktop/src/this_computer/setup.ts` looks for the same name. */
export const UNFINISHED_FILE = 'installation-unfinished.json';
const HALF_WRITTEN_MARK = UNFINISHED_FILE + '.new';
/** The database gets its real name only after the mark holds its digest. */
export const NEW_DATABASE = 'planner.db.new';

interface UnfinishedInstallation {
  readonly version: 1;
  readonly root: string;
  readonly service: string;
  readonly installer_pid: number;
  /** The database as the installer made it. Any use of the home changes these bytes. */
  readonly database_sha256: string | null;
}

function database_digest(path: string): string {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`The database is not a file: ${path}`);
    fsyncSync(fd);
    return createHash('sha256').update(readFileSync(fd)).digest('hex');
  } finally {
    closeSync(fd);
  }
}
/** Durable and atomic: a power loss leaves the old mark or the new one. */
function write_mark(root: DirectoryProof, mark: UnfinishedInstallation): void {
  current_directory(root);
  const fd = open_relative(
    root.fd,
    HALF_WRITTEN_MARK,
    constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW,
    0o600,
  );
  try {
    writeFileSync(fd, JSON.stringify(mark) + '\n');
    fsyncSync(fd);
  } finally {
    close_native_descriptor(fd);
  }
  rename_relative(root.fd, HALF_WRITTEN_MARK, root.fd, UNFINISHED_FILE);
  fsyncSync(root.fd);
}
export function mark_unfinished(root: DirectoryProof, service: string): void {
  write_mark(root, {
    version: 1,
    root: root.path,
    service,
    installer_pid: process.pid,
    database_sha256: null,
  });
}
/** Record the new database in the mark, then give it its real name. */
export function admit_new_database(
  root: DirectoryProof,
  data: DirectoryProof,
  service: string,
): void {
  current_directory(data);
  const database_sha256 = database_digest(join(data.path, NEW_DATABASE));
  write_mark(root, {
    version: 1,
    root: root.path,
    service,
    installer_pid: process.pid,
    database_sha256,
  });
  rename_relative(data.fd, NEW_DATABASE, data.fd, 'planner.db');
  fsyncSync(data.fd);
}
/** From here the home can start, also by itself at the next login. */
export function remove_unfinished_mark(root: DirectoryProof): void {
  current_directory(root);
  unlink_relative(root.fd, UNFINISHED_FILE);
  fsyncSync(root.fd);
}

function read_mark(root: string, service: string): UnfinishedInstallation | null {
  try {
    if (!lstatSync(root).isDirectory()) return null;
    const path = join(root, UNFINISHED_FILE);
    if (!lstatSync(path).isFile()) return null;
    const mark: unknown = JSON.parse(readFileSync(path, 'utf8'));
    if (
      !is_record(mark) ||
      mark.version !== 1 ||
      mark.root !== root ||
      mark.service !== service ||
      !Number.isSafeInteger(mark.installer_pid) ||
      !(mark.database_sha256 === null || typeof mark.database_sha256 === 'string')
    )
      return null;
    return mark as unknown as UnfinishedInstallation;
  } catch {
    return null;
  }
}
/** The Finder writes `.DS_Store` into a folder that a person only looks at. */
function holds_no_installation(root: string): boolean {
  return (
    lstatSync(root).isDirectory() &&
    readdirSync(root).every((name) => name === HALF_WRITTEN_MARK || name === '.DS_Store')
  );
}
/** The app can go while its installer goes on. A mark from before this start of the machine has none. */
function installer_runs(root: string, mark: UnfinishedInstallation): boolean {
  const started_ms = Date.now() - uptime() * 1000;
  if (lstatSync(join(root, UNFINISHED_FILE)).mtimeMs < started_ms) return false;
  return process_runs(mark.installer_pid);
}
/**
 * What the installer itself puts where a home keeps work, beside its start files. The copied
 * release is not listed.
 */
const INSTALLED = [
  /^(app|data|logs|workspaces|machine|agents)$/,
  /^installation-unfinished\.json(\.new)?$/,
  /^data\/(config\.yaml|mac-home-installation\.json|unfinished_setup\.json(\.new)?|secrets|secrets\/update-token)$/,
  /^data\/planner\.db(\.new(-wal|-shm|-journal)?)?$/,
  /^machine\/(runtime|data|data\/identity\.json|data\/\.?machine-credential\.json(\.[0-9a-f]{32})?)$/,
  /^machine\/providers(\/[^/]+)?$/,
  /(^|\/)\.DS_Store$/,
];
const RELEASE_COPIES = ['app', 'machine/runtime'];

/** A home that ran holds logs and locks, which no installer makes. `null`: the database is not compared. */
export function holds_work(home: StartedHome, mark: UnfinishedInstallation | null): boolean {
  const { root } = home;
  const start_files = home_start_files(home)
    .filter((file) => file.inside_home && !file.update_job)
    .map((file) => relative(root, file.path));
  const pending = readdirSync(root);
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    if (!start_files.includes(name) && !INSTALLED.some((entry) => entry.test(name))) return true;
    if (
      mark &&
      name === 'data/planner.db' &&
      database_digest(join(root, name)) !== mark.database_sha256
    )
      return true;
    if (!RELEASE_COPIES.includes(name) && lstatSync(join(root, name)).isDirectory())
      pending.push(...readdirSync(join(root, name)).map((child) => join(name, child)));
  }
  return false;
}
/**
 * Remove the root that a power loss left, or refuse and leave it as it is. The caller has checked
 * that no service of this home runs and that its port is free. A start file outside the folder
 * names a home that can have started, so its folder stays. Those inside go with the folder.
 */
export function remove_unfinished_home(home: StartedHome, execution: ReleaseExecution): void {
  const { root, service } = home;
  if (holds_no_installation(root)) return remove_root(root, execution);
  const mark = read_mark(root, service);
  if (!mark) throw new Error(`The installation root already exists: ${root}`);
  if (installer_runs(root, mark))
    throw new Error('The last setup is still running. Wait for it to finish, then try again.');
  const started = home_start_files(home).find(
    (file) => !file.inside_home && lstatSync(file.path, { throwIfNoEntry: false }),
  );
  if (started) throw new Error(`The home has a start file, so it was not removed: ${started.path}`);
  let work = true;
  try {
    work = holds_work(home, mark);
  } catch {
    // What cannot be read can hold work.
  }
  if (work)
    throw new Error(`The unfinished setup holds work, so the app did not remove it: ${root}`);
  remove_root(root, execution);
}
/** Remove one existing root. Its links are removed and never followed. */
export function remove_root(root: string, execution: ReleaseExecution): void {
  const files = new InstallationFiles(execution);
  try {
    const parent = files.directory(dirname(root));
    current_directory(parent);
    const fd = open_relative(parent.fd, basename(root), directory_open_flags);
    const proof = { path: root, fd, info: fstatSync(fd), parent };
    files.directories.set(root, proof);
    current_directory(proof);
    files.remove_tree(proof, execution, UNFINISHED_FILE);
  } finally {
    files.close();
  }
}
