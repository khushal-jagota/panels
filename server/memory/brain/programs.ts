import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from 'node:fs';
import { mkdir, open, readdir, rename, rm, statfs } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { createZstdDecompress } from 'node:zlib';
import { extract } from 'tar';
import {
  AccountInstallStopped,
  disk_is_full,
  download_file,
  DownloadIsTooLarge,
} from '../../conversation/snapshot/checked_download.ts';
import { applicationRootFromEnvironment } from '../../core/config.ts';
import type { MemoryFolder } from '../folder.ts';
import type { PINNED } from '../release_files.ts';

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
/** The programs of this release. They are here only after `unpack`. */
export interface ShippedPrograms extends MemoryPrograms {
  /** Null when the home has the file or the programs. */
  readonly download: ProgramsDownload | null;
  /** Refuses before a download that cannot fit. */
  check_disk(): Promise<void>;
  /** Downloads the file first if it is not here. */
  unpack(signal: AbortSignal): Promise<void>;
}
export class DiskIsFull extends Error {}
/** The file did not come. A later try can work. */
export class ProgramsDidNotCome extends Error {}
/** The file differs from the checksum of the release and is deleted. Another try waits for a person. */
export class ProgramsAreDamaged extends Error {}
/** The public file that a release names for this system. */
export interface PublicPrograms {
  readonly address: string;
  readonly sha256: string;
  readonly bytes: number;
}
export interface ProgramsDownload {
  readonly total_bytes: number;
  /** Null while no download runs. */
  readonly downloaded_bytes: number | null;
}
/** For the packed file, the unpacked programs, the first pages and the home. */
const FREE_BYTES_TO_GET = 1_000_000_000;
const UNFINISHED_FOLDER = '.unfinished';
const CONTINUE_DOWNLOAD_MS = 5 * 60_000;
/** A page asks again after each announcement, so there are 20 and not thousands. */
const ANNOUNCED_PARTS = 20;

