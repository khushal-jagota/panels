/** Only release directories created by install_bundled participate in retirement.
 * A launch holds the exact release from path selection through the last child close. */
import { basename, dirname, join, resolve } from 'node:path';
import { lstat, readFile, readlink, readdir, rm, writeFile } from 'node:fs/promises';

import { is_in_account_folder } from './account_folder.ts';

/** By program and release, because the folder above them can get a new name during a hold. */
const releases = new Map<string, { users: number; retired: boolean }>();
const release_name = /^release-[a-zA-Z0-9]{6}$/;
const retiring = new Map<string, Promise<void>>();
const key_of = (prefix: string) => join(basename(dirname(prefix)), basename(prefix));

async function remove_old(prefix: string) {
  const root = dirname(prefix);
  const current = resolve(root, await readlink(join(root, 'current')));
  if (current === prefix || dirname(current) !== root || !release_name.test(basename(current)))
    return;
  if (!(await lstat(join(prefix, 'source'))).isFile()) return;
  const held = releases.get(key_of(prefix));
  if (held) {
    held.retired = true;
    return;
  }
  await rm(prefix, { recursive: true, force: true });
}
function retire(prefix: string) {
  const task = retiring.get(prefix);
  if (task) return task;
  const cleanup = remove_old(prefix)
    .catch(() => {
      console.warn('Could not remove a previous backend release.');
    })
    .finally(() => retiring.delete(prefix));
  retiring.set(prefix, cleanup);
  return cleanup;
}

export function retain_release(executable: string): () => void {
  const prefix = dirname(dirname(executable));
  if (!release_name.test(basename(prefix)) || !is_in_account_folder(prefix, 'backends'))
    return () => {};
  const key = key_of(prefix);
  const held = releases.get(key) ?? { users: 0, retired: false };
  held.users++;
  releases.set(key, held);
  return () => {
    if (--held.users) return;
    releases.delete(key);
    if (held.retired) {
      // The final close can coincide with the scan that marked this release.
      const scan = retiring.get(prefix);
      if (scan) void scan.then(() => retire(prefix));
      else void retire(prefix);
    }
  };
}

/** In a folder that an install still fills: the process that fills it. */
const RUN_MARK = '.installing';
/** Longer than any run, for the instant between a new folder and its mark. */
const UNMARKED_RUN_MS = 60 * 60 * 1000;
const filling = new Set<string>();

/** Marks a new folder as in use by this process until the returned call. */
export async function begin_run(folder: string): Promise<() => Promise<void>> {
  filling.add(folder);
  try {
    await writeFile(join(folder, RUN_MARK), String(process.pid));
  } catch (error) {
    filling.delete(folder);
    await rm(folder, { recursive: true, force: true });
    throw error;
  }
  return async () => {
    await rm(join(folder, RUN_MARK), { force: true });
    filling.delete(folder);
  };
}
/** Unsure means alive: a folder kept too long costs less than one taken from a running install. */
async function run_is_alive(folder: string): Promise<boolean> {
  if (filling.has(folder)) return true;
  const pid = await readFile(join(folder, RUN_MARK), 'utf8').then(Number, () => null);
  if (pid === null) return Date.now() - (await lstat(folder)).birthtimeMs < UNMARKED_RUN_MS;
  if (pid === process.pid || !Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
/** Removes what installs left behind when their process was killed. */
export async function remove_dead_runs(root: string, name = release_name): Promise<void> {
  const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const folder = join(root, entry.name);
    if (!entry.isDirectory() || !name.test(entry.name)) continue;
    // A finished copy names its source. Only `retire` removes those.
    if (await lstat(join(folder, 'source')).catch(() => null)) continue;
    // One folder that cannot go must not stop the others, or the install that comes next.
    try {
      if (await run_is_alive(folder)) continue;
      await rm(folder, { recursive: true, force: true });
      await rm(join(root, '.' + entry.name), { force: true });
    } catch (error) {
      console.warn(
        `Could not remove ${entry.name}, which an unfinished agent install left.`,
        error,
      );
    }
  }
}

/** Run after publication under the update lock. Also catches releases from older builds. */
export async function prune_releases(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries)
    if (entry.isDirectory() && release_name.test(entry.name)) await retire(join(root, entry.name));
}
