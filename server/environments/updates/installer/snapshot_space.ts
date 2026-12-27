/** Check the actual backup filesystem before we stop the home. The writer can still run out later. */
import { lstat, mkdir, readdir, realpath, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONNECTIONS_DIRECTORY } from '../../../connections/configuration.ts';
import { memory_backup } from '../../../memory/backup.ts';

type ReadSpace = (path: string) => Promise<{ bsize: bigint; bavail: bigint }>;
const read_real_space: ReadSpace = (path) => statfs(path, { bigint: true });

export class SnapshotSpaceShortage extends Error {}
/** `beside` is what the update copies in addition, often on the same disk. */
export async function require_snapshot_space(
  database: string,
  destination: string,
  {
    read_space = read_real_space,
    reserve_for_install = false,
    staged = false,
    beside = [],
  }: {
    read_space?: ReadSpace;
    reserve_for_install?: boolean;
    staged?: boolean;
    beside?: readonly string[];
  } = {},
): Promise<void> {
  await mkdir(destination, { recursive: true });
  await lstat(database);
  const paths = [
    ...(staged ? [] : [database]),
    database + '-wal',
    join(dirname(database), 'skills'),
    join(dirname(database), 'worker-settings'),
    join(dirname(database), CONNECTIONS_DIRECTORY),
    memory_backup(database).folder,
    ...beside,
  ];
  // A speculative copy must leave space for the actual update.
  if (!(await fits(paths, destination, read_space, reserve_for_install ? 2n : 1n)))
    throw new SnapshotSpaceShortage(
      'The required snapshot cannot fit in the backup directory. The home is still running.',
    );
}
/** The new app copies the memory beside itself on its first start. */
export async function memory_copy_fits(
  database: string,
  copied: readonly string[],
  read_space = read_real_space,
): Promise<boolean> {
  return !copied.length || fits(copied, dirname(database), read_space, 1n);
}
async function fits(
  paths: readonly string[],
  destination: string,
  read_space: ReadSpace,
  times: bigint,
): Promise<boolean> {
  const { bsize: block, bavail } = await read_space(destination);
  if (block <= 0n) throw new Error('Cannot determine available backup space');
  let needed = 3n * block;
  // The home still runs, so a file can go away meanwhile.
  const unless_gone = (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  };
  const add_entry = async (path: string): Promise<void> => {
    const entry = await lstat(path, { bigint: true });
    needed += (1n + entry.size / block) * block;
    if (entry.isDirectory()) {
      for (const name of await readdir(path)) await add_entry(join(path, name)).catch(unless_gone);
    }
  };
  for (const path of paths) await realpath(path).then(add_entry).catch(unless_gone);
  return bavail * block >= times * needed;
}
