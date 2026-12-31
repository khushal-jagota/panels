import { closeSync, existsSync, fsyncSync, openSync } from 'node:fs';
import { cp, lstat, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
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
import { unpacked_programs } from './programs.ts';

/** GBrain ties these to one folder on one machine, so they are false in a copy. */
export const OWNER_MARKS: ReadonlySet<string> = new Set(['.gbrain-owner.json', '.gbrain-managed']);
/** `gbrain sources writer deactivate` refuses a database with a row in one of these states. */
const UNFINISHED = new Set(['queued', 'deferred', 'running', 'recovering']);
const TABLES_OF_WORK = [
  'persistence_requests',
  'persistence_effects',
  'persistence_topology_changes',
];

type CopySource = Pick<MemoryPostgres, 'dump' | 'read_rows'>;
/** Each file and folder of the pages, with what changes when it is written. */
type PageFiles = Map<string, string>;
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

async function page_files({ pages }: MemoryFolder): Promise<PageFiles> {
  const files: PageFiles = new Map();
  for (const entry of await readdir(pages, { recursive: true, withFileTypes: true })) {
    const path = join(entry.parentPath, entry.name);
    const name = relative(pages, path);
    if (OWNER_MARKS.has(name)) continue;
    const { ino, size, mtimeMs } = await lstat(path);
    files.set(name, entry.isDirectory() ? 'folder' : [ino, size, mtimeMs].join(' '));
  }
  return files;
}
const are_equal = (one: PageFiles, other: PageFiles) =>
  one.size === other.size && [...one].every(([name, state]) => other.get(name) === state);
/** Copies only what differs from `copied`, so that each new try is short. */
async function copy_pages(folder: MemoryFolder, next: string, copied: PageFiles): Promise<void> {
  const files = await page_files(folder);
  const target = join(next, 'pages');
  await mkdir(target, { recursive: true });
  for (const name of copied.keys())
    if (!files.has(name)) {
      await rm(join(target, name), { recursive: true, force: true });
      copied.delete(name);
    }
  for (const [name, state] of files) {
    if (copied.get(name) === state) continue;
    copied.set(name, 'not whole');
    if (state === 'folder') await mkdir(join(target, name), { recursive: true });
    else await cp(join(folder.pages, name), join(target, name), { preserveTimestamps: true });
    copied.set(name, state);
  }
}
/** An agent can be at work in the pages, and then nobody looked at its changes yet. */
async function copy_pages_before_agent({ pages_before_agent: file }: MemoryFolder, next: string) {
  if (existsSync(file)) await cp(file, join(next, basename(file)));
}
async function write_facts(folder: MemoryFolder, next: string, copied_at: Date): Promise<void> {
  if (existsSync(folder.files))
    await cp(folder.files, join(next, 'files'), {
      recursive: true,
      filter: async (path) =>
        (await lstat(path)).isDirectory() ||
        /^[a-f0-9]{64}\.(?:png|jpe?g|gif|webp|hei[cf]|avif|pdf|docx|xlsx|pptx|webm|m4a|ogg|wav)$/.test(
          basename(path),
        ),
    });
  await cp(folder.choices_file, join(next, 'choices.json'));
  if (existsSync(folder.mac_sources_file))
    await cp(folder.mac_sources_file, join(next, 'mac-sources.json'));
  await writeFile(
    join(next, 'version.json'),
    JSON.stringify({
      gbrain_version: folder.read_state()?.gbrain_version ?? null,
      copied_at: copied_at.toISOString(),
    }) + '\n',
  );
}
/** The old copy is whole at `destination` until `write` made the new one. */
async function write_new(
  destination: string,
  write: (next: string) => Promise<void>,
): Promise<void> {
  const next = `${destination}.new`;
  try {
    await rm(next, { recursive: true, force: true });
    await mkdir(next, { recursive: true, mode: 0o700 });
    await write(next);
    await replace(next, destination);
  } catch (error) {
    // It can have filled the disk of the whole home.
    await rm(next, { recursive: true, force: true });
    throw error;
  }
}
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
  await write_copy_as_it_is(folder, postgres, folder.copy_before_update, async (next) => {
    if (existsSync(folder.clones))
      await cp(folder.clones, join(next, 'clones'), { recursive: true, preserveTimestamps: true });
  });
}
/**
 * The notes that a newer release saved, before an older copy takes their place. Each one stays.
 * GBrain can read the files of its mailboxes again, so they are not in it.
 */
