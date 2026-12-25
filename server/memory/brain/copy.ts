import { closeSync, existsSync, fsyncSync, openSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { exchange_names } from '../../core/locks/flock.ts';
import { acquireLock } from '../../core/locks/index.ts';
import { ChildProcesses } from '../../lifecycle/owned_processes.ts';
import type { MemoryFolder } from '../folder.ts';
import {
  COPY_LIMIT_SECONDS,
  COPY_LOCK_LIMIT_SECONDS,
  COPY_RETRY_WAIT_SECONDS,
} from './configuration.ts';
import { MemoryPostgres } from './postgres.ts';
import { memory_programs } from './programs.ts';

/** GBrain ties these to one folder on one machine, so they are false in a copy. */
export const OWNER_MARKS: ReadonlySet<string> = new Set(['.gbrain-owner.json', '.gbrain-managed']);
/** `gbrain sources writer deactivate` refuses a database with a row in one of these states. */
const UNFINISHED = new Set(['queued', 'deferred', 'running', 'recovering']);
const TABLES_OF_WORK = [
  'persistence_requests',
  'persistence_effects',
  'persistence_topology_changes',
];

type CopySource = Pick<MemoryPostgres, 'dump' | 'rows_in_dump'>;
const wait = (seconds: number) => new Promise((resolve) => setTimeout(resolve, seconds * 1000));

/** One lock for each process that writes or reads the copy. A process that ends frees it. */
export async function with_copy_lock<Result>(
  folder: MemoryFolder,
  work: () => Promise<Result>,
): Promise<Result> {
  const limit = performance.now() + COPY_LOCK_LIMIT_SECONDS * 1000;
  let lock = acquireLock(folder.copy_lock);
  while (lock === null) {
    if (performance.now() > limit) throw new Error('Another copy of the memory does not end');
    await wait(COPY_RETRY_WAIT_SECONDS);
    lock = acquireLock(folder.copy_lock);
  }
  try {
    return await work();
  } finally {
    lock.close();
  }
}

/** `gbrain backup create` refuses on Postgres. GBrain names pg_dump and the page files. */
async function write_files(folder: MemoryFolder, postgres: CopySource, next: string) {
  await rm(next, { recursive: true, force: true });
  await mkdir(next, { recursive: true, mode: 0o700 });
  await postgres.dump(join(next, 'database.dump'));
  await cp(folder.pages, join(next, 'pages'), {
    recursive: true,
    preserveTimestamps: true,
    filter: (path) => !OWNER_MARKS.has(relative(folder.pages, path)),
  });
  await cp(folder.choices_file, join(next, 'choices.json'));
  await writeFile(
    join(next, 'version.json'),
    JSON.stringify({
      gbrain_version: folder.read_state()?.gbrain_version ?? null,
      copied_at: new Date().toISOString(),
    }) + '\n',
  );
}
/** The old copy is whole at `destination` until the new one is. */
async function replace(next: string, destination: string): Promise<void> {
  if (existsSync(destination)) {
    exchange_names(next, destination);
    await rm(next, { recursive: true, force: true });
  } else await rename(next, destination);
  const parent = openSync(dirname(destination), 'r');
  try {
    fsyncSync(parent);
  } finally {
    closeSync(parent);
  }
}

/** The state before a new GBrain changes the database. It can hold unfinished work: it only goes back in place. */
export async function write_copy_before_update(
  folder: MemoryFolder,
  postgres: CopySource,
): Promise<void> {
  const next = `${folder.copy_before_update}.new`;
  await write_files(folder, postgres, next);
  await replace(next, folder.copy_before_update);
}

async function unfinished_work(postgres: CopySource, dump: string): Promise<string | null> {
  for (const table of TABLES_OF_WORK)
    for (const row of await postgres.rows_in_dump(dump, table)) {
      if (row.state === undefined || row.recovery === undefined)
        throw new Error(`GBrain changed its table ${table}, so no copy can be checked`);
      if (UNFINISHED.has(row.state) || row.recovery !== '\\N') return `${table}: ${row.state}`;
    }
  return null;
}
async function page_files(folder: MemoryFolder): Promise<string> {
  const files = [];
  for (const entry of await readdir(folder.pages, { recursive: true, withFileTypes: true })) {
    if (entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    const { ino, size, mtimeMs } = await lstat(path);
    files.push([path, ino, size, mtimeMs].join(' '));
  }
  return files.sort().join('\n');
}
/**
 * GBrain takes over only a database without unfinished work, and the dump and the pages are read one
 * after the other. So a copy that caught a save is made again.
 */
async function write_loadable_copy(folder: MemoryFolder, postgres: CopySource): Promise<void> {
  const next = `${folder.copy}.new`;
  const limit = performance.now() + COPY_LIMIT_SECONDS * 1000;
  for (;;) {
    let caught: string | null;
    try {
      const pages = await page_files(folder);
      await write_files(folder, postgres, next);
      caught =
        (await unfinished_work(postgres, join(next, 'database.dump'))) ??
        ((await page_files(folder)) === pages ? null : 'a page changed');
    } catch (error) {
      // A save writes each page to a temporary file first.
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) throw error;
      caught = error.message;
    }
    if (caught === null) return replace(next, folder.copy);
    if (performance.now() > limit) {
      await rm(next, { recursive: true, force: true });
      throw new Error(`GBrain did not finish its work in time for a copy (${caught})`);
    }
    await wait(COPY_RETRY_WAIT_SECONDS);
  }
}
/** The old copy stays when this fails, and the page tells the person until the next good copy. */
export async function renew_copy(folder: MemoryFolder, postgres: CopySource): Promise<void> {
  try {
    await with_copy_lock(folder, () => write_loadable_copy(folder, postgres));
    await rm(folder.copy_failed_mark, { force: true });
  } catch (error) {
    await writeFile(folder.copy_failed_mark, '');
    throw error;
  }
}

/** For `memory_backup`, which is another process. While the memory is off, the last copy stays. */
export async function copy_running_brain(folder: MemoryFolder): Promise<void> {
  const state = folder.read_state();
  const port = MemoryPostgres.running_port(folder);
  const programs = memory_programs();
  // A database that is not whole yet has its good state in the copy from which it is made.
  const whole =
    state !== null &&
    state.gbrain_version !== null &&
    !state.database_is_changing &&
    !existsSync(folder.load_copy_mark);
  if (!whole || port === null || programs === null) return;
  await renew_copy(
    folder,
    new MemoryPostgres(
      folder,
      programs,
      new ChildProcesses(),
      state.database_password,
      undefined,
      port,
    ),
  );
}
