import { fsync_path } from '../../core/fsync.ts';
import fs from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { verifyDatabaseIntegrity } from '../../core/database/index.ts';
import { assert_test_database_path } from '../../core/test_paths.ts';
import {
  live_logins_work,
  mark_before_restore,
  mark_restored,
  restored_mark,
} from '../../connections/home_files.ts';
import { memory_backup } from '../../memory/backup.ts';
import type { ManagedFilesEvidence, ManagedRootName, RestoreOptions } from './contracts.ts';
import { copy_managed_tree, managed_file_roots, sync_tree } from './capture.ts';
import {
  present,
  replace_together,
  sibling,
  undo_unfinished_restore,
} from './unfinished_restore.ts';
import {
  expand_path,
  resolved_path,
  check_snapshot,
  snapshot_version,
  missing,
  set_aside_path,
} from './evidence.ts';

async function exists(path: string): Promise<boolean> {
  try {
    await fs.stat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
async function make_owner_writable_tree(root: string): Promise<void> {
  await fs.chmod(root, (await fs.stat(root)).mode | 0o700);
  for (const entry of await fs.readdir(root)) {
    const path = join(root, entry),
      info = await fs.lstat(path);
    if (info.isSymbolicLink()) continue;
    if (info.isDirectory()) await make_owner_writable_tree(path);
    else await fs.chmod(path, info.mode | 0o600);
  }
}
function managed_target(roots: Record<ManagedRootName, string>, name: string): string {
  const target = roots[name as ManagedRootName];
  if (target === undefined) throw new Error(`unknown managed root: ${name}`);
  return target;
}
async function stage_managed_tree(source: string, name: string, staged: string): Promise<void> {
  await copy_managed_tree(join(source, name), staged);
  await make_owner_writable_tree(staged);
  if (name === 'connections') await mark_restored(staged);
}
async function return_managed_files(
  source: string,
  recorded: readonly string[],
  destination: string,
): Promise<void> {
  const roots = await managed_file_roots(destination);
  // The live memory is newer than the snapshot, and it returns to an older version by itself.
  const names = recorded.filter((name) => name !== 'memory');
  const replaced: { target: string; old?: string }[] = [];
  try {
    for (const name of names) {
      const target = managed_target(roots, name);
      await fs.mkdir(dirname(target), { recursive: true });
      const staged = sibling(target, 'tmp');
      let old: string | undefined;
      try {
        await stage_managed_tree(source, name, staged);
        if (await present(target)) {
          old = sibling(target, 'old');
          await fs.rename(target, old);
        }
        await fs.rename(staged, target);
      } catch (error) {
        if (old !== undefined && !(await present(target))) await fs.rename(old, target);
        await fs.rm(staged, { recursive: true, force: true }).catch((cleanup: unknown) => {
          console.warn('backup restore could not remove its staged copy', staged, cleanup);
        });
        throw error;
      }
      replaced.push({ target, old });
    }
    for (const { old } of replaced)
      if (old !== undefined)
        await fs.rm(old, { recursive: true, force: true }).catch((cleanup: unknown) => {
          console.warn('backup restore could not remove the replaced copy', old, cleanup);
        });
  } catch (error) {
    for (const { target, old } of replaced.reverse()) {
      await fs.rm(target, { recursive: true, force: true }).catch((cleanup: unknown) => {
        console.warn('backup restore rollback could not remove a restored copy', target, cleanup);
      });
      if (old !== undefined) await fs.rename(old, target);
    }
    throw error;
  }
}

/** Everything is ready beside the home before the first file changes. */
async function restore_by_hand(
  snapshot: string,
  recorded: readonly string[],
  destination: string,
  database_copy: string,
  keep_live_logins: boolean,
): Promise<void> {
  const roots = await managed_file_roots(destination);
  const keep_logins = keep_live_logins && live_logins_work(destination);
  const names = recorded.filter((name) => !(keep_logins && name === 'connections'));
  const memory = memory_backup(destination);
  const folders: { target: string; staged: string }[] = [];
  try {
    await fsync_path(database_copy);
    for (const name of names) {
      const target = managed_target(roots, name);
      await fs.mkdir(dirname(target), { recursive: true });
      const staged = sibling(target, 'tmp');
      folders.push({ target, staged });
      await stage_managed_tree(join(snapshot, 'files'), name, staged);
      await sync_tree(staged);
    }
    const logs: { target: string; staged: null }[] = [];
    for (const target of [destination + '-wal', destination + '-shm'])
      if (await present(target)) logs.push({ target, staged: null });
    await replace_together(
      destination,
      snapshot,
      [...logs, { target: destination, staged: database_copy }, ...folders],
      [roots.connections, restored_mark(roots.connections), memory.load_copy_mark],
      {
        before: () => mark_before_restore(roots.connections),
        after: async () => {
          if (names.includes('memory')) await memory.restored();
        },
      },
    );
  } finally {
    for (const { staged } of folders)
      await fs.rm(staged, { recursive: true, force: true }).catch((cleanup: unknown) => {
        console.warn('backup restore could not remove its staged copy', staged, cleanup);
      });
  }
}

/**
 * Keeps the database that a failed update leaves, in case its copy is damaged. A link leaves no moment
 * without a database. A return that starts again keeps the first one.
 */
async function set_aside(database: string, aside: string): Promise<boolean> {
  if (!(await exists(database))) return false;
  try {
    if (!(await exists(aside))) await fs.link(database, aside);
    return (await file_identity(database)) === (await file_identity(aside));
  } catch (error) {
    // The return must go on, even on a disk without links.
    console.warn('The database of the failed update could not be kept', error);
    return false;
  }
}
async function file_identity(path: string): Promise<string> {
  const { dev, ino } = await fs.stat(path, { bigint: true });
  return `${dev}:${ino}`;
}

export async function restore_database_snapshot(
  snapshot: string,
  destinationDatabase: string,
  options: RestoreOptions,
): Promise<void> {
  if (!options.live_stopped) throw new Error('live environment must be stopped before restore');
  const admitted = assert_test_database_path(expand_path(destinationDatabase));
  const destination = await resolved_path(admitted);
  snapshot = expand_path(snapshot);
  if (!options.failed_update) await undo_unfinished_restore(destination);
  const checked = await check_snapshot(snapshot);
  if (!checked) throw new Error('snapshot is not verified');
  const managed = checked.managed;
  snapshot = await resolved_path(snapshot);
  const image = join(snapshot, 'database.sqlite');
  if (!options.failed_update) verifyDatabaseIntegrity(image);
  await fs.mkdir(dirname(destination), { recursive: true });
  const temporary = sibling(destination, 'tmp');
  const sidecars: { original: string; old: string }[] = [];
  try {
    await fs.copyFile(image, temporary);
    await fs.chmod(temporary, (await fs.stat(image)).mode | 0o600);
    const times = await fs.stat(image);
    await fs.utimes(temporary, times.atime, times.mtime);
    if (!options.failed_update) verifyDatabaseIntegrity(temporary);
    if ((await snapshot_version(snapshot, managed != null)) !== checked.version)
      throw new Error('snapshot changed during restore');
    if (options.prepare_copy) {
      await options.prepare_copy(temporary, destination);
      // A check that only reads leaves an empty WAL. A WAL with data is not part of the copy.
      const wal = temporary + '-wal';
      if ((await exists(wal)) && (await fs.stat(wal)).size > 0)
        throw new Error('the restored copy is not complete');
      verifyDatabaseIntegrity(temporary);
    }
    const recorded = (managed as ManagedFilesEvidence | undefined)?.roots ?? [];
    if (!options.failed_update) {
      const keep_logins = options.keep_live_logins === true;
      await restore_by_hand(snapshot, recorded, destination, temporary, keep_logins);
      return;
    }
    await fsync_path(temporary);
    // The step above can close the last connection to the database, which removes these files.
    const aside = set_aside_path(destination, snapshot);
    const kept = await set_aside(destination, aside);
    for (const suffix of ['-wal', '-shm']) {
      const original = destination + suffix;
      // The log holds the last changes of the database that is set aside.
      const old = kept && suffix === '-wal' ? aside + suffix : sibling(original, 'old');
      if (await exists(original)) sidecars.push({ original, old });
    }
    const unmark = await mark_before_restore((await managed_file_roots(destination)).connections);
    try {
      for (const { original, old } of sidecars) await fs.rename(original, old);
      await fs.rename(temporary, destination);
    } catch (error) {
      for (const { original, old } of [...sidecars].reverse())
        if ((await exists(old)) && !(await exists(original))) await fs.rename(old, original);
      unmark();
      throw error;
    }
    await fsync_path(dirname(destination));
    for (const { old } of sidecars) if (old !== aside + '-wal') await fs.rm(old, { force: true });
  } finally {
    for (const path of [temporary, temporary + '-wal', temporary + '-shm'])
      await fs.rm(path, { force: true });
  }
  if (managed != null)
    await return_managed_files(
      join(snapshot, 'files'),
      (managed as ManagedFilesEvidence).roots,
      destination,
    );
}
