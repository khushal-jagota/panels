import { fsync_path } from '../../core/fsync.ts';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { verifyDatabaseIntegrity } from '../../core/database/index.ts';
import { assert_test_database_path } from '../../core/test_paths.ts';
import {
  live_logins_work,
  mark_before_restore,
  mark_restored,
} from '../../connections/home_files.ts';
import { memory_backup } from '../../memory/backup.ts';
import type { ManagedFilesEvidence, ManagedRootName, RestoreOptions } from './contracts.ts';
import { copy_managed_tree, managed_file_roots } from './capture.ts';
import {
  expand_path,
  resolved_path,
  is_symlink,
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
async function present(path: string): Promise<boolean> {
  return (await exists(path)) || (await is_symlink(path));
}
function sibling(path: string, kind: 'tmp' | 'old'): string {
  return join(
    dirname(path),
    `.${basename(path)}.restore-${kind}-${randomUUID().replaceAll('-', '')}`,
  );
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
async function restore_managed_files(
  source: string,
  recorded: readonly string[],
  destination: string,
  failed_update: boolean,
): Promise<void> {
  const roots = await managed_file_roots(destination);
  // The live memory is newer than the snapshot, and it returns to an older version by itself.
  const names = recorded.filter((name) => !(failed_update && name === 'memory'));
  const replaced: { target: string; old?: string }[] = [];
  try {
    for (const name of names) {
      const target = roots[name as ManagedRootName];
      if (target === undefined) throw new Error(`unknown managed root: ${name}`);
      await fs.mkdir(dirname(target), { recursive: true });
      const staged = sibling(target, 'tmp');
      let old: string | undefined;
      try {
        await copy_managed_tree(join(source, name), staged);
        await make_owner_writable_tree(staged);
        if (name === 'connections') await mark_restored(staged);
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
    if (names.includes('memory')) await memory_backup(destination).restored();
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
    if (options.failed_update) await fsync_path(temporary);
    // The step above can close the last connection to the database, which removes these files.
    const aside = set_aside_path(destination, snapshot);
    const kept = !!options.failed_update && (await set_aside(destination, aside));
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
    if (options.failed_update) await fsync_path(dirname(destination));
    for (const { old } of sidecars) if (old !== aside + '-wal') await fs.rm(old, { force: true });
  } finally {
    for (const path of [temporary, temporary + '-wal', temporary + '-shm'])
      await fs.rm(path, { force: true });
  }
  const keep_logins = options.keep_live_logins === true && live_logins_work(destination);
  if (managed != null)
    await restore_managed_files(
      join(snapshot, 'files'),
      (managed as ManagedFilesEvidence).roots.filter(
        (name) => !(keep_logins && name === 'connections'),
      ),
      destination,
      options.failed_update ?? false,
    );
}
