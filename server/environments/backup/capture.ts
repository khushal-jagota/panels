import { database_mark, stage_matches } from './stopped_check.ts';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import { fsync_path } from '../../core/fsync.ts';
import { basename, dirname, join } from 'node:path';
import {
  holdDatabaseSnapshot,
  onlineBackup,
  replayStoppedDatabaseWal,
  verifyDatabaseIntegrity,
} from '../../core/database/index.ts';
import { memory_backup } from '../../memory/backup.ts';
import { parseIsoDatetime } from '../../core/clock.ts';
import {
  CONNECTIONS_DATABASE_FILE,
  CONNECTIONS_DIRECTORY,
} from '../../connections/configuration.ts';
import { alarm_backup_integrity_failure } from './integrity_alarm.ts';
import { refuse_unfinished_restore } from './unfinished_restore.ts';
import type { ManagedRootName, ManagedFilesManifest, ManagedFilesEvidence } from './contracts.ts';
import {
  resolved_path,
  is_symlink,
  is_file,
  relative_manifest,
  managed_files_valid,
  sha256_file,
  SNAPSHOT_FORMAT,
  UPDATE_FORMAT,
  apply_retention,
  prune_failed_updates,
  file_version,
  snapshot_version,
  verified_snapshots,
  missing,
} from './evidence.ts';

export type IntegrityAlarm = (sourceDatabase: string) => Promise<void>;

const TEMPORARY_PREFIX = '.backup-';
// Under the temporary prefix, so cleanup of expired temporary folders also covers it.
const STAGED_PREFIX = TEMPORARY_PREFIX + 'staged-';

export async function managed_file_roots(
  databasePath: string,
): Promise<Record<ManagedRootName, string>> {
  const parent = dirname(await resolved_path(databasePath));
  return {
    files: join(parent, 'files'),
    'worker-settings': join(parent, 'worker-settings'),
    skills: join(parent, 'skills'),
    connections: join(parent, CONNECTIONS_DIRECTORY),
    memory: memory_backup(databasePath).folder,
  };
}

export async function copy_managed_tree(source: string, destination: string): Promise<void> {
  await fs.cp(await fs.realpath(source), destination, {
    recursive: true,
    dereference: false,
    verbatimSymlinks: true,
    preserveTimestamps: true,
  });
}

/** Without a new copy, the backup of the home goes on with the last one. */
async function refresh_memory(source: string): Promise<void> {
  try {
    await memory_backup(source).refresh();
  } catch (error) {
    console.error('The backup has an older copy of the memory', error);
  }
}

