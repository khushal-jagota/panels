import { createHash } from 'node:crypto';
import { createReadStream, existsSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, open, readdir, rename, rm, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { extract } from 'tar';
import { applicationRootFromEnvironment } from '../../core/config.ts';
import type { MemoryFolder } from '../folder.ts';

export interface MemoryPrograms {
  readonly gbrain: string;
  /** The skills of GBrain at the same version. */
  readonly skills: string;
  postgres(
    name:
      | 'initdb'
      | 'postgres'
      | 'pg_ctl'
      | 'pg_isready'
      | 'createdb'
      | 'dropdb'
      | 'pg_dump'
      | 'pg_restore',
  ): string;
}
/** The programs of this release. They are there only after `unpack`. */
export interface ShippedPrograms extends MemoryPrograms {
  unpack(signal: AbortSignal): Promise<void>;
}
export class DiskIsFull extends Error {}
/** One packed file and its checksum. `../release_programs.ts` puts them in the release. */
export const PACKED_PROGRAMS = 'memory_programs/programs.tar.zst';
export const PACKED_PROGRAMS_CHECKSUM = `${PACKED_PROGRAMS}.sha256`;
/** The programs take less than half of it. The rest is for the first pages and for the home. */
const FREE_BYTES_TO_UNPACK = 1_000_000_000;
const UNFINISHED_FOLDER = '.unfinished';

/** Null in a checkout, and in a package without the programs. */
export function shipped_programs(
  folder: MemoryFolder,
  environment: NodeJS.ProcessEnv = process.env,
): ShippedPrograms | null {
  const app = applicationRootFromEnvironment(environment);
  const packed = join(app, PACKED_PROGRAMS);
  if (!existsSync(packed)) return null;
  const sha256 = readFileSync(join(app, PACKED_PROGRAMS_CHECKSUM), 'utf8').trim();
  const name = `${shipped_gbrain_version()}-${sha256.slice(0, 12)}`;
  return {
    ...programs_in(join(folder.programs, name)),
    unpack: (signal) => unpack(packed, sha256, folder.programs, name, signal),
  };
}
/**
 * The programs with which the memory runs, for the backup. It is another process, and during an
 * update it is already the new release. Null when the memory never ran here.
 */
export function unpacked_programs({ programs }: MemoryFolder): MemoryPrograms | null {
  const names = existsSync(programs) ? readdirSync(programs) : [];
  const name = names.find((name) => name !== UNFINISHED_FOLDER);
  return name === undefined ? null : programs_in(join(programs, name));
}
const programs_in = (root: string): MemoryPrograms => ({
  gbrain: join(root, 'gbrain/gbrain'),
  skills: join(root, 'gbrain/skills'),
  postgres: (name) => join(root, 'postgres/bin', name),
});

/** No program of the memory can run now. The folder gets its name last, so it is always whole. */
async function unpack(
  packed: string,
  sha256: string,
  programs: string,
  name: string,
  signal: AbortSignal,
): Promise<void> {
  await mkdir(programs, { recursive: true, mode: 0o700 });
  const next = join(programs, UNFINISHED_FOLDER);
  await rm(next, { recursive: true, force: true });
  if (!existsSync(join(programs, name)))
    await unpack_new(packed, sha256, next, join(programs, name), signal);
  // Only now, so that an older release still has its programs if the disk had no room for these.
  for (const other of await readdir(programs))
    if (other !== name) await rm(join(programs, other), { recursive: true, force: true });
}
async function unpack_new(
  packed: string,
  sha256: string,
  next: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  const programs = dirname(next);
  const { bavail, bsize } = await statfs(programs);
  if (bavail * bsize < FREE_BYTES_TO_UNPACK)
    throw new DiskIsFull('The disk has too little free space for the programs of the memory');
  await mkdir(next);
  try {
    const digest = createHash('sha256');
    await pipeline(
      createReadStream(packed),
      async function* (bytes: AsyncIterable<Buffer>) {
        for await (const part of bytes) {
          digest.update(part);
          yield part;
        }
      },
      createZstdDecompress(),
      extract({ cwd: next, strict: true }),
      { signal },
    );
    if (digest.digest('hex') !== sha256)
      throw new Error('The packed programs of the memory have another checksum');
    await write_to_disk(next);
    await rename(next, destination);
    await write_to_disk(programs, false);
  } catch (error) {
    await rm(next, { recursive: true, force: true });
    if (error instanceof Error && 'code' in error && /^(ENOSPC|EDQUOT)$/.test(String(error.code)))
      throw new DiskIsFull('The disk got full', { cause: error });
    throw error;
  }
}
/** After a power loss, a file can otherwise have its name but not its content. */
async function write_to_disk(folder: string, with_files = true): Promise<void> {
  const files = with_files ? await readdir(folder, { recursive: true, withFileTypes: true }) : [];
  for (const path of [...files.map((file) => join(file.parentPath, file.name)), folder]) {
    const handle = await open(path, 'r');
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  }
}

export const shipped_gbrain_version = (): string =>
  gbrain_version_in(new URL('../release.json', import.meta.url));
/** Null for an app without the memory. */
export function gbrain_version_of_app(app: string): string | null {
  const release = join(app, 'server/memory/release.json');
  return existsSync(release) ? gbrain_version_in(release) : null;
}
const gbrain_version_in = (release: string | URL): string =>
  (JSON.parse(readFileSync(release, 'utf8')) as { gbrain: { version: string } }).gbrain.version;
