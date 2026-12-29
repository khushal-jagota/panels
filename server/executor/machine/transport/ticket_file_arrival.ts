/**
 * The files of a Ticket that moved to this machine. The home's copy is the true one. It is built
 * and checked beside the Ticket's own folders, and takes their place only when it is complete.
 * What this machine held before, and the home does not have, stays in `earlier-files/`.
 */
import {
  chmod,
  constants,
  copyFile,
  link,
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
import type { Dirent } from 'node:fs';
import { dirname, join } from 'node:path';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import { ARTIFACTS_DIRECTORY, served_ticket_link } from '../../../files/logic/ticket_folder.ts';
import { CHECKOUT_RECORD } from '../../../ticket_workspaces/filesystem/checkout_record.ts';
import {
  ARRIVAL_NOTICE,
  ARRIVED_MOVE,
  ARRIVING,
  EARLIER_FILES,
} from '../../logic/arrival_names.ts';
import { NamedFifoLocks } from '../../../conversation/runtime/state.ts';
import type { FileManifest, UnsentTicketFile } from '../../wire.generated.ts';
import { TICKET_FILES_FREE_BYTES } from '../configuration.ts';
import { name_list } from '../../../files/logic/name_list.ts';
import { contained_path, error_code } from '../file_metadata.ts';
import type { FilesService } from '../files.ts';
import type { MachineFileTransport } from './files.ts';

const FOLDERS = [ARTIFACTS_DIRECTORY, LOGS_DIRECTORY];
const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
/** What a machine must know about the move of a Ticket or of a home. */
export interface TicketMove {
  readonly move_id: string;
  /** What the home knows about the move, for the new Worker. */
  readonly move_note: string | null;
}
/** The move that a Worker start or a command run names, when the files must come first. */
export function requested_move(request: {
  bring_ticket_files?: boolean;
  move_id?: string;
  move_note?: string;
}): TicketMove | null {
  if (request.bring_ticket_files !== true) return null;
  if (request.move_id === undefined)
    throw new Error('The home did not name the move of this Ticket');
  return { move_id: request.move_id, move_note: request.move_note ?? null };
}
/** Read from the disk, so it holds after a restart of the machine code. */
export async function move_arrived(folder: string, { move_id }: TicketMove): Promise<boolean> {
  try {
    return (await readFile(join(folder, ARRIVED_MOVE), 'utf8')) === move_id;
  } catch (error) {
    if (absent(error)) return false;
    throw error;
  }
}
/** Writes the name of the move before the files change. The call that it returns makes it count. */
export async function prepare_arrival(
  folder: string,
  { move_id }: TicketMove,
): Promise<() => Promise<void>> {
  const prepared = join(folder, ARRIVED_MOVE + '-next');
  await mkdir(folder, { recursive: true });
  await writeFile(prepared, move_id);
  return () => rename(prepared, join(folder, ARRIVED_MOVE));
}

export interface FileArrival {
  readonly folder: string;
  /** Where the files are built. It takes the place of the same names in `folder`. */
  readonly arriving: string;
  readonly files: Pick<FilesService, 'file_digest'>;
  readonly transfer: Pick<MachineFileTransport, 'download_ticket_file'>;
  readonly signal: AbortSignal;
}
export interface TicketFileArrival extends Omit<FileArrival, 'arriving'> {
  readonly staff_command?: boolean;
  readonly ticket_id: string;
  readonly transfer: Pick<MachineFileTransport, 'list_ticket_files' | 'download_ticket_file'>;
  /** What the home knows about the move, for the new Worker. */
  readonly move_note: string | null;
}
/** The rights and the date that a file of a home keeps. */
export interface FileMetadata {
  readonly mode: number;
  readonly modified_us: number;
}
/** Node sets a date through a floating number of seconds, so the last digits differ. */
export async function has_metadata(path: string, wanted: FileMetadata): Promise<boolean> {
  const info = await lstat(path, { bigint: true });
  return (
    (Number(info.mode) & 0o777) === wanted.mode &&
    Math.abs(Number(info.mtimeNs / 1000n) - wanted.modified_us) <= 1000
  );
}
interface MissingFile {
  readonly relative_path: string;
  readonly reason: string;
  /** What a person or the Worker can do. */
  readonly advice: string;
}
const HOME_REASONS: Record<UnsentTicketFile['reason'], Omit<MissingFile, 'relative_path'>> = {
  unreadable: {
    reason: 'the home cannot read it',
    advice: 'If the work needs it, ask the person to let the home read it.',
  },
  not_a_file: {
    reason: 'it is a link or a special file',
    advice: 'If the work needs it, ask the person to add an ordinary copy to the Ticket.',
  },
  name: {
    reason: 'the home cannot send its name',
    advice: 'If the work needs it, ask the person to add a copy with a simple name.',
  },
};

/** This machine's file system does not take the name. Another try cannot change that. */
const name_refused = (error: unknown) =>
  ['ENAMETOOLONG', 'EILSEQ', 'EINVAL', 'ENOTDIR', 'EISDIR', 'EEXIST'].includes(
    error_code(error) ?? '',
  );
export async function entry(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
/** Each regular file below `folder`, or each link, as a path relative to `root`. A folder that this
 * machine cannot read fails, or is left alone with `skip_unreadable`. */
export async function regular_files(
  root: string,
  folder: string,
  skip_unreadable = false,
  links = false,
): Promise<string[]> {
  const found: string[] = [];
  const folders = [folder];
  while (folders.length) {
    const current = folders.pop()!;
    let items: Dirent[];
    try {
      items = await readdir(join(root, current), { withFileTypes: true });
    } catch (error) {
      if (skip_unreadable) continue;
      throw error;
    }
    for (const item of items) {
      const relative_path = current ? `${current}/${item.name}` : item.name;
      if (item.isDirectory()) folders.push(relative_path);
      else if (links ? item.isSymbolicLink() : item.isFile()) found.push(relative_path);
    }
  }
  return found;
}
/** Removes the folders that hold nothing, and keeps each one that this machine cannot remove.
 * True when `path` itself went. */
export async function remove_empty_folders(path: string): Promise<boolean> {
  try {
    let empty = true;
    for (const item of await readdir(path, { withFileTypes: true }))
      if (!item.isDirectory() || !(await remove_empty_folders(join(path, item.name))))
        empty = false;
    if (empty) await rmdir(path);
    return empty;
  } catch {
    return false;
  }
}
export async function free_bytes(folder: string): Promise<number> {
  const disk = await statfs(folder);
  return disk.bavail * disk.bsize - TICKET_FILES_FREE_BYTES;
}

async function holds(
  { files }: Pick<FileArrival, 'files'>,
  path: string,
  manifest: FileManifest,
): Promise<boolean> {
  const info = await entry(path);
  if (!info?.isFile() || Number(info.size) !== manifest.byte_count) return false;
  return (await files.file_digest(path))[0] === manifest.sha256;
}
/**
 * Uses the file that this machine already has. A second name for it takes no disk space. The
 * first name goes after the swap, so a later write by the Worker changes one file.
 */
async function take_local(
  arrival: FileArrival,
  manifest: FileManifest,
  target: string,
  metadata?: FileMetadata,
): Promise<'taken' | 'no space' | 'absent'> {
  const { folder } = arrival;
  try {
    const local = contained_path(folder, manifest.relative_path);
    const info = await entry(local);
    if (!info?.isFile() || Number(info.size) !== manifest.byte_count) return 'absent';
    try {
      // Two names have one date, so the earlier file must keep its own.
      if (metadata && !(await has_metadata(local, metadata))) throw new Error('it differs');
      await link(local, target);
    } catch {
      // Linux gives no second name to a file of another user. A copy needs its own space.
      if ((await free_bytes(folder)) < manifest.byte_count)
        return (await holds(arrival, local, manifest)) ? 'no space' : 'absent';
      await copyFile(local, target, constants.COPYFILE_FICLONE);
    }
    if (await holds(arrival, target, manifest)) return 'taken';
  } catch {
    // The home has the file too.
  }
  await rm(target, { force: true });
  return 'absent';
}
/**
 * Puts one checked file into the arriving folder. A string says why it can never be there.
 * `names` holds the exact names that are there now.
 */
export async function place(
  arrival: FileArrival,
  manifest: FileManifest,
  names: Set<string>,
  metadata?: FileMetadata,
): Promise<string | null> {
  const { folder, arriving, transfer, signal } = arrival;
  const refused = 'this machine does not accept its name';
  let target: string;
  let current: Awaited<ReturnType<typeof entry>>;
  try {
    target = contained_path(arriving, manifest.relative_path);
    await mkdir(dirname(target), { recursive: true });
    current = await entry(target);
  } catch (error) {
    if (error_code(error) === undefined || name_refused(error)) return refused;
    throw error;
  }
  // Some file systems do not tell "A.txt" from "a.txt". The first one keeps the place.
  if (current && (current.isDirectory() || !names.has(manifest.relative_path))) return refused;
  if (current && (await holds(arrival, target, manifest))) return null;
  await rm(target, { force: true });
  const too_large = 'the free disk space of this machine is too small for it';
  const local = await take_local(arrival, manifest, target, metadata);
  // The file itself stays on this machine, in the earlier files.
  if (local === 'no space') return too_large;
  if (local === 'absent') {
    const free = await free_bytes(folder);
    if (free < 0) throw new Error('this machine has less than 1 GB of free disk space');
    if (free < manifest.byte_count) return too_large;
    const part = join(folder, ARRIVING, '.part');
    await rm(part, { force: true });
    await transfer.download_ticket_file(manifest, part, signal);
    await rename(part, target);
  }
  names.add(manifest.relative_path);
  return null;
}

/** A folder that nobody can write in cannot go to another folder. */
async function make_movable(path: string): Promise<void> {
  const info = await lstat(path);
  if (info.isDirectory() && (info.mode & 0o200) === 0)
    await chmod(path, (info.mode & 0o777) | 0o700);
}
/**
 * Puts the complete files in place. What was there before goes to a dated folder, and all of it goes
 * first: a Mac takes "Notes.md" and "notes.md" for one name, so a new file can hit an old one.
 */
export async function swap_names(
  { folder, arriving }: Pick<FileArrival, 'folder' | 'arriving'>,
  names: readonly string[],
): Promise<void> {
  const root = join(folder, EARLIER_FILES, new Date().toISOString().replace(/[:.]/g, '-'));
  const own = (await readdir(folder)).filter((name) => names.includes(name));
  const arrived = (await readdir(arriving)).filter((name) => names.includes(name));
  for (const name of own) await make_movable(join(folder, name));
  await mkdir(root, { recursive: true });
  try {
    for (const name of own) await rename(join(folder, name), join(root, name));
    for (const name of arrived) await rename(join(arriving, name), join(folder, name));
  } catch (error) {
    await remove_empty_folders(root);
    throw error;
  }
}
/**
 * Removes the earlier files that came back from the home, in every dated folder. A file that this
 * machine cannot check or remove stays. The new files are complete here, so nothing in this step
 * can stop the start.
 */
export async function remove_earlier_duplicates(
  arrival: Pick<FileArrival, 'folder' | 'files'>,
  held: ReadonlyMap<string, FileManifest>,
  /** This machine's own files. The one in place is the one that counts. */
  own: readonly string[] = [],
): Promise<void> {
  const { folder } = arrival;
  for (const path of await regular_files(folder, EARLIER_FILES, true)) {
    const relative_path = path.split('/').slice(2).join('/');
    const manifest = held.get(relative_path);
    try {
      const one = await lstat(join(folder, path), { bigint: true });
      const other = await entry(join(folder, relative_path));
      if (
        (own.includes(relative_path) && other !== null) ||
        (one.ino === other?.ino && one.dev === other.dev) ||
        (manifest !== undefined && (await holds(arrival, join(folder, path), manifest)))
      )
        await unlink(join(folder, path));
    } catch {
      // It stays.
    }
  }
  await remove_empty_folders(join(folder, EARLIER_FILES));
  await rm(join(folder, ARRIVING), { recursive: true, force: true }).catch(() => {});
}

function notice(
  { ticket_id, folder, move_note, staff_command }: TicketFileArrival,
  earlier: boolean,
  missing: readonly MissingFile[],
): string {
  const lines = move_note === null ? [] : [move_note];
  if (earlier)
    lines.push(
      `This Ticket ran on this machine before. Its artifacts and logs are now the home's copy. ` +
        `The earlier files of this machine that differ from it are in ${join(folder, EARLIER_FILES)}. ` +
        'They are not sent to the home. Copy a file to the artifacts folder only if the work needs it.',
    );
  const by_reason = new Map<string, MissingFile[]>();
  for (const file of missing)
    by_reason.set(file.reason, [...(by_reason.get(file.reason) ?? []), file]);
  for (const [reason, files] of by_reason)
    lines.push(
      `Not on this machine, because ${reason}: ${name_list(files.map((file) => file.relative_path))}. ` +
        `The home still has ${files.length === 1 ? 'it' : 'them'}. ${files[0]!.advice}`,
    );
  if (missing.some((file) => file.relative_path.startsWith(`${ARTIFACTS_DIRECTORY}/`)))
    lines.push(
      'To bring a file of artifacts/ later, run ' +
        `\`${staff_command ? 'staff' : 'panels'} file get ${served_ticket_link(ticket_id, '<path in artifacts>')}\`.`,
    );
  return lines.join('\n\n');
}

/**
 * Returns the files that this machine now holds, by the names that it gives them. A failure
 * leaves the Ticket's folders as they were, and the next try keeps each file that arrived.
 */
export async function bring_ticket_files(ticket: TicketFileArrival): Promise<FileManifest[]> {
  const { ticket_id, folder, transfer, signal } = ticket;
  const arriving = join(folder, ARRIVING);
  const arrival = { ...ticket, arriving };
  await mkdir(arriving, { recursive: true });
  const { files, unsent } = await transfer.list_ticket_files(ticket_id, signal);
  const manifests = new Map(files.map((file) => [file.relative_path, file]));
  // An earlier try can hold a file that the home no longer has.
  const names = new Set<string>();
  for (const name of FOLDERS) {
    if (!(await entry(join(arriving, name)))) continue;
    for (const relative_path of await regular_files(arriving, name))
      if (manifests.has(relative_path)) names.add(relative_path);
      else if (relative_path !== CHECKOUT_RECORD) await unlink(join(arriving, relative_path));
    await remove_empty_folders(join(arriving, name));
  }
  const missing: MissingFile[] = unsent.map(({ relative_path, reason }) => ({
    relative_path,
    ...HOME_REASONS[reason],
  }));
  // The largest files go last, so a full disk costs as few files as possible.
  for (const manifest of [...files].sort((a, b) => a.byte_count - b.byte_count)) {
    signal.throwIfAborted();
    const { relative_path } = manifest;
    let reason: string | null;
    try {
      reason = await place(arrival, manifest, names);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(
        `"${relative_path}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
    if (reason !== null)
      missing.push({
        relative_path,
        reason,
        advice:
          'If the work needs it, add a smaller copy, or a copy with a simple name, to the Ticket.',
      });
  }
  // The record of this machine's own checkout stays with its logs.
  if (await entry(join(folder, CHECKOUT_RECORD))) {
    await mkdir(join(arriving, LOGS_DIRECTORY), { recursive: true });
    const record = join(arriving, CHECKOUT_RECORD);
    await rm(record, { force: true });
    await link(join(folder, CHECKOUT_RECORD), record).catch(() =>
      copyFile(join(folder, CHECKOUT_RECORD), record),
    );
  }
  signal.throwIfAborted();
  for (const name of FOLDERS) await mkdir(join(arriving, name), { recursive: true });
  await swap_names(arrival, FOLDERS);
  const held = new Map<string, FileManifest>();
  for (const name of FOLDERS)
    for (const relative_path of await regular_files(folder, name)) {
      const manifest = manifests.get(relative_path);
      if (manifest) held.set(relative_path, manifest);
    }
  await remove_earlier_duplicates(arrival, held, [CHECKOUT_RECORD]);
  const text = notice(arrival, (await entry(join(folder, EARLIER_FILES))) !== null, missing);
  await save_arrival_notice(folder, text || null);
  return [...held.values()];
}

const notice_changes = new NamedFifoLocks();
/** The files are there, so a notice that cannot be saved does not stop the Worker. */
export async function save_arrival_notice(folder: string, text: string | null): Promise<void> {
  try {
    if (text === null) return await rm(join(folder, ARRIVAL_NOTICE), { force: true });
    await mkdir(folder, { recursive: true });
    // The new file takes the place of a link with this name.
    const next = join(folder, `${ARRIVAL_NOTICE}.new`);
    await rm(next, { force: true });
    await writeFile(next, text, { flag: 'wx' });
    await rename(next, join(folder, ARRIVAL_NOTICE));
  } catch (error) {
    console.warn(`The notice about the arrival in ${folder} was not saved`, error);
  }
}
/** A failed start can say the same again. */
export async function add_arrival_notice(folder: string, words: string): Promise<void> {
  await notice_changes.run(folder, async () => {
    const earlier = (await read_arrival_notice(folder)) ?? '';
    if (!earlier.includes(words))
      await save_arrival_notice(folder, [earlier, words].filter(Boolean).join('\n\n'));
  });
}
/** The Worker heard `words`. What came after them stays. */
export async function clear_arrival_notice(folder: string, words: string): Promise<void> {
  await notice_changes.run(folder, async () => {
    const saved = await read_arrival_notice(folder);
    const start = saved?.indexOf(words) ?? -1;
    if (saved === null || start < 0) return;
    const rest = [saved.slice(0, start), saved.slice(start + words.length)]
      .map((part) => part.replace(/^\n\n|\n\n$/g, ''))
      .filter(Boolean);
    await save_arrival_notice(folder, rest.join('\n\n') || null);
  });
}
/** What a new Worker must hear about the arrival. */
export async function read_arrival_notice(folder: string): Promise<string | null> {
  try {
    return await readFile(join(folder, ARRIVAL_NOTICE), 'utf8');
  } catch (error) {
    if (absent(error)) return null;
    throw error;
  }
}
