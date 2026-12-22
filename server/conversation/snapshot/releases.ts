/** Only release directories created by install_bundled participate in retirement.
 * A launch holds the exact release from path selection through the last child close. */
import { basename, dirname, join, resolve } from 'node:path';
import { lstat, readlink, readdir, rm } from 'node:fs/promises';

const releases = new Map<string, { users: number; retired: boolean }>();
const release_name = /^release-[a-zA-Z0-9]{6}$/;
const retiring = new Map<string, Promise<void>>();

async function remove_old(prefix: string) {
  const root = dirname(prefix);
  const current = resolve(root, await readlink(join(root, 'current')));
  if (current === prefix || dirname(current) !== root || !release_name.test(basename(current)))
    return;
  if (!(await lstat(join(prefix, 'source'))).isFile()) return;
  const held = releases.get(prefix);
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
  if (!release_name.test(basename(prefix)) || !prefix.includes('/share/panels/backends/'))
    return () => {};
  const held = releases.get(prefix) ?? { users: 0, retired: false };
  held.users++;
  releases.set(prefix, held);
  return () => {
    if (--held.users) return;
    releases.delete(prefix);
    if (held.retired) {
      // The final close can coincide with the scan that marked this release.
      const scan = retiring.get(prefix);
      if (scan) void scan.then(() => retire(prefix));
      else void retire(prefix);
    }
  };
}

/** Run after publication under the update lock. Also catches releases from older builds. */
export async function prune_releases(root: string) {
  const entries = await readdir(root, { withFileTypes: true });
  for (const entry of entries)
    if (entry.isDirectory() && release_name.test(entry.name)) await retire(join(root, entry.name));
}
