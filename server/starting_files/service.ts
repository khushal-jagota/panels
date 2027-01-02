import { PlannerError } from '../core/contracts.ts';
import type { Database, ReadSql } from '../core/database/contracts.ts';
import { check_edited_fields } from '../core/stale_save.ts';
import { read_definition } from '../worker_types/store.ts';
import type { FileSet, StartingFile } from './contracts.ts';
import {
  find_starting_file,
  read_starting_files,
  remove_starting_file,
  write_starting_file,
} from './data.ts';

const WORKER_TYPE = 'worker-type:';
const FIELDS = ['path', 'read_when', 'text'] as const;
/** The program makes these folders in a home, so no file can take their names. */
const HOME_FOLDERS = ['artifacts', 'build-cache', 'logs', 'rules', 'stages', 'worktree'];

function fail(message: string, detail: Record<string, unknown> = {}): never {
  throw new PlannerError('validation', message, detail);
}
export function require_file_set(sql: ReadSql, name: unknown): FileSet {
  if (name === 'worker' || name === 'manager' || name === 'chief') return name;
  if (typeof name !== 'string' || !name.startsWith(WORKER_TYPE))
    fail('The set is worker, manager, chief or worker-type:<worker type>', { file_set: name });
  read_definition(sql, name.slice(WORKER_TYPE.length));
  return name as FileSet;
}
function require_path(raw: unknown): string {
  if (typeof raw !== 'string') fail('path must be text');
  const path = raw.trim();
  const parts = path.split('/');
  if (
    /[\\\p{Cc}]/u.test(path) ||
    parts.some((part) => !part.trim() || part === '.' || part === '..')
  )
    fail('The path must lead to a file inside the home, for example guide/writing.md', { path });
  if (parts[0]!.toLowerCase() === 'worktree')
    fail('The folder worktree holds the code, so it cannot have starting files', { path });
  if (HOME_FOLDERS.includes(path.toLowerCase()))
    fail('Regular Staff uses this name for a folder', { path });
  return path;
}
/** One home gets the files of a Worker type and of every Worker, so their paths must fit together. */
function require_room(sql: ReadSql, file_set: FileSet, path: string, leaves: string | null): void {
  const in_one_home = (other: FileSet) =>
    other === file_set ||
    (file_set === 'worker' && other.startsWith(WORKER_TYPE)) ||
    (file_set.startsWith(WORKER_TYPE) && other === 'worker');
  // A Mac sees two names as one if they differ only in capital letters.
  const at = path.toLowerCase();
  for (const file of read_starting_files(sql)) {
    if (!in_one_home(file.file_set) || (file.file_set === file_set && file.path === leaves))
      continue;
    const other = file.path.toLowerCase();
    if (other === at && file.file_set === file_set && file.path !== path)
      fail('Another file has this name', { path: file.path });
    if (other.startsWith(at + '/') || at.startsWith(other + '/'))
      fail('One path is a file and also a folder', { path, other: file.path });
  }
}
function require_file(sql: ReadSql, file_set: FileSet, path: string): StartingFile {
  const file = find_starting_file(sql, file_set, path);
  if (!file) throw new PlannerError('not_found', 'starting file not found', { file_set, path });
  return file;
}

export function add_starting_file(
  database: Database,
  raw: Record<string, unknown>,
  now: number,
): StartingFile {
  return database.write((tx) => {
    const file: StartingFile = {
      file_set: require_file_set(tx, raw.file_set),
      path: require_path(raw.path),
      read_when: raw.read_when === undefined ? '' : require_read_when(raw.read_when),
      text: require_text(raw.text),
    };
    const stored = find_starting_file(tx, file.file_set, file.path);
    // The same file again is a repeat of a save whose answer was lost.
    if (stored && (stored.text !== file.text || stored.read_when !== file.read_when))
      fail('A file with this path exists already', { path: file.path });
    require_room(tx, file.file_set, file.path, null);
    write_starting_file(tx, file, now);
    return file;
  });
}
/** `path` in the change renames the file. */
export function edit_starting_file(
  database: Database,
  set_name: unknown,
  path: string,
  raw: Record<string, unknown>,
  now: number,
): StartingFile {
  const { edited_from, ...change } = raw;
  const fields = FIELDS.filter((field) => field in change);
  if (!fields.length || Object.keys(change).length !== fields.length)
    fail('Change the path, read_when or the text');
  return database.write((tx) => {
    const file_set = require_file_set(tx, set_name);
    const stored = require_file(tx, file_set, path);
    const next: StartingFile = {
      file_set,
      path: 'path' in change ? require_path(change.path) : stored.path,
      read_when: 'read_when' in change ? require_read_when(change.read_when) : stored.read_when,
      text: 'text' in change ? require_text(change.text) : stored.text,
    };
    check_edited_fields(edited_from, stored, next, fields, 'file', { file_set, path });
    if (next.path !== path) {
      if (find_starting_file(tx, file_set, next.path))
        fail('A file with this path exists already', { path: next.path });
      require_room(tx, file_set, next.path, path);
      remove_starting_file(tx, file_set, path);
    }
    write_starting_file(tx, next, now);
    return next;
  });
}
export function delete_starting_file(database: Database, set_name: unknown, path: string): void {
  database.write((tx) => {
    const file_set = require_file_set(tx, set_name);
    require_file(tx, file_set, path);
    remove_starting_file(tx, file_set, path);
  });
}
function require_text(raw: unknown): string {
  if (typeof raw !== 'string' || !raw.trim()) fail('The file must have a text');
  return raw.endsWith('\n') ? raw : raw + '\n';
}
function require_read_when(raw: unknown): string {
  if (typeof raw !== 'string') fail('read_when must be text');
  if (/[\r\n]/.test(raw)) fail('read_when must be one line');
  return raw.trim();
}