async function capture_managed_files(
  source: string,
  destination: string,
  fresh_memory = false,
): Promise<ManagedFilesEvidence | undefined> {
  const roots = await managed_file_roots(source);
  if (!fresh_memory) await refresh_memory(source);
  const logins = join(dirname(await resolved_path(source)), CONNECTIONS_DATABASE_FILE);
  const present: Exclude<ManagedRootName, 'files'>[] = [];
  for (const name of ['worker-settings', 'skills', 'memory'] as const) {
    try {
      await fs.stat(roots[name]);
      present.push(name);
    } catch (error) {
      if (!(
        error instanceof Error &&
        'code' in error &&
        ['ENOENT', 'ENOTDIR'].includes(String(error.code))
      ))
        throw error;
    }
  }
  if (fresh_memory && !present.includes('memory')) throw Error('The fresh memory copy is missing.');
  if (await is_file(logins)) present.push('connections');
  if (!present.length) return undefined;
  await fs.mkdir(destination, { recursive: true });
  const manifest: ManagedFilesManifest = {};
  for (const name of present) {
    const target = join(destination, name);
    if (name === 'connections') {
      // The connector can write during the copy. The key is left out, so these logins stay sealed.
      await fs.mkdir(target);
      await onlineBackup(logins, join(target, basename(logins)));
    } else {
      const copy = () => copy_managed_tree(roots[name], target);
      await (name === 'memory' ? memory_backup(source).read(copy) : copy());
    }
    manifest[name] = await relative_manifest(target);
  }
  const bytes = Buffer.from(JSON.stringify(manifest, null, 2) + '\n');
  await fs.writeFile(join(destination, 'manifest.json'), bytes);
  return {
    roots: Object.keys(manifest).sort(),
    manifest_sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export async function stage_database_copy(
  sourceDatabase: string,
  backupDirectory: string,
): Promise<string> {
  const source = await resolved_path(sourceDatabase);
  const root = await resolved_path(backupDirectory);
  if (!(await is_file(source))) throw new Error(source);
  await fs.mkdir(root, { recursive: true });
  // The update stops the memory before it takes its snapshot.
  await refresh_memory(source);
  const temporary = await fs.mkdtemp(join(root, STAGED_PREFIX));
  try {
    const image = join(temporary, 'database.sqlite');
    const reader = holdDatabaseSnapshot(source);
    let mark;
    try {
      mark = await database_mark(source);
      await reader.backup(image);
    } finally {
      reader.close();
    }
    await fs.writeFile(
      join(temporary, 'stage.json'),
      JSON.stringify({ ...mark, image: await file_version(image) }),
      { flag: 'wx' },
    );
    return temporary;
  } catch (error) {
    await remove_temporary(temporary);
    throw error;
  }
}

/**
 * One update prepares at a time, so an existing staged copy is from an ended attempt; remove it
 * before measuring space.
 */
export async function remove_staged_copies(backupDirectory: string): Promise<void> {
  let names: string[];
  try {
    names = await fs.readdir(backupDirectory);
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  for (const name of names)
    if (name.startsWith(STAGED_PREFIX)) await remove_temporary(join(backupDirectory, name));
}

export async function is_staged_copy(path: string, backupDirectory: string): Promise<boolean> {
  const resolved = await resolved_path(path);
  return (
    dirname(resolved) === (await resolved_path(backupDirectory)) &&
    basename(resolved).startsWith(STAGED_PREFIX)
  );
}

async function catch_up_staged_image(source: string, image: string) {
  const before = await database_mark(source);
  if (!(await replayStoppedDatabaseWal(source, image, () => stage_matches(source, image, before))))
    throw new Error('The staged copy could not account for all stopped database writes');
  await fs.rm(join(dirname(image), 'stage.json'), { force: true });
}

export async function sync_tree(path: string): Promise<void> {
  for (const entry of await fs.readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await sync_tree(child);
    else if (entry.isFile()) await fsync_path(child);
  }
  await fsync_path(path);
}

async function remove_temporary(temporary: string): Promise<void> {
  await fs.rm(temporary, { recursive: true, force: true }).catch((cleanup: unknown) => {
    console.warn('backup capture could not remove its temporary copy', temporary, cleanup);
  });
}

export async function create_database_backup(
  sourceDatabase: string,
  backupDirectory: string,
  deployedRevision: string,
  options: {
    integrity_alarm?: IntegrityAlarm;
    staged_copy?: string;
    fresh_memory?: boolean;
  } = {},
): Promise<string> {
  const stagedCopy = options.staged_copy;
  const source = await resolved_path(sourceDatabase);
  const root = await resolved_path(backupDirectory);
  // A copy of mixed files can push the last good backups out of retention.
  if (stagedCopy === undefined) refuse_unfinished_restore(source);
  if (!(await is_file(source))) throw new Error(source);
  await fs.mkdir(root, { recursive: true });
  let temporary: string;
  if (stagedCopy === undefined) temporary = await fs.mkdtemp(join(root, TEMPORARY_PREFIX));
  else {
    if (!(await is_staged_copy(stagedCopy, root)))
      throw new Error('the staged copy is not a temporary folder of the backup directory');
    temporary = await resolved_path(stagedCopy);
  }
  try {
    const image = join(temporary, 'database.sqlite');
    let evidence;
    let imageVersion: string | undefined;
    if (stagedCopy === undefined) {
      await onlineBackup(source, image);
      try {
        verifyDatabaseIntegrity(image);
      } catch (error) {
        await (options.integrity_alarm ?? alarm_backup_integrity_failure)(source);
        throw error;
      }
      imageVersion = await file_version(image);
      evidence = { format: SNAPSHOT_FORMAT, verified: true, sha256: await sha256_file(image) };
    } else {
      await catch_up_staged_image(source, image);
      evidence = { format: UPDATE_FORMAT, database_bytes: (await fs.stat(image)).size };
    }
    const metadata = {
      ...evidence,
      created_at: parseIsoDatetime(new Date().toISOString()).iso,
      deployed_revision: deployedRevision,
    };
    const managed = await capture_managed_files(
      source,
      join(temporary, 'files'),
      options.fresh_memory,
    );
    await fs.writeFile(
      join(temporary, 'metadata.json'),
      JSON.stringify({ ...metadata, ...(managed ? { managed_files: managed } : {}) }, null, 2) +
        '\n',
      { flag: 'wx' },
    );
    const version =
      imageVersion !== undefined
        ? await snapshot_version(temporary, managed !== undefined)
        : undefined;
    if (imageVersion !== undefined && imageVersion !== (await file_version(image)))
      throw new Error('backup image changed during capture');
    if (managed !== undefined && !(await managed_files_valid(join(temporary, 'files'), managed)))
      throw new Error('managed file capture failed verification');
    const timestamp = new Date()
      .toISOString()
      .replace(/[-:]/g, '')
      .replace(/\.\d{3}Z$/, 'Z');
    const snapshot = join(
      root,
      `snapshot-${timestamp}-${randomUUID().replaceAll('-', '').slice(0, 8)}`,
    );
    if (version === undefined) {
      if (managed) await sync_tree(join(temporary, 'files'));
      await fsync_path(join(temporary, 'metadata.json'));
      await fsync_path(temporary);
    }
    await fs.rename(temporary, snapshot);
    if (version === undefined) await fsync_path(root);
    if (version !== undefined) {
      const current = { path: snapshot, created: metadata.created_at, managed, version };
      await apply_retention(root, await verified_snapshots(root, { current }));
      await prune_failed_updates(root, source);
    }
    return snapshot;
  } catch (error) {
    await remove_temporary(temporary);
    throw error;
  }
}
