/**
 * Moves the folders of a joined machine from the names of its first install to the newest ones.
 * The old name stays as a link, because an agent, a checkout or a saved chat can hold a path in it.
 */
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmdirSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { fsync_directory_sync } from '../../../core/fsync.ts';
import { exchange_names } from '../../../core/locks/flock.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { mac_launcher_program } from '../../../installation/service_definition.ts';
import { replace_existing_text } from '../../../environments/updates/attempts.ts';
import type { NameChange } from '../../../installation/saved_paths.ts';

export type { NameChange };
/** In the machine's data folder. It says which links to old names exist, and which paths moved. */
export const MOVED_FOLDERS_FILE = 'moved-folders.json';

const is_link = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
const is_folder = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
const taken = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

/** Empty for a machine that has the newest names, or that runs from a folder of its owner's choice. */
export function folders_to_move(root: string, account_home: string): NameChange[] {
  const mac = process.platform === 'darwin';
  const names = INSTALLED_NAMES;
  const moves: NameChange[] = [];
  const data = mac ? names.mac_joined_machine_data_folder : names.linux_joined_machine_folder;
  const inside = mac ? '' : sep + 'data';
  const old = data.earlier.find((name) => root.endsWith(sep + name + inside));
  if (old !== undefined) {
    const parent = root.slice(0, -(old + inside).length);
    moves.push({ from: join(parent, old), to: join(parent, data.newest) });
  }
  if (mac)
    for (const name of names.mac_joined_machine_program_folder.earlier)
      moves.push({
        from: join(account_home, name),
        to: join(account_home, names.mac_joined_machine_program_folder.newest),
      });
  return unmoved_folders(moves);
}
/** A machine must start after a stop at any point, so it moves only where a rename leaves no gap. */
export const unmoved_folders = (moves: readonly NameChange[]) =>
  moves.filter(({ from, to }) => is_folder(from) && !taken(to) && can_exchange(dirname(from)));

function can_exchange(parent: string): boolean {
  const probe = mkdtempSync(join(parent, '.exchange-'));
  try {
    const [left, right] = [join(probe, 'left'), join(probe, 'right')];
    mkdirSync(left);
    symlinkSync(left, right);
    exchange_names(left, right);
    return true;
  } catch {
    return false;
  } finally {
    rmSync(probe, { recursive: true });
  }
}

/** Both names always lead to the folder, if the file system can exchange two names. */
export function move_folders(moves: readonly NameChange[]): void {
  for (const { from, to } of moves) {
    if (is_link(from)) continue;
    if (!taken(from) && is_folder(to)) {
      // A home was stopped between the two steps below. Its move goes on from its own copy.
      symlinkSync(to, from);
      fsync_directory_sync(dirname(from));
      continue;
    }
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
    if (!is_link(to)) symlinkSync(to, to);
    try {
      // The link that leads to its own name becomes the link at the old name.
      exchange_names(from, to);
    } catch {
      // Not every file system can exchange two names.
      rmSync(to);
      renameSync(from, to);
      symlinkSync(to, from);
    }
    for (const path of [from, to]) fsync_directory_sync(dirname(path));
  }
}
export function move_folders_back(moves: readonly NameChange[]): void {
  for (const { from, to } of [...moves].reverse()) {
    if (taken(to) && !is_link(to)) {
      if (is_link(from) && readlinkSync(from) === to) rmSync(from);
      renameSync(to, from);
    } else if (is_link(to)) rmSync(to);
    if (existsSync(dirname(to)) && !readdirSync(dirname(to)).length) rmdirSync(dirname(to));
    for (const path of [from, to])
      if (existsSync(dirname(path))) fsync_directory_sync(dirname(path));
  }
}
/** The old names that still lead to the folders of this machine. */
export function links_to_moved_folders(root: string): string[] {
  const path = join(root, MOVED_FOLDERS_FILE);
  if (!existsSync(path)) return [];
  const { folders } = JSON.parse(readFileSync(path, 'utf8')) as { folders: NameChange[] };
  return folders
    .filter(({ from, to }) => is_link(from) && readlinkSync(from) === to)
    .map(({ from }) => from);
}
export function with_new_names(text: string, changes: readonly NameChange[]): string {
  return changes.reduce((result, { from, to }) => result.replaceAll(from, () => to), text);
}
/** A unit can write the home folder of its account as `%h`. */
export function unit_changes(changes: readonly NameChange[], account_home: string): NameChange[] {
  const short = (path: string) =>
    path.startsWith(account_home + sep) ? '%h' + path.slice(account_home.length) : path;
  return changes.flatMap(({ from, to }) => [
    { from, to },
    { from: short(from), to: short(to) },
  ]);
}
/** The command of a Mac starts the program in the helper app, and that has a new name too. */
export function rewrite_command(
  path: string,
  folders: readonly NameChange[],
  app: NameChange | undefined,
  way: 'new' | 'back',
): void {
  const programs = app
    ? [{ from: mac_launcher_program(app.from), to: mac_launcher_program(app.to) }]
    : [];
  for (const changes of [programs, folders])
    rewrite_file(path, way === 'new' ? changes : backwards(changes));
}
export function rewrite_file(path: string, changes: readonly NameChange[]): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  const changed = with_new_names(text, changes);
  if (changed !== text) replace_existing_text(path, changed);
}
export const backwards = (changes: readonly NameChange[]): NameChange[] =>
  [...changes].reverse().map(({ from, to }) => ({ from: to, to: from }));
