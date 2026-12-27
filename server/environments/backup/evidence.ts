import { read_update_files } from '../updates/recovery.ts';
import { is_record as object } from '../../core/records.ts';
import { createHash } from 'node:crypto';
import { lstat, stat, readFile, readdir, rm } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { expand_path, resolved_path } from '../paths.ts';
export { expand_path, resolved_path } from '../paths.ts';
import { sha256_file, relative_manifest, manifests_equal } from '../server_state/checksums.ts';
export { sha256_file, relative_manifest } from '../server_state/checksums.ts';
export const RETENTION_COUNT = 3;
export const UPDATE_FORMAT = 'panels-update-v1';
export const SNAPSHOT_FORMAT = 'panels-backup-v2';
export function missing(error: unknown): boolean {
  return (
    error instanceof Error && 'code' in error && ['ENOENT', 'ENOTDIR'].includes(String(error.code))
  );
}
export async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
export async function is_symlink(path: string): Promise<boolean> {
  try {
    return (await lstat(path)).isSymbolicLink();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
export async function is_directory(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isDirectory();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
export async function is_file(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile();
  } catch (error) {
    if (missing(error)) return false;
    throw error;
  }
}
export async function managed_files_valid(directory: string, recorded: unknown): Promise<boolean> {
  if (
    !object(recorded) ||
    !Array.isArray(recorded.roots) ||
    typeof recorded.manifest_sha256 !== 'string'
  )
    return false;
  const path = join(directory, 'manifest.json');
  if ((await is_symlink(directory)) || !(await is_directory(directory)) || (await is_symlink(path)))
    return false;
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('backup manifest could not be read', path, error);
    return false;
  }
  if (createHash('sha256').update(bytes).digest('hex') !== recorded.manifest_sha256) return false;
  let manifest: unknown;
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  try {
    manifest = JSON.parse(text);
  } catch {
    return false;
  }
  if (
    !object(manifest) ||
    recorded.roots.some((name) => typeof name !== 'string') ||
    JSON.stringify(Object.keys(manifest).sort()) !== JSON.stringify([...recorded.roots].sort())
  )
    return false;
  for (const name of recorded.roots as string[]) {
    const root = resolve(directory, name);
    if ((await is_symlink(root)) || !(await is_directory(root))) return false;
    const actual = await relative_manifest(root);
    const expected = manifest[name];
    if (!manifests_equal(actual, expected)) return false;
  }
  return true;
}
async function read_metadata(path: string): Promise<unknown> {
  let bytes: Buffer;
  try {
    bytes = await readFile(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
      console.warn('backup metadata could not be read', path, error);
    return undefined;
  }
  const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
// A replacement or an in-place write invalidates this run's checks before deletion.
export async function file_version(path: string): Promise<string> {
  const info = await lstat(path, { bigint: true });
  return `${info.dev}:${info.ino}:${info.ctimeNs}:${info.size}`;
}

export async function snapshot_version(path: string, managed: boolean): Promise<string> {
  const versions = [
    await file_version(join(path, 'database.sqlite')),
    await file_version(join(path, 'metadata.json')),
  ];
  if (managed) {
    const files = join(path, 'files');
    if (await is_symlink(files)) throw new Error('managed files directory changed');
    versions.push(await file_version(files));
    const entries = await readdir(files, { recursive: true, withFileTypes: true });
    for (const entry of entries) {
      const child = join(entry.parentPath, entry.name);
      versions.push(relative(files, child) + ':' + (await file_version(child)));
    }
    versions.sort();
  }
  return JSON.stringify(versions);
}

export interface CheckedSnapshot {
  path: string;
  created: string;
  managed: unknown;
  version: string;
}

export async function check_snapshot(
  candidate: string,
  kind?: 'verified' | 'update',
): Promise<CheckedSnapshot | undefined> {
  const metadataPath = join(candidate, 'metadata.json');
  const databasePath = join(candidate, 'database.sqlite');
  if (
    (await is_symlink(candidate)) ||
    !(await is_directory(candidate)) ||
    (await is_symlink(metadataPath)) ||
    !(await is_file(metadataPath)) ||
    (await is_symlink(databasePath)) ||
    !(await is_file(databasePath))
  )
    return;
  const before = await file_version(metadataPath);
  const metadata = await read_metadata(metadataPath);
  if (!object(metadata)) return;
  const update = metadata.format === UPDATE_FORMAT;
  if (kind && update !== (kind === 'update')) return;
  if (!update && (metadata.format !== SNAPSHOT_FORMAT || metadata.verified !== true)) return;
  const managed = metadata.managed_files;
  if (managed != null) {
    const files = join(candidate, 'files');
    if ((await is_symlink(files)) || !(await is_directory(files))) return;
  }
  const version = await snapshot_version(candidate, managed != null);
  if (
    before !== (await file_version(metadataPath)) ||
    (update
      ? metadata.database_bytes !== (await stat(databasePath)).size
      : metadata.sha256 !== (await sha256_file(databasePath))) ||
    (managed != null && !(await managed_files_valid(join(candidate, 'files'), managed)))
  )
    return;
  return {
    path: candidate,
    created: typeof metadata.created_at === 'string' ? metadata.created_at : '',
    managed,
    version,
  };
}

function compare_strings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
export function verified_snapshots(
  backupDirectory: string,
  { current }: { current?: CheckedSnapshot } = {},
) {
  return inventory(backupDirectory, 'verified', current);
}

export async function retain_update_snapshot(root: string, snapshot: string) {
  const updates = await inventory(root, 'update');
  if (updates[0]?.path !== snapshot) throw new Error('The latest update snapshot changed');
  await apply_retention(root, updates, undefined, undefined, 1);
}

/** The database that a failed update left, beside the restored one. */
export function set_aside_path(database: string, snapshot: string): string {
  return `${database}.before-${basename(snapshot)}`;
}

export async function prune_failed_updates(root: string, database: string) {
  const data = dirname(database);
  const updates = await inventory(root, 'update');
  const set_aside = (await readdir(data)).filter((name) =>
    name.startsWith(basename(set_aside_path(database, ''))),
  );
  // Check after listing so a later installer can only publish a copy outside this inventory.
  const { marker, record } = read_update_files(data);
  if (marker !== null || record === 'unreadable') return;
  if (record && record.state !== 'done' && record.state !== 'failed') return;
  if (updates.length > 1) await apply_retention(root, updates, undefined, undefined, 1);
  // A database that was set aside goes with the copy that replaced it.
  const copies = new Set(await readdir(root));
  for (const name of set_aside) {
    const copy = name.replace(/-wal$/, '').slice(basename(set_aside_path(database, '')).length);
    if (!copies.has(copy)) await rm(join(data, name), { force: true });
  }
}

async function inventory(
  backupDirectory: string,
  kind: 'verified' | 'update',
  current?: CheckedSnapshot,
): Promise<CheckedSnapshot[]> {
  const configured = expand_path(backupDirectory);
  if ((await is_symlink(configured)) || !(await is_directory(configured))) return [];
  const root = await resolved_path(configured);
  const snapshots: CheckedSnapshot[] = [];
  for (const name of await readdir(configured)) {
    if (!name.startsWith('snapshot-')) continue;
    const path = join(configured, name);
    if ((await is_symlink(path)) || (await resolved_path(dirname(path))) !== root) continue;
    const checked =
      current && basename(current.path) === name
        ? { ...current, path }
        : await check_snapshot(path, kind);
    if (checked) snapshots.push(checked);
  }
  return snapshots.sort(
    (a, b) =>
      -compare_strings(a.created, b.created) ||
      -compare_strings(basename(a.path), basename(b.path)),
  );
}

export function retention_targets(snapshots: readonly CheckedSnapshot[], keep = RETENTION_COUNT) {
  return snapshots.slice(keep).reverse();
}

export async function apply_retention(
  root: string,
  snapshots: readonly CheckedSnapshot[],
  signal?: AbortSignal,
  admit_path?: (path: string) => string,
  keep = RETENTION_COUNT,
) {
  const targets = retention_targets(snapshots, keep);
  if (!targets.length) return;
  signal?.throwIfAborted();
  const canonical = await resolved_path(admit_path?.(root) ?? root);
  if ((await is_symlink(root)) || !(await is_directory(canonical)))
    throw new Error('backup retention root is no longer a regular directory');
  async function unchanged(snapshot: CheckedSnapshot) {
    const path = admit_path?.(snapshot.path) ?? (await resolved_path(snapshot.path));
    if (
      (await is_symlink(snapshot.path)) ||
      dirname(path) !== canonical ||
      (await snapshot_version(path, snapshot.managed != null)) !== snapshot.version
    )
      throw new Error('backup changed after verification');
    return path;
  }
  for (const target of targets) {
    for (const kept of snapshots.slice(0, keep)) await unchanged(kept);
    const path = await unchanged(target);
    signal?.throwIfAborted();
    await rm(path, { recursive: true });
  }
}
