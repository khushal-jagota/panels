/**
 * Paths of our folders that other programs saved. After a folder moved, each one gets the new path:
 * first the link at the old name still leads there, and a later version takes the link away.
 */
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FolderChange } from '../drivers/core/saved_paths.ts';
import { newest_setting } from '../core/setting_names.ts';
import { replace_existing_text } from '../environments/updates/attempts.ts';

export type NameChange = FolderChange;

/** Only the whole folder name: `/a/Panels` is not in `/a/PanelsHome` or in `/b/a/Panels`. */
const exact_path = (path: string) =>
  new RegExp(`(?<![\\w.~/-])${path.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')}(?![\\w-]|\\.\\w)`, 'g');
export function with_exact_paths(text: string, changes: readonly NameChange[]): string {
  return changes.reduce((result, { from, to }) => result.replace(exact_path(from), () => to), text);
}

/**
 * What the program of an agent knows of a folder, for example that the person trusts it. These files
 * can hold keys, so nothing copies them, and the list has only the paths that changed.
 */
export interface ChangedPaths {
  /** A text file with one line for each path: the file that holds it, and its new path. */
  readonly list: string;
  /** The way back changes only the paths in the list. */
  readonly back: boolean;
}
/** The next try comes at once, so only a program that never stops can use all of them. */
const MOST_WRITES = 50;
export function change_program_files(
  account_home: string,
  files: readonly string[],
  changes: readonly NameChange[],
  { list, back }: ChangedPaths,
): void {
  const listed = new Set(existsSync(list) ? readFileSync(list, 'utf8').split('\n') : []);
  for (const name of files) {
    // The file can be a link into a folder where the person keeps such files.
    const path = join(account_home, name);
    if (!existsSync(path)) continue;
    const file = realpathSync(path);
    for (let written = false, tries = 0; !written; tries++) {
      if (tries === MOST_WRITES) throw new Error(`Another program writes ${file} all the time.`);
      const text = readFileSync(file, 'utf8');
      const found = new Set(listed);
      const changed = changes.reduce(
        (result, { from, to }) =>
          result.replace(
            new RegExp(exact_path(from).source + '[^\\s"\'`\\\\,;:()<>\\[\\]{}]*', 'g'),
            (whole, at: number) => {
              const now = to + whole.slice(from.length);
              // A second entry for the new path makes a TOML file invalid. The old one can stay.
              const end = /^["'](\]|:)/.exec(result.slice(at + whole.length))?.[0];
              if (end !== undefined && result.includes(result[at - 1] + now + end)) return whole;
              if (back) return listed.has(`${name}\t${whole}`) ? now : whole;
              found.add(`${name}\t${now}`);
              return now;
            },
          ),
        text,
      );
      if (changed === text) break;
      // First the list, so a loss of power leaves no change that it does not have.
      if (!back) replace_existing_text(list, [...found].filter(Boolean).join('\n') + '\n');
      // The person can have the program open, and it writes its file at any time.
      written = replace_existing_text(file, changed, text);
      if (written) for (const line of found) listed.add(line);
    }
  }
}

/** A text file that is missing, or has no such path, stays as it is. */
export function change_text_file(path: string, changes: readonly NameChange[]): boolean {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return false;
  // Each byte is one letter here, so a file in another encoding keeps all its other bytes.
  const bytes = (value: string) => Buffer.from(value).toString('latin1');
  const text = readFileSync(path, 'latin1');
  const changed = with_exact_paths(
    text,
    changes.map(({ from, to }) => ({ from: bytes(from), to: bytes(to) })),
  );
  if (changed !== text) replace_existing_text(path, Buffer.from(changed, 'latin1'));
  return changed !== text;
}

/** A file of `NAME=value` lines. The earlier names stay, because an earlier version reads them. */
export function add_newest_settings(path: string): void {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const text = readFileSync(path, 'utf8');
  const settings = [...text.matchAll(/^((?:export )?)(\w+)=(.*)$/gm)];
  const present = new Set(settings.map(([, , name]) => name));
  const added = settings
    .filter(([, , name]) => !present.has(newest_setting(name!)))
    .map(([, before, name, value]) => `${before}${newest_setting(name!)}=${value}\n`);
  if (added.length) replace_existing_text(path, text.replace(/\n?$/, '\n') + added.join(''));
}

/** The way back: a setting goes when its earlier name has the same value. */
export function remove_newest_settings(path: string): void {
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return;
  const text = readFileSync(path, 'utf8');
  const added = new Set(
    [...text.matchAll(/^((?:export )?)(\w+)=(.*)$/gm)]
      .filter(([, , name]) => newest_setting(name!) !== name)
      .map(([, before, name, value]) => `${before}${newest_setting(name!)}=${value}`),
  );
  const lines = text.split('\n');
  const kept = lines.filter((line) => !added.has(line));
  if (kept.length !== lines.length) replace_existing_text(path, kept.join('\n'));
}

/** The links in `folder`, and in the folders below it down to `depth`, that lead to a moved folder. */
export function change_links(folder: string, changes: readonly NameChange[], depth = 0): number {
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return 0;
  let changed = 0;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory() && depth > 0) changed += change_links(path, changes, depth - 1);
    if (!entry.isSymbolicLink()) continue;
    const target = readlinkSync(path);
    const now = with_exact_paths(target, changes);
    if (now === target) continue;
    const next = path + '.moved';
    rmSync(next, { force: true });
    symlinkSync(now, next);
    renameSync(next, path);
    changed++;
  }
  return changed;
}

