/**
 * The home of a Manager or of The Boss that moved to this machine. It uses the same steps as the
 * files of a moved Ticket, for the whole folder, with rights, dates and links.
 */
import {
  chmod,
  lutimes,
  mkdir,
  readFile,
  readdir,
  readlink,
  rm,
  stat,
  symlink,
  unlink,
  utimes,
} from 'node:fs/promises';
import { join } from 'node:path';
import { name_list } from '../../../files/logic/name_list.ts';
import { ARRIVING, EARLIER_FILES, is_arrival_name } from '../../logic/arrival_names.ts';
import { home_files, require_safe_home } from '../../logic/home_entries.ts';
import { decode_bounded } from '../../protocol.ts';
import type { FileManifest, HomeEntry, HomeList } from '../../wire.generated.ts';
import { HOME_ARRIVING_FOLDER } from '../configuration.ts';
import {
  entry,
  has_metadata,
  place,
  regular_files,
  remove_earlier_duplicates,
  save_arrival_notice,
  swap_names,
} from './ticket_file_arrival.ts';
import type { FileArrival, FileMetadata } from './ticket_file_arrival.ts';

export interface HomeArrival extends Omit<FileArrival, 'arriving'> {
  readonly owner_id: string;
  readonly list: HomeList;
  readonly move_note: string | null;
}
async function read_list(
  arrival: Omit<FileArrival, 'arriving'>,
  owner_id: string,
  { sha256, byte_count }: HomeList,
): Promise<HomeEntry[]> {
  const path = join(arrival.folder, ARRIVING, '.list');
  await rm(path, { force: true });
  await arrival.transfer.download_ticket_file(
    { scope: 'home', owner_id, relative_path: 'the list of the home', sha256, byte_count },
    path,
    arrival.signal,
  );
  const lines = (await readFile(path, 'utf8')).split('\n').filter(Boolean);
  await rm(path, { force: true });
  const entries = lines.map((line) => decode_bounded(Buffer.from(line), 'HomeEntry'));
  require_safe_home(entries);
  return entries;
}
async function set_metadata(path: string, wanted: FileMetadata): Promise<void> {
  if (await has_metadata(path, wanted)) return;
  await chmod(path, wanted.mode);
  await utimes(path, wanted.modified_us / 1e6, wanted.modified_us / 1e6);
}
/**
 * Keeps only what the same place of this home needs. A left folder can stand where a file goes now,
 * and one that is gone since then would come back empty.
 */
async function clear_earlier_try(
  arriving: string,
  files: ReadonlySet<string>,
  folders: ReadonlySet<string>,
): Promise<Set<string>> {
  const names = new Set<string>();
  const waiting = [''];
  while (waiting.length) {
    const folder = waiting.pop()!;
    for (const item of await readdir(join(arriving, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${item.name}` : item.name;
      if (item.isFile() && files.has(path)) names.add(path);
      else if (item.isDirectory() && folders.has(path)) waiting.push(path);
      else await rm(join(arriving, path), { recursive: true, force: true });
    }
  }
  return names;
}
async function remove_earlier_links(folder: string): Promise<void> {
  for (const path of await regular_files(folder, EARLIER_FILES, true, true)) {
    const own = join(folder, path.split('/').slice(2).join('/'));
    const same = await Promise.all([readlink(join(folder, path)), readlink(own)]).then(
      ([one, other]) => one === other,
      () => false,
    );
    if (same) await unlink(join(folder, path)).catch(() => {});
  }
}
/**
 * A failure before the swap leaves the home as it was. A failure in the swap can leave names of the
 * home in `earlier-files/` or `.arriving-files/`. The agent does not start, and the next try uses
 * each file that arrived and completes the home.
 */
export async function bring_home(home: HomeArrival): Promise<void> {
  const { owner_id, folder, signal, move_note } = home;
  const arriving = join(folder, HOME_ARRIVING_FOLDER);
  const arrival = { ...home, arriving };
  await mkdir(arriving, { recursive: true });
  const entries = await read_list(home, owner_id, home.list);
  const files = home_files(entries);
  const manifests = new Map<string, FileManifest>(
    files.map(({ relative_path, sha256, byte_count }) => [
      relative_path,
      { scope: 'home', owner_id, relative_path, sha256, byte_count },
    ]),
  );
  const folders = entries.filter(({ kind }) => kind === 'folder');
  const names = await clear_earlier_try(
    arriving,
    new Set(manifests.keys()),
    new Set(folders.map(({ relative_path }) => relative_path)),
  );
  const links = entries.filter(({ kind }) => kind === 'link');
  for (const { relative_path } of folders)
    await mkdir(join(arriving, relative_path), { recursive: true });
  for (const file of files.sort((a, b) => a.byte_count - b.byte_count)) {
    const { relative_path } = file;
    signal.throwIfAborted();
    try {
      const reason = await place(arrival, manifests.get(relative_path)!, names, file);
      if (reason !== null) throw new Error(reason);
      await set_metadata(join(arriving, relative_path), file);
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(
        `"${relative_path}": ${error instanceof Error ? error.message : String(error)}`,
        { cause: error },
      );
    }
  }
  // A link never helps to write a file, so all links come last.
  for (const { relative_path, target, modified_us } of links) {
    const path = join(arriving, relative_path);
    await symlink(target!, path);
    await lutimes(path, modified_us / 1e6, modified_us / 1e6);
  }
  // Each new entry changes the date of its folder, so the deepest folders get their dates first.
  for (const { relative_path, ...metadata } of folders.reverse())
    await set_metadata(join(arriving, relative_path), metadata);
  signal.throwIfAborted();
  const top = new Set([...(await readdir(folder)), ...(await readdir(arriving))]);
  await swap_names(
    arrival,
    [...top].filter((name) => !is_arrival_name(name)),
  );
  await remove_earlier_links(folder);
  await remove_earlier_duplicates(arrival, manifests);
  const dead: string[] = [];
  for (const { relative_path, target } of links)
    if (!(await stat(join(folder, relative_path)).catch(() => null)))
      dead.push(`${relative_path} -> ${target}`);
  const lines = [
    move_note,
    `Your home folder is now "${folder}". It holds the same files as before. ` +
      'Your own files can still name the old folder or other paths of the old machine. Read them, and correct each path that you need.',
  ];
  if (dead.length)
    lines.push(
      `These links lead nowhere on this machine: ${name_list(dead)}. Correct or remove them.`,
    );
  if (await entry(join(folder, EARLIER_FILES)))
    lines.push(
      `This folder held older files. Those that differ are in "${join(folder, EARLIER_FILES)}". ` +
        'That folder does not go with you to another machine.',
    );
  await save_arrival_notice(folder, lines.filter((line) => line !== null).join('\n\n'));
}
