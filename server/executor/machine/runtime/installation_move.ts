/**
 * Moves the folders of a joined machine from the names of its first install to the newest ones.
 * The old name stays as a link, because an agent, a checkout or a saved chat can hold a path in it.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
} from 'node:fs';
import { dirname, join, sep } from 'node:path';
import { userInfo } from 'node:os';
import { fsync_directory_sync } from '../../../core/fsync.ts';
import { exchange_names } from '../../../core/locks/flock.ts';
import { INSTALLED_NAMES } from '../../../installation/names.ts';
import { replace_existing_text } from '../../../environments/updates/attempts.ts';
import type { NameChange } from '../../../installation/saved_paths.ts';
import { account_folders, LOGIN_FOLDERS } from '../login_folders/index.ts';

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
  return moves.filter(({ from, to }) => is_folder(from) && !taken(to));
}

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
export function rewrite_file(path: string, changes: readonly NameChange[]): void {
  if (!existsSync(path)) return;
  const text = readFileSync(path, 'utf8');
  const changed = with_new_names(text, changes);
  if (changed !== text) replace_existing_text(path, changed);
}
export const backwards = (changes: readonly NameChange[]): NameChange[] =>
  [...changes].reverse().map(({ from, to }) => ({ from: to, to: from }));

// --- The keychain of a Mac -------------------------------------------------------------------

/** Claude Code names the entry of an added account after the path of its folder. */
const claude_entries = (folder: string) => {
  const end = createHash('sha256').update(folder.normalize('NFC')).digest('hex').slice(0, 8);
  return [`Claude Code-credentials-${end}`, `Claude Code-${end}`];
};
function claude_entry_changes(root: string, move: NameChange): NameChange[] {
  return account_folders(join(root, LOGIN_FOLDERS))
    .filter(({ program }) => program === 'claude')
    .flatMap(({ folder }) => {
      const now = claude_entries(with_new_names(folder, [move]));
      return claude_entries(folder).map((from, index) => ({ from, to: now[index]! }));
    });
}
/** `security` made these entries, so it reads them without a question. The login is in no file. */
const security = (args: readonly string[], input?: string) =>
  spawnSync('/usr/bin/security', args, { encoding: 'utf8', input, timeout: 15_000 });

/** Call it with the folders at their old place. It gives the names of the entries that it copied. */
export function copy_claude_logins(root: string, move: NameChange): string[] {
  const account = userInfo().username;
  const copied: string[] = [];
  for (const { from, to } of claude_entry_changes(root, move)) {
    const found = security(['find-generic-password', '-a', account, '-s', from, '-w']);
    if (found.status !== 0) continue;
    const secret = Buffer.from(found.stdout.replace(/\n$/, '')).toString('hex');
    // On standard input, because every program of the account can read an argument.
    const saved = security(
      ['-i'],
      `add-generic-password -U -a "${account}" -s "${to}" -X "${secret}"\n`,
    );
    const check = security(['find-generic-password', '-a', account, '-s', to, '-w']);
    if (saved.status !== 0 || check.stdout !== found.stdout) {
      console.error('The login of an added account was not copied. It must sign in again.');
      continue;
    }
    copied.push(from);
  }
  return copied;
}
export function remove_claude_logins(entries: readonly string[]): void {
  for (const entry of entries)
    security(['delete-generic-password', '-a', userInfo().username, '-s', entry]);
}
/** The entries that `copy_claude_logins` can make, for the way back. */
export const new_claude_logins = (root: string, move: NameChange): string[] =>
  claude_entry_changes(root, move).map(({ to }) => to);
