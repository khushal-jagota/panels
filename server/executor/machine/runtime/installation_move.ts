/**
 * Moves the folders of a joined machine from the names of its first install to the newest ones.
 * The old name stays as a link, because an agent, a note or a script can hold a path in it.
 */
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fsync_directory_sync } from '../../../core/fsync.ts';
import { exchange_names } from '../../../core/locks/flock.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { mac_launcher_program } from '../../../installation/service_definition.ts';
import { replace_existing_text } from '../../../environments/updates/attempts.ts';

export interface NameChange {
  readonly from: string;
  readonly to: string;
}

const is_link = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
const is_folder = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
const taken = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;

const program = INSTALLED_NAMES.mac_joined_machine_program_folder;
/** Empty for a machine that has the newest names. On Linux, the program is in the data folder. */
export function folders_to_move(account_home: string): NameChange[] {
  if (process.platform !== 'darwin') return [];
  const to = join(account_home, program.newest);
  return program.earlier
    .map((name) => ({ from: join(account_home, name), to }))
    .filter(({ from }) => is_folder(from) && !taken(to));
}
/** The old names that still lead to a folder of this machine. */
export const links_to_moved_folders = (account_home: string): string[] =>
  program.earlier.map((name) => join(account_home, name)).filter(is_link);

/** Both names always lead to the folder, so a stop at any point leaves a machine that can start. */
export function move_folders(moves: readonly NameChange[]): void {
  for (const { from, to } of moves) {
    if (is_link(from)) continue;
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
    if (is_folder(to)) {
      if (is_link(from) && readlinkSync(from) === to) rmSync(from);
      renameSync(to, from);
    } else if (is_link(to)) rmSync(to);
    for (const path of [from, to])
      if (existsSync(dirname(path))) fsync_directory_sync(dirname(path));
  }
}
export function with_new_names(text: string, changes: readonly NameChange[]): string {
  return changes.reduce((result, { from, to }) => result.replaceAll(from, () => to), text);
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
