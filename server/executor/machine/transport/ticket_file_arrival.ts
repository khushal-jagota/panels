/**
 * The files of a Ticket that moved to this machine. The home's copy is the true one. It is built
 * and checked beside the Ticket's own folders, and takes their place only when it is complete.
 * What this machine held before, and the home does not have, stays in `earlier-files/`.
 */
import {
  constants,
  copyFile,
  lstat,
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  statfs,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import { ARTIFACTS_DIRECTORY, served_ticket_link } from '../../../files/logic/ticket_folder.ts';
import { CHECKOUT_RECORD } from '../../../ticket_workspaces/filesystem/checkout_record.ts';
import type { FileManifest } from '../../wire.generated.ts';
import { TICKET_FILES_FREE_BYTES } from '../configuration.ts';
import { contained_path, error_code } from '../file_metadata.ts';
import type { FilesService } from '../files.ts';
import type { MachineFileTransport } from './files.ts';

const FOLDERS = [ARTIFACTS_DIRECTORY, LOGS_DIRECTORY];
const ARRIVING = '.arriving-files';
export const EARLIER_FILES = 'earlier-files';
/** The words for the new Worker and the person, until a Worker has them. */
const NOTICE = '.arrival-notice';

export interface TicketFileArrival {
  readonly ticket_id: string;
  readonly folder: string;
  readonly files: Pick<FilesService, 'file_digest'>;
  readonly transfer: Pick<MachineFileTransport, 'list_ticket_files' | 'download_ticket_file'>;
  readonly signal: AbortSignal;
}
interface MissingFile {
  readonly relative_path: string;
  readonly reason: string;
}

const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
/** This machine's file system does not take the name. Another try cannot change that. */
const name_refused = (error: unknown) =>
  ['ENAMETOOLONG', 'EILSEQ', 'EINVAL', 'ENOTDIR', 'EISDIR', 'EEXIST'].includes(
    error_code(error) ?? '',
  );
async function entry(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
/** Each regular file below `folder`, as a path relative to `root`. */
async function regular_files(root: string, folder: string): Promise<string[]> {
  const found: string[] = [];
  const folders = [folder];
  while (folders.length) {
    const current = folders.pop()!;
    for (const item of await readdir(join(root, current), { withFileTypes: true })) {
      const relative_path = `${current}/${item.name}`;
      if (item.isDirectory()) folders.push(relative_path);
      else if (item.isFile()) found.push(relative_path);
    }
  }
  return found;
}
/** Removes the folders that hold nothing. True when `path` itself went. */
async function remove_empty_folders(path: string): Promise<boolean> {
  let empty = true;
  for (const item of await readdir(path, { withFileTypes: true }))
    if (!item.isDirectory() || !(await remove_empty_folders(join(path, item.name)))) empty = false;
  if (empty) await rmdir(path);
  return empty;
}
async function free_bytes(folder: string): Promise<number> {
  const disk = await statfs(folder);
  return disk.bavail * disk.bsize - TICKET_FILES_FREE_BYTES;
}

async function holds(
  { files }: TicketFileArrival,
  path: string,
  manifest: FileManifest,
): Promise<boolean> {
  const info = await entry(path);
  if (!info?.isFile() || Number(info.size) !== manifest.byte_count) return false;
  return (await files.file_digest(path))[0] === manifest.sha256;
}
/** Puts one checked file into the arriving folder. A string says why it can never be there. */
async function place(
  arrival: TicketFileArrival,
  manifest: FileManifest,
  placed: Set<string>,
): Promise<string | null> {
  const { folder, transfer, signal } = arrival;
  const refused = 'this machine does not accept its name';
  let target: string;
  let current: Awaited<ReturnType<typeof entry>>;
  try {
    target = contained_path(join(folder, ARRIVING), manifest.relative_path);
    await mkdir(dirname(target), { recursive: true });
    current = await entry(target);
  } catch (error) {
    if (error_code(error) === undefined || name_refused(error)) return refused;
    throw error;
  }
  const identity = (info: { dev: bigint; ino: bigint }) => `${info.dev}:${info.ino}`;
  // Some file systems do not tell "A.txt" from "a.txt". The first one keeps the place.
  if (current && placed.has(identity(current))) return refused;
  if (current?.isDirectory()) return refused;
  if (!current || !(await holds(arrival, target, manifest))) {
    const free = await free_bytes(folder);
    if (free < 0) throw new Error('this machine has less than 1 GB of free disk space');
    if (free < manifest.byte_count)
      return `it is too large for the free disk space (${manifest.byte_count} bytes)`;
    const part = join(folder, ARRIVING, '.part');
    await rm(part, { force: true });
    const local = join(folder, manifest.relative_path);
    if (await holds(arrival, local, manifest).catch(() => false))
      await copyFile(local, part, constants.COPYFILE_FICLONE);
    if (!(await holds(arrival, part, manifest))) {
      await rm(part, { force: true });
      await transfer.download_ticket_file(manifest, part, signal);
    }
    await rename(part, target);
  }
  placed.add(identity(await lstat(target, { bigint: true })));
  return null;
}

/** Takes away what this machine held before. A file that the home also has is not kept twice. */
async function set_aside(
  arrival: TicketFileArrival,
  manifests: ReadonlyMap<string, FileManifest>,
): Promise<void> {
  const { folder } = arrival;
  const earlier = join(folder, EARLIER_FILES);
  const root = join(earlier, new Date().toISOString().replace(/[:.]/g, '-'));
  await mkdir(root, { recursive: true });
  for (const name of FOLDERS) {
    const own = join(folder, name);
    const arriving = join(folder, ARRIVING, name);
    await mkdir(arriving, { recursive: true });
    if (await entry(own)) await rename(own, join(root, name));
    await rename(arriving, own);
  }
  // Every date, because a process that ended early can leave an older one unchecked.
  for (const path of await regular_files(folder, EARLIER_FILES)) {
    const relative_path = path.split('/').slice(2).join('/');
    const manifest = manifests.get(relative_path);
    const same =
      relative_path === CHECKOUT_RECORD ||
      (manifest !== undefined &&
        (await holds(arrival, join(folder, path), manifest).catch(() => false)));
    if (same) await unlink(join(folder, path));
  }
  await remove_empty_folders(earlier);
}

function notice(
  { ticket_id, folder }: TicketFileArrival,
  earlier: boolean,
  missing: readonly MissingFile[],
): string {
  const lines: string[] = [];
  if (earlier)
    lines.push(
      `This Ticket ran on this machine before. Its artifacts and logs are now the home's copy. ` +
        `The earlier files of this machine that differ from it are in ${join(folder, EARLIER_FILES)}. ` +
        'They are not sent to the home. Copy a file to the artifacts folder only if the work needs it.',
    );
  for (const { relative_path, reason } of missing)
    lines.push(
      `The file "${relative_path}" did not come to this machine, because ${reason}. ` +
        'The home still has it' +
        (relative_path.startsWith(`${ARTIFACTS_DIRECTORY}/`)
          ? ` at ${served_ticket_link(ticket_id, relative_path.slice(ARTIFACTS_DIRECTORY.length + 1))}. `
          : '. ') +
        'If the work needs it, add a smaller copy, or a copy with a simple name, to the Ticket.',
    );
  return lines.join('\n\n');
}

/**
 * Returns the files that this machine now holds, by the names that it gives them. A failure
 * leaves the Ticket's folders as they were, and the next try keeps each file that arrived.
 */
export async function bring_ticket_files(arrival: TicketFileArrival): Promise<FileManifest[]> {
  const { ticket_id, folder, transfer, signal } = arrival;
  const arriving = join(folder, ARRIVING);
  await mkdir(arriving, { recursive: true });
  const manifests = new Map(
    (await transfer.list_ticket_files(ticket_id, signal)).map((file) => [file.relative_path, file]),
  );
  // An earlier try can hold a file that the home no longer has.
  for (const name of FOLDERS) {
    if (!(await entry(join(arriving, name)))) continue;
    for (const relative_path of await regular_files(arriving, name))
      if (!manifests.has(relative_path) && relative_path !== CHECKOUT_RECORD)
        await unlink(join(arriving, relative_path));
    await remove_empty_folders(join(arriving, name));
  }
  const placed = new Set<string>();
  const missing: MissingFile[] = [];
  // The largest files go last, so a full disk costs as few files as possible.
  for (const manifest of [...manifests.values()].sort((a, b) => a.byte_count - b.byte_count)) {
    signal.throwIfAborted();
    let reason: string | null;
    try {
      reason = await place(arrival, manifest, placed);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(
        `"${manifest.relative_path}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (reason !== null) missing.push({ relative_path: manifest.relative_path, reason });
  }
  // The record of this machine's own checkout stays with its logs.
  if (await entry(join(folder, CHECKOUT_RECORD))) {
    await mkdir(join(arriving, LOGS_DIRECTORY), { recursive: true });
    await copyFile(join(folder, CHECKOUT_RECORD), join(arriving, CHECKOUT_RECORD));
  }
  signal.throwIfAborted();
  await set_aside(arrival, manifests);
  await rm(arriving, { recursive: true, force: true });
  const text = notice(arrival, (await entry(join(folder, EARLIER_FILES))) !== null, missing);
  if (text) await writeFile(join(folder, NOTICE), text);
  else await rm(join(folder, NOTICE), { force: true });
  const held: FileManifest[] = [];
  for (const name of FOLDERS)
    for (const relative_path of await regular_files(folder, name)) {
      const manifest = manifests.get(relative_path);
      if (manifest) held.push(manifest);
    }
  return held;
}

/** What a new Worker must hear about the arrival, until `told` says that it did. */
export async function read_arrival_notice(
  folder: string,
): Promise<{ text: string; told: () => Promise<void> } | null> {
  const path = join(folder, NOTICE);
  try {
    return {
      text: await readFile(path, 'utf8'),
      told: () => rm(path, { force: true }),
    };
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