export function write_copy_before_going_back(
  folder: MemoryFolder,
  postgres: CopySource,
): Promise<void> {
  const time = new Date().toISOString().replaceAll(':', '-');
  return write_copy_as_it_is(folder, postgres, `${folder.copy_before_going_back}-${time}`);
}
function write_copy_as_it_is(
  folder: MemoryFolder,
  postgres: CopySource,
  destination: string,
  add_more?: (next: string) => Promise<void>,
): Promise<void> {
  return write_new(destination, async (next) => {
    const copied_at = new Date();
    await copy_pages_before_agent(folder, next);
    await postgres.dump(join(next, 'database.dump'));
    await copy_pages_before_agent(folder, next);
    await copy_pages(folder, next, new Map());
    await add_more?.(next);
    await write_facts(folder, next, copied_at);
  });
}

async function unfinished_work(postgres: CopySource, dump: string): Promise<string | null> {
  let found: string | null = null;
  let is_known = true;
  for (const table of TABLES_OF_WORK) {
    await postgres.read_rows(dump, table, ({ state, recovery }) => {
      if (state === undefined || recovery === undefined) is_known = false;
      else if (UNFINISHED.has(state) || recovery !== '\\N') found ??= `${table}: ${state}`;
    });
    if (!is_known) throw new Error(`GBrain changed its table ${table}, so no copy can be checked`);
  }
  return found;
}
/**
 * `gbrain backup create` refuses on Postgres. GBrain names pg_dump and the page files, from a moment
 * without unfinished work. Only the moment that the dump holds must be quiet, so saves can go on
 * while the rest is written. Gives the reason why the copy cannot load, or null.
 */
async function try_copy(
  folder: MemoryFolder,
  postgres: CopySource,
  next: string,
  copied: PageFiles,
): Promise<string | null> {
  const dump = join(next, 'database.dump');
  let same_pages: Promise<boolean> | null = null;
  try {
    await copy_pages(folder, next, copied);
    await postgres.dump(dump, (stop) => {
      same_pages = page_files(folder).then(
        (files) => are_equal(files, copied),
        () => false,
      );
      void same_pages.then((same) => same || stop());
    });
    // Nothing takes a picture away, so the folder now has each one that the dump names.
    await cp(folder.files, join(next, 'files'), { recursive: true, preserveTimestamps: true });
  } catch (error) {
    if (same_pages !== null && !(await same_pages)) return 'a page changed';
    // A save writes each page to a temporary file first.
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return error.message;
    throw error;
  }
  if (!(await same_pages)) return 'a page changed';
  return unfinished_work(postgres, dump);
}
async function write_loadable_copy(
  folder: MemoryFolder,
  postgres: CopySource,
  next: string,
): Promise<void> {
  const limit = performance.now() + COPY_LIMIT_SECONDS * 1000;
  const copied: PageFiles = new Map();
  for (;;) {
    // The learning did later work after this moment, so a restore must do it again.
    const copied_at = new Date();
    await rm(join(next, basename(folder.pages_before_agent)), { force: true });
    await copy_pages_before_agent(folder, next);
    const caught = await try_copy(folder, postgres, next, copied);
    if (caught === null) {
      await copy_pages_before_agent(folder, next);
      return write_facts(folder, next, copied_at);
    }
    if (performance.now() > limit)
      throw new Error(`GBrain did not finish its work in time for a copy (${caught})`);
    await wait(COPY_RETRY_WAIT_SECONDS);
  }
}
/** The old copy stays when this fails, and the page tells the person until the next good copy. */
export async function renew_copy(folder: MemoryFolder, postgres: CopySource): Promise<void> {
  try {
    await with_copy_lock(folder, () =>
      write_new(folder.copy, (next) => write_loadable_copy(folder, postgres, next)),
    );
    await rm(folder.copy_failed_mark, { force: true });
  } catch (error) {
    await writeFile(folder.copy_failed_mark, '');
    throw error;
  }
}

/** For `memory_backup`, which is another process. While the memory is off, the last copy stays. */
export async function copy_running_brain(folder: MemoryFolder): Promise<void> {
  const state = folder.read_state();
  const port = await MemoryPostgres.running_port(folder);
  const programs = unpacked_programs(folder);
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
