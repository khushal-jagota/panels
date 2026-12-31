/** A restore by hand replaces several files. Its record finds an interrupted one and takes it back. */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { CLI_COMMAND } from '../../cli/command_name.ts';
import { fsync_path } from '../../core/fsync.ts';
import { resolve_path_sync } from '../../core/path_resolution.ts';
import { shell_quote } from '../../conversation/worker_unit/logic.ts';
import { is_record } from '../../core/records.ts';
import { atomic_write_json } from '../updates/attempts.ts';
import { missing } from './evidence.ts';
import { managed_roots, restore_marks } from './managed_roots.ts';

const RECORD_FILE = 'unfinished-restore.json';

/** The paths are relative to the data folder, so a moved folder can still go back. */
interface Replacement {
  readonly target: string;
  /** Null for a file that only goes away. */
  readonly staged: string | null;
  /** Null if there was nothing before the restore. */
  readonly old: string | null;
}
interface UnfinishedRestore {
  readonly snapshot: string;
  readonly replacements: readonly Replacement[];
  /** Marks for the next start that were not there before, with a new folder before its mark. */
  readonly created: readonly string[];
}

const record_path = (database: string): string =>
  join(dirname(resolve_path_sync(database)), RECORD_FILE);

/** Its paths choose what an undo removes, so each one must be a path that a restore writes. */
function is_record_of(database: string, value: unknown): value is UnfinishedRestore {
  if (
    !is_record(value) ||
    typeof value.snapshot !== 'string' ||
    !value.snapshot ||
    !Array.isArray(value.replacements) ||
    !Array.isArray(value.created)
  )
    return false;
  const home = resolve_path_sync(database);
  const from_folder = (path: string): string => relative(dirname(home), path);
  const logs = [home + '-wal', home + '-shm'].map(from_folder);
  const targets = [from_folder(home), ...Object.values(managed_roots(home)).map(from_folder)];
  const marks = restore_marks(home).map(from_folder);
  const is_sibling = (path: unknown, target: string, kind: 'tmp' | 'old'): boolean => {
    const start = join(dirname(target), `.${basename(target)}.restore-${kind}-`);
    return (
      typeof path === 'string' &&
      path.startsWith(start) &&
      /^[0-9a-f]{32}$/.test(path.slice(start.length))
    );
  };
  const named: unknown[] = [];
  for (const item of value.replacements as unknown[]) {
    if (!is_record(item) || typeof item.target !== 'string') return false;
    const { target, staged, old } = item;
    const is_log = logs.includes(target);
    if (!is_log && !targets.includes(target)) return false;
    if (is_log ? staged !== null : !is_sibling(staged, target, 'tmp')) return false;
    if (!(old === null && !is_log) && !is_sibling(old, target, 'old')) return false;
    named.push(target);
  }
  return (
    named.includes(from_folder(home)) &&
    new Set(named).size === named.length &&
    (value.created as unknown[]).every((path) => marks.includes(path as string)) &&
    new Set(value.created).size === value.created.length
  );
}
function read_record(database: string): UnfinishedRestore | null {
  const path = record_path(database);
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (missing(error)) return null;
    value = undefined;
  }
  if (is_record_of(database, value)) return value;
  throw new Error(
    `The record of an unfinished restore is not valid: ${path}. Nothing was changed. Keep this ` +
      'home stopped, and do not delete a file with `.restore-old-` in its name, because it can ' +
      'be the only copy.',
  );
}

/** Call this before anything opens the database, because the files can be of two different times. */
export function refuse_unfinished_restore(database: string): void {
  const record = read_record(database);
  if (record === null) return;
  const command =
    `${CLI_COMMAND} environment restore --snapshot ${shell_quote(record.snapshot)} ` +
    `--destination-db ${shell_quote(database)} --live-stopped`;
  throw new Error(
    'A restore of this home did not finish, so its files do not belong together. Nothing was ' +
      'changed. Stop this home and run the restore again. It first puts the earlier files back: ' +
      command,
  );
}