/** Null in a checkout, and on a system without a file. */
export function shipped_programs(
  folder: MemoryFolder,
  announce: () => void = () => {},
  environment: NodeJS.ProcessEnv = process.env,
): ShippedPrograms | null {
  const app = applicationRootFromEnvironment(environment);
  // Only a package has one.
  if (!existsSync(join(app, 'manifest.json'))) return null;
  const file = public_programs_of_app(app);
  if (file === null) return null;
  const name = `${gbrain_version_of_app(app)}-${file.sha256.slice(0, 12)}`;
  const unpacked = join(folder.programs, name);
  let downloaded_bytes: number | null = null;
  const progress = (bytes: number | null) => {
    const part = (count: number | null) =>
      count === null ? null : Math.floor((count / file.bytes) * ANNOUNCED_PARTS);
    const is_news = part(bytes) !== part(downloaded_bytes);
    downloaded_bytes = bytes;
    if (is_news) announce();
  };
  return {
    ...programs_in(unpacked),
    get download() {
      return existsSync(unpacked) || (downloaded_bytes === null && has_packed(folder, file))
        ? null
        : { total_bytes: file.bytes, downloaded_bytes };
    },
    check_disk: async () => {
      if (!existsSync(unpacked)) await check_disk(folder, file);
    },
    unpack: async (signal) => {
      await mkdir(folder.programs, { recursive: true, mode: 0o700 });
      const next = join(folder.programs, UNFINISHED_FOLDER);
      await rm(next, { recursive: true, force: true });
      if (!existsSync(unpacked)) {
        try {
          await get_packed(folder, file, signal, progress);
        } finally {
          progress(null);
        }
        await unpack_new(folder, file, next, unpacked, signal);
      }
      // Only now, so that an older release still has its programs if these did not come.
      for (const other of await readdir(folder.programs))
        if (other !== name)
          await rm(join(folder.programs, other), { recursive: true, force: true });
      await forget_packed(folder, app, file);
    },
  };
}
/** The packed file that an update to the app in this folder must unpack. */
function packed_programs_of_update(folder: MemoryFolder, app: string): PublicPrograms | null {
  const file = public_programs_of_app(app);
  const present = public_programs_of_app(applicationRootFromEnvironment());
  // The update changes nothing then, also when the memory waits for a person after a damaged file.
  if (file === null || file.sha256 === present?.sha256) return null;
  const name = `${gbrain_version_of_app(app)}-${file.sha256.slice(0, 12)}`;
  return existsSync(join(folder.programs, name)) ? null : file;
}
/** The file that such an update needs and that is not here. Without it, the update waits. */
export function missing_programs_of_update(
  folder: MemoryFolder,
  app: string,
): PublicPrograms | null {
  const file = packed_programs_of_update(folder, app);
  return file === null || has_packed(folder, file) ? null : file;
}
export async function get_programs_of_update(
  folder: MemoryFolder,
  app: string,
  signal: AbortSignal,
): Promise<void> {
  const file = missing_programs_of_update(folder, app);
  if (file === null) return;
  await check_disk(folder, file);
  await get_packed(folder, file, signal);
}
/** Before the old app stops. It downloads nothing. */
export async function check_programs_of_update(folder: MemoryFolder, app: string): Promise<void> {
  const file = packed_programs_of_update(folder, app);
  if (file === null) return;
  if (!has_packed(folder, file))
    throw new ProgramsDidNotCome('The programs for the update are not here');
  await require_checksum(packed_path(folder, file), file);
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

const packed_path = (folder: MemoryFolder, { sha256 }: PublicPrograms): string =>
  join(folder.packed_programs, `${sha256}.tar.zst`);
const has_packed = (folder: MemoryFolder, file: PublicPrograms): boolean =>
  existsSync(packed_path(folder, file));

async function check_disk(folder: MemoryFolder, file: PublicPrograms): Promise<void> {
  folder.make();
  const { bavail, bsize } = await statfs(folder.root);
  if (bavail * bsize < FREE_BYTES_TO_GET - (has_packed(folder, file) ? file.bytes : 0))
    throw new DiskIsFull('The disk has too little free space for the programs of the memory');
}
/** The memory and an update can want the same file at the same time. */
const downloads = new Map<string, Promise<void>>();
/** The file gets its name only after its checksum was right and it is on the disk. */
async function get_packed(
  folder: MemoryFolder,
  file: PublicPrograms,
  signal: AbortSignal,
  progress?: (bytes: number) => void,
): Promise<void> {
  const path = packed_path(folder, file);
  while (downloads.has(path)) await downloads.get(path)!.catch(() => {});
  signal.throwIfAborted();
  if (existsSync(path)) return require_checksum(path, file);
  const download = download_packed(path, file, signal, progress);
  downloads.set(path, download);
  try {
    await download;
  } finally {
    downloads.delete(path);
  }
}
async function download_packed(
  path: string,
  file: PublicPrograms,
  signal: AbortSignal,
  progress?: (bytes: number) => void,
): Promise<void> {
  const next = `${path}.new`;
  const remove = async () => {
    for (const name of [next, `${next}.part`]) await rm(name, { force: true });
  };
  await remove();
  try {
    await download_file(file.address, next, 'sha256', file.bytes, signal, {
      progress,
      continue_ms: CONTINUE_DOWNLOAD_MS,
    });
    await require_checksum(next, file);
    await write_to_disk(next, []);
    await rename(next, path);
    await write_to_disk(dirname(path), []);
  } catch (error) {
    await remove();
    signal.throwIfAborted();
    if (error instanceof ProgramsAreDamaged) throw error;
    if (error instanceof DownloadIsTooLarge)
      throw new ProgramsAreDamaged('The download is larger than the programs', { cause: error });
    if (disk_is_full(error)) throw new DiskIsFull('The disk got full', { cause: error });
    if (error instanceof AccountInstallStopped)
      throw new ProgramsDidNotCome(error.message, { cause: error });
    throw error;
  }
}
/** Deletes a file that differs, so that nothing of it is unpacked. */
async function require_checksum(path: string, { sha256 }: PublicPrograms): Promise<void> {
  const digest = createHash('sha256');
  await pipeline(createReadStream(path), digest);
  if (digest.digest('hex') === sha256) return;
  await rm(path, { force: true });
  throw new ProgramsAreDamaged(`${path} had another checksum and is deleted`);
}
/** No program of the memory can run now. The folder gets its name last, so it is always whole. */
async function unpack_new(
  folder: MemoryFolder,
  file: PublicPrograms,
  next: string,
  destination: string,
  signal: AbortSignal,
): Promise<void> {
  await mkdir(next);
  try {
    await pipeline(
      createReadStream(packed_path(folder, file)),
      createZstdDecompress(),
      extract({ cwd: next, strict: true }),
      { signal },
    );
    await write_to_disk(next);
    await rename(next, destination);
    await write_to_disk(dirname(next), []);
  } catch (error) {
    await rm(next, { recursive: true, force: true });
    if (disk_is_full(error)) throw new DiskIsFull('The disk got full', { cause: error });
    throw error;
  }
}
/**
 * Keeps each file that an app beside this one names: the app before it, for the way back, and an
 * update that waits. If one of them cannot be read, all files stay.
 */
async function forget_packed(
  folder: MemoryFolder,
  app: string,
  own: PublicPrograms,
): Promise<void> {
  try {
    const beside = dirname(realpathSync(app));
    const named = readdirSync(beside).map((name) => public_programs_of_app(join(beside, name)));
    const kept = new Set(
      [own, ...named].flatMap((file) => (file ? [packed_path(folder, file)] : [])),
    );
    for (const name of existsSync(folder.packed_programs)
      ? readdirSync(folder.packed_programs)
      : []) {
      const path = join(folder.packed_programs, name);
      // An update can get its file now.
      if (!kept.has(path.replace(/\.new(?:\.part)?$/, ''))) await rm(path, { force: true });
    }
  } catch (error) {
    console.error('The older packed programs of the memory stay', error);
  }
}
/** After a power loss, a file can otherwise have its name but not its content. */
async function write_to_disk(folder: string, given?: readonly string[]): Promise<void> {
  const files =
    given ??
    (await readdir(folder, { recursive: true, withFileTypes: true })).map((file) =>
      join(file.parentPath, file.name),
    );
  for (const path of [...files, folder]) {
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
const release_of_app = (app: string): string => join(app, 'server/memory/release.json');
/** Null for an app without the memory. */
export function gbrain_version_of_app(app: string): string | null {
  const release = release_of_app(app);
  return existsSync(release) ? gbrain_version_in(release) : null;
}
/** Null for an app without the memory, one that holds its programs itself, and another system. */
export function public_programs_of_app(app: string): PublicPrograms | null {
  const release = release_of_app(app);
  // Unlike `existsSync`, this throws when the system gives no answer.
  if (!statSync(release, { throwIfNoEntry: false })) return null;
  const { programs } = JSON.parse(readFileSync(release, 'utf8')) as Partial<typeof PINNED>;
  const file = programs?.files[`${process.platform}-${process.arch}`];
  return programs && file
    ? { address: `${programs.address}/${file.name}`, sha256: file.sha256, bytes: file.bytes }
    : null;
}
const gbrain_version_in = (release: string | URL): string =>
  (JSON.parse(readFileSync(release, 'utf8')) as { gbrain: { version: string } }).gbrain.version;