/** Git keeps the full path of a checkout in its repository, and of the repository in the checkout. */
export function change_checkout(checkout: string, changes: readonly NameChange[]): boolean {
  const pointer = join(checkout, '.git');
  // A checkout with a repository of its own holds no such path.
  if (!lstatSync(pointer, { throwIfNoEntry: false })?.isFile()) return false;
  const changed = change_text_file(pointer, changes);
  const folder = /^gitdir: (.+)$/m.exec(readFileSync(pointer, 'utf8'))?.[1];
  if (folder === undefined) return changed;
  return change_text_file(resolve(checkout, folder, 'gitdir'), changes) || changed;
}

/** What a program reads. What a person or an agent wrote, as a message or a result, stays. */
const RECORDS_WITH_PATHS: Readonly<Record<string, readonly string[]>> = {
  conversations: ['workspace_folder', 'role_text'],
  conversation_child_custody: ['supervision_record'],
  managers: ['unwritten_frame'],
  manager_schedules: ['ticket'],
  watch_scripts: ['text', 'tested_text'],
};
/** One transaction, so a loss of power leaves all of the records or none of them. */
export function change_home_records(database: string, changes: readonly NameChange[]): number {
  const records = new DatabaseSync(database, { timeout: 30_000 });
  let changed = 0;
  try {
    records.function('with_exact_paths', { deterministic: true }, (text) =>
      with_exact_paths(String(text), changes),
    );
    records.exec('BEGIN IMMEDIATE');
    for (const [table, wanted] of Object.entries(RECORDS_WITH_PATHS)) {
      const columns = records.prepare('SELECT name FROM pragma_table_info(?)').all(table);
      for (const column of wanted.filter((name) => columns.some((has) => has.name === name)))
        for (const { from } of changes)
          changed += Number(
            records
              .prepare(
                `UPDATE ${table} SET ${column}=with_exact_paths(${column})
                 WHERE instr(${column}, ?) AND with_exact_paths(${column}) != ${column}`,
              )
              .run(from).changes,
          );
    }
    records.exec('COMMIT');
  } finally {
    records.close();
  }
  return changed;
}

/** Never the file of a sign-in. */
export const json_files = (folder: string) =>
  existsSync(folder) && statSync(folder).isDirectory()
    ? readdirSync(folder)
        .filter((name) => name.endsWith('.json') && !/credential|token|secret/.test(name))
        .map((name) => join(folder, name))
    : [];
export function change_notes(folder: string, changes: readonly NameChange[]): void {
  if (!existsSync(folder)) return;
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) change_notes(path, changes);
    else if (entry.name.endsWith('.md')) {
      const { atime, mtime } = lstatSync(path);
      // Lists of files show the time when somebody wrote a note, and this is no new text.
      if (change_text_file(path, changes)) utimesSync(path, atime, mtime);
    }
  }
}

/** Each Ticket of the folder has its checkout below its own name. */
export function change_checkouts(tickets: string, changes: readonly NameChange[]): void {
  if (!existsSync(tickets)) return;
  for (const ticket of readdirSync(tickets))
    change_checkout(join(tickets, ticket, 'worktree'), changes);
}
