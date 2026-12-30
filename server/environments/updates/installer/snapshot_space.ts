/** Check the actual backup filesystem before we stop the home. The writer can still run out later. */
import { lstat, mkdir, readdir, realpath, stat, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { CONNECTIONS_DIRECTORY } from '../../../connections/configuration.ts';
import { memory_backup } from '../../../memory/backup.ts';

type ReadSpace = (path: string) => Promise<{ bsize: bigint; bavail: bigint }>;
const read_real_space: ReadSpace = (path) => statfs(path, { bigint: true });

export class SnapshotSpaceShortage extends Error {
  constructor(missing: bigint) {
    const gigabytes = Math.max(0.1, Math.ceil(Number(missing) / 1e8) / 10);
    super(
      `The disk has no room for the copy of the database and for the way back. The update needs ${gigabytes} GB more, so nothing changed. Free some space, then try again.`,
    );
  }
}
/**
 * Room for the copy beside the backups, and for the way back beside the database. The way back keeps
 * the original, so it needs a second copy. `beside` is what the update copies in addition, often on
 * the same disk.
 */
export async function require_snapshot_space(
  database: string,
  destination: string,
  {
    read_space = read_real_space,
    staged = false,
    beside = [],
  }: {
    read_space?: ReadSpace;
    staged?: boolean;
    beside?: readonly string[];
  } = {},
): Promise<void> {
  await mkdir(destination, { recursive: true });
  await lstat(database);
  const kept = [
    database + '-wal',
    join(dirname(database), 'skills'),
    join(dirname(database), 'worker-settings'),
    join(dirname(database), CONNECTIONS_DIRECTORY),
  ];
  // The way back leaves the memory as it is.
  const memory = memory_backup(database).folder;
  const copy = [...(staged ? [] : [database]), ...kept, memory, ...beside],
    way_back = [database, ...kept],
    data = dirname(database);
  const [backups, home] = [
    await free_bytes(destination, read_space),
    await free_bytes(data, read_space),
  ];
  // Two volumes of a Mac can share their free space. Then both show the same number.
  const shared = backups === home || (await stat(destination)).dev === (await stat(data)).dev;
  const missing = shared
    ? [(await size_on_disk([...copy, ...way_back])) - (backups < home ? backups : home)]
    : [(await size_on_disk(copy)) - backups, (await size_on_disk(way_back)) - home];
  const most = missing.reduce((left, right) => (left > right ? left : right));
  if (most > 0n) throw new SnapshotSpaceShortage(most);
}
/** The new app copies the memory beside itself on its first start. */
export async function memory_copy_fits(
  database: string,
  copied: readonly string[],
  read_space = read_real_space,
): Promise<boolean> {
  return (
    !copied.length ||
    (await size_on_disk(copied)) <= (await free_bytes(dirname(database), read_space))
  );
}
async function free_bytes(folder: string, read_space: ReadSpace): Promise<bigint> {
  const { bsize, bavail } = await read_space(folder);
  if (bsize <= 0n) throw new Error('Cannot determine available backup space');
  return bavail * bsize;
}
async function size_on_disk(paths: readonly string[]): Promise<bigint> {
  const block = 4096n;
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
  return needed;
}