export function sibling(path: string, kind: 'tmp' | 'old'): string {
  return join(
    dirname(path),
    `.${basename(path)}.restore-${kind}-${randomUUID().replaceAll('-', '')}`,
  );
}
export async function present(path: string): Promise<boolean> {
  try {
    await fs.lstat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
async function same_file(first: string, second: string): Promise<boolean> {
  const [a, b] = await Promise.all([first, second].map((path) => fs.lstat(path, { bigint: true })));
  return a!.dev === b!.dev && a!.ino === b!.ino;
}
const remove = (path: string): Promise<void> => fs.rm(path, { recursive: true, force: true });

/** Puts the last complete set of files back. It can stop at each step and start again. */
export async function undo_unfinished_restore(database: string): Promise<void> {
  const record = read_record(database);
  if (record === null) return;
  const folder = dirname(record_path(database));
  const at = (path: string): string => join(folder, path);
  for (const { target, old } of record.replacements)
    if (old !== null && !(await present(at(old))) && !(await present(at(target))))
      throw new Error(`The earlier copy of ${at(target)} is missing`);
  for (const { target, staged, old } of [...record.replacements].reverse()) {
    if (old === null) {
      // The staged copy is still there, so nothing replaced this one.
      if (staged === null || !(await present(at(staged)))) await remove(at(target));
    } else if (await present(at(old))) {
      // A rename between two links of one file does nothing and leaves both.
      if ((await present(at(target))) && (await same_file(at(target), at(old))))
        await fs.rm(at(old));
      else {
        if (await present(at(target))) await remove(at(target));
        await fs.rename(at(old), at(target));
      }
    }
    // A check of the staged database can leave these two beside it.
    if (staged !== null)
      for (const suffix of ['', '-wal', '-shm']) await remove(at(staged + suffix));
  }
  for (const path of [...record.created].reverse())
    try {
      if ((await fs.lstat(at(path))).isDirectory()) await fs.rmdir(at(path));
      else await fs.rm(at(path));
    } catch (error) {
      if (!missing(error) && (error as NodeJS.ErrnoException).code !== 'ENOTEMPTY') throw error;
    }
  await finish(database, record.replacements);
}

async function finish(database: string, replacements: readonly Replacement[]): Promise<void> {
  const path = record_path(database);
  const folder = dirname(path);
  for (const parent of new Set(replacements.map(({ target }) => dirname(join(folder, target)))))
    if (await present(parent)) await fsync_path(parent);
  await fs.rm(path);
  await fsync_path(folder);
}

export interface StagedReplacement {
  readonly target: string;
  /** Null if the file only goes away. */
  readonly staged: string | null;
}

/** Replaces the whole set, or puts the whole earlier set back. The home must be stopped. */
export async function replace_together(
  database: string,
  snapshot: string,
  staged: readonly StagedReplacement[],
  /** Runs before the first replacement, and `after` when every file is in place. */
  leave_marks: { before(): Promise<unknown>; after(): Promise<unknown> },
): Promise<void> {
  const path = record_path(database);
  const folder = dirname(path);
  const from_folder = (item: string): string => relative(folder, item);
  const replacements: Replacement[] = [];
  for (const item of staged)
    replacements.push({
      target: from_folder(item.target),
      staged: item.staged === null ? null : from_folder(item.staged),
      old: (await present(item.target)) ? from_folder(sibling(item.target, 'old')) : null,
    });
  const created: string[] = [];
  for (const mark of restore_marks(resolve_path_sync(database)))
    if (!(await present(mark))) created.push(from_folder(mark));
  atomic_write_json(path, { snapshot, replacements, created } satisfies UnfinishedRestore);
  try {
    await fsync_path(folder);
    await leave_marks.before();
    for (const item of replacements) {
      const target = join(folder, item.target);
      if (item.old === null) await remove(target);
      else if (target === resolve_path_sync(database))
        // A link leaves no moment without a database. A disk without links moves it.
        await fs
          .link(target, join(folder, item.old))
          .catch(() => fs.rename(target, join(folder, item.old!)));
      else await fs.rename(target, join(folder, item.old));
      if (item.staged !== null) await fs.rename(join(folder, item.staged), target);
    }
    await leave_marks.after();
    await finish(database, replacements);
  } catch (error) {
    try {
      await undo_unfinished_restore(database);
    } catch (undo) {
      const text = (value: unknown) => (value instanceof Error ? value.message : String(value));
      throw new Error(
        `${text(error)}. The earlier files are kept but are not back in place yet (${text(undo)}). ` +
          'Keep this home stopped and run the same restore again.',
        { cause: error },
      );
    }
    throw error;
  }
  for (const { old } of replacements)
    if (old !== null)
      await remove(join(folder, old)).catch((cleanup: unknown) => {
        console.warn('backup restore could not remove the replaced copy', old, cleanup);
      });
}
