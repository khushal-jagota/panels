/**
 * The servers that this machine held before. A server that moved away leaves its folder here,
 * because Tickets still live in it. A move back puts the new server in the next free folder.
 */
import { every_form, INSTALLED_NAMES } from '../../../installation/names.ts';
import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { executor_link_socket_path } from '../../../core/http/executor_link.ts';
import { socket_path_excess } from '../../../core/http/private_socket.ts';
import { path_is_within } from '../../../core/path_containment.ts';
import { is_record } from '../../../core/records.ts';
import { probe_loopback_port } from '../../../core/http/loopback_port.ts';
import { add_staff } from '../../../installation/commands.ts';
import { HOME_COMMAND } from '../../../installation/configuration.ts';
import { home_command_wrapper } from '../../../installation/logic/home.ts';
import {
  SERVER_MOVE_ATTEMPT_FILE,
  SERVER_MOVE_DEFAULT_SERVICE,
} from '../../../server_move/contracts.ts';
import type { ServerMovePlatform } from '../../../server_move/contracts.ts';
import type { ServerLocation } from '../../../server_link/contracts.ts';
import { parse_server_location } from '../../../server_link/logic.ts';
import type { ServerFolders } from '../configuration.ts';
import { FREE_PORT_SEARCH } from './configuration.ts';
import { ServerMoveFailure } from './contracts.ts';
import { home_folder, server_install_root, usual_server_roots } from './logic.ts';

const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

export function old_server_data_folder(folders: ServerFolders): string {
  return dirname(dirname(folders.tickets));
}
/** Where the server of this data folder says it is, or null without a readable answer. */
export function read_old_server_location(data_folder: string): ServerLocation | null {
  return read_server_database(data_folder, (database) =>
    parse_server_location(
      database
        .prepare(
          'SELECT server_id, move_number, server_url, state FROM server_link WHERE singleton = 1',
        )
        .get(),
    ),
  );
}
/**
 * One read, or null without a readable answer. It never changes the folder. A stopped server left
 * everything in the main file, so SQLite must not make its side files there. A running server has
 * frames in its log, so the read joins them. A log without its index, as in a copied folder, is no
 * answer, because a read makes the index.
 */
export function read_server_database<T>(
  data_folder: string,
  read: (database: DatabaseSync) => T,
): T | null {
  const path = join(data_folder, 'planner.db');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const url = pathToFileURL(path);
  if (!lstatSync(path + '-wal', { throwIfNoEntry: false })?.size)
    url.searchParams.set('immutable', '1');
  else if (!lstatSync(path + '-shm', { throwIfNoEntry: false })) return null;
  try {
    const database = new DatabaseSync(url, { readOnly: true });
    try {
      return read(database);
    } finally {
      database.close();
    }
  } catch (error) {
    console.warn(`The database in ${data_folder} could not be read`, error);
    return null;
  }
}
export function moved_away(root: string, server_id: string): boolean {
  const location = read_old_server_location(join(root, 'data'));
  return location?.state === 'moved' && location.server_id === server_id;
}
/** This server committed its move, but it stopped before it wrote that it moved. */
function move_unfinished(root: string, server_id: string): boolean {
  try {
    const attempt: unknown = JSON.parse(
      readFileSync(join(root, 'data', SERVER_MOVE_ATTEMPT_FILE), 'utf8'),
    );
    return is_record(attempt) && attempt.phase === 'committing' && attempt.server_id === server_id;
  } catch {
    return false;
  }
}
/** Only a folder that this same server left can stay beside the new server. */
function refuse_other_server(root: string, server_id: string): void {
  if (moved_away(root, server_id)) return;
  throw new ServerMoveFailure(
    move_unfinished(root, server_id)
      ? `The old server at ${root} stopped before it learned that it moved. Start it once, then move the server again.`
      : `A server is already installed at ${root}.`,
  );
}

export interface ServerPlace {
  readonly root: string;
  readonly service: string;
}
export interface ServerPlaceOptions {
  readonly platform: ServerMovePlatform;
  /** The account home. */
  readonly home: string;
  /** The server that moves here. */
  readonly server_id: string;
  /** The server folders that this machine works in, when it was installed with its server. */
  readonly saved_folders: ServerFolders | null;
}
/** The default server folder and its numbered siblings. */
async function usual_roots(platform: ServerMovePlatform, home: string): Promise<string[]> {
  const found: string[] = [];
  for (const first of usual_server_roots(platform, home)) {
    const names = await readdir(dirname(first)).catch((error: unknown) => {
      if (missing(error)) return [];
      throw error;
    });
    for (const name of names)
      if (
        name === basename(first) ||
        (name.startsWith(basename(first) + '-') &&
          /^[1-9]\d*$/.test(name.slice(basename(first).length + 1)))
      )
        found.push(join(dirname(first), name));
  }
  return found;
}
/**
 * Every server folder that this machine knows: the usual ones, and the one of its first server,
 * which can be anywhere.
 */
async function server_roots(options: ServerPlaceOptions): Promise<string[]> {
  const roots = await usual_roots(options.platform, options.home);
  if (options.saved_folders === null) return roots;
  const own = dirname(old_server_data_folder(options.saved_folders));
  return roots.includes(own) || !existsSync(own) ? roots : [...roots, own];
}
/** The start files of this account whose names begin with a server's service name. */
async function start_files(options: ServerPlaceOptions, service: string): Promise<string[]> {
  const directory = start_file_folder(options);
  const names = await readdir(directory).catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  return names.filter((name) => service === '' || name.startsWith(service + '.'));
}
function start_file_folder(options: ServerPlaceOptions): string {
  return join(
    options.home,
    options.platform === 'darwin' ? 'Library/LaunchAgents' : '.config/systemd/user',
  );
}
/** The server folder of a service, or null when only parts of its start files are left. */
async function service_root(options: ServerPlaceOptions, service: string): Promise<string | null> {
  const directory = start_file_folder(options);
  try {
    if (options.platform === 'darwin') {
      // Each LaunchAgent is a link to `<root>/agents/<label>.plist`.
      const plist = await realpath(join(directory, service + '.plist'));
      return basename(dirname(plist)) === 'agents' ? dirname(dirname(plist)) : null;
    }
    const unit = await readFile(join(directory, service + '.service'), 'utf8');
    const root = /^WorkingDirectory=(.+)$/m.exec(unit)?.[1]?.replaceAll('%%', '%');
    return root !== undefined && existsSync(root) ? root : null;
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
}
/**
 * The first free folder and service name. Every server folder that is already here must be one
 * that this same server left. Any other server stops the move, so one machine never runs two.
 */
export async function place_for_server(options: ServerPlaceOptions): Promise<ServerPlace> {
  const roots = await server_roots(options);
  for (const root of roots) refuse_other_server(root, options.server_id);
  for (const service of every_form(INSTALLED_NAMES.home_service)) {
    if (service === SERVER_MOVE_DEFAULT_SERVICE) continue;
    for (const name of await start_names(options)) {
      if (
        name !== service &&
        !(name.startsWith(service + '-') && /^\d+$/.test(name.slice(service.length + 1)))
      )
        continue;
      const root = await service_root(options, name);
      if (root === null)
        throw new ServerMoveFailure(
          'Check the home start file for ' +
            name +
            ' in ' +
            start_file_folder(options) +
            ' before moving here.',
        );
      refuse_other_server(root, options.server_id);
    }
  }
  const first = server_install_root(options.platform, options.home);
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : `-${number}`;
    let root = first + suffix;
    if (
      options.platform === 'darwin' &&
      socket_path_excess(executor_link_socket_path(join(root, 'data/planner.db'))) > 0
    )
      root = join(options.home, INSTALLED_NAMES.mac_home_folder.earlier[0]!) + suffix;
    const place = { root, service: SERVER_MOVE_DEFAULT_SERVICE + suffix };
    if ((await start_files(options, place.service)).length > 0) {
      const user = await service_root(options, place.service);
      if (user !== null) refuse_other_server(user, options.server_id);
      continue;
    }
    if (roots.includes(place.root)) continue;
    const excess = socket_path_excess(
      executor_link_socket_path(join(place.root, 'data/planner.db')),
    );
    if (excess > 0)
      throw new ServerMoveFailure(
        `The path of the new server folder is ${excess} characters too long for this system: ${place.root}. The server needs an account with a shorter home folder on this machine.`,
      );
    return place;
  }
}
/** A busy port is refused before the copy, with a port that is free. */
export async function require_free_port(port: number): Promise<void> {
  try {
    await probe_loopback_port(port);
    return;
  } catch {
    // The person needs a port that works, not the reason of the system.
  }
  for (let other = port + 1; other <= Math.min(port + FREE_PORT_SEARCH, 65535); other++) {
    try {
      await probe_loopback_port(other);
    } catch {
      continue;
    }
    throw new ServerMoveFailure(
      `Port ${port} is busy on this machine. Port ${other} is free, so use that one.`,
    );
  }
  throw new ServerMoveFailure(`Port ${port} is busy on this machine. Use a port that is free.`);
}
export type RegularStaffCommand =
  | { readonly path: string; readonly ours: true; readonly old_root: string }
  | { readonly path: string; readonly ours: false };
/**
 * The `panels` command of this account, when it opens a server that moved away from here. Null when
 * there is none, or when it opens something else.
 */
export async function old_server_command(
  options: ServerPlaceOptions,
  root: string,
): Promise<RegularStaffCommand | null> {
  const path = join(options.home, HOME_COMMAND);
  let text: string, target: string;
  try {
    target = await realpath(path);
    text = await readFile(path, 'utf8');
  } catch (error) {
    if (missing(error)) return null;
    throw error;
  }
  const old_roots = (await server_roots(options)).filter(
    (old) => old !== root && moved_away(old, options.server_id),
  );
  const old_root = old_roots.find((old) => text === home_command_wrapper(old));
  if (old_root && (await lstat(path)).isFile()) return { path, ours: true, old_root };
  // A script that a person wrote can name the account folder with a variable.
  const spelled = text.replace(/\$\{HOME\}|\$HOME\b/g, () => options.home);
  return old_roots.some((old) => path_is_within(old, target) || spelled.includes(old + '/'))
    ? { path, ours: false }
    : null;
}
/** The command of an old server opens the new one from now on. */
export async function point_command_at(command: RegularStaffCommand, root: string): Promise<void> {
  if (!command.ours) return;
  const previous = command.old_root;
  await replace_command(command.path, home_command_wrapper(root));
  const staff = join(dirname(command.path), 'staff');
  const current = lstatSync(staff, { throwIfNoEntry: false });
  const next = home_command_wrapper(root, 'staff');
  if (
    current?.isFile() &&
    (await readFile(staff, 'utf8')) === home_command_wrapper(previous, 'staff')
  )
    await replace_command(staff, next);
  else add_staff(staff, next);
}
async function replace_command(path: string, text: string) {
  const temporary = `${path}.${randomUUID()}`;
  try {
    await writeFile(temporary, text, { flag: 'wx', mode: 0o755, flush: true });
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

/** The names of the start files of this account, without their ending. */
async function start_names(options: ServerPlaceOptions): Promise<string[]> {
  const suffix = options.platform === 'darwin' ? '.plist' : '.service';
  return (await start_files(options, '')).flatMap((name) =>
    name.endsWith(suffix) ? [name.slice(0, -suffix.length)] : [],
  );
}
export interface InstalledServer {
  readonly root: string;
  /** Null when no start file is left. */
  readonly service: string | null;
}
/** The folders of old servers, with the service name of each one that still has start files. */
export async function old_servers(
  options: Omit<ServerPlaceOptions, 'server_id'>,
): Promise<InstalledServer[]> {
  const place = { ...options, server_id: '' };
  const roots = await server_roots(place);
  // A damaged home can still hold work after it loses its database.
  const folder = home_folder(place.platform);
  const original = join(place.home, folder.earlier[0] ?? folder.newest);
  const saved = place.saved_folders && dirname(old_server_data_folder(place.saved_folders));
  return with_services(
    place,
    roots.filter(
      (root) =>
        root === saved ||
        root === original ||
        root.startsWith(original + '-') ||
        existsSync(join(root, 'data')),
    ),
  );
}
/** The servers of this account, also in a folder that the person chose if a start file names it. */
export async function account_servers(
  platform: ServerMovePlatform,
  home: string,
): Promise<(InstalledServer & { readonly usual_folder: boolean })[]> {
  const place = { platform, home, server_id: '', saved_folders: null };
  const usual = await usual_roots(platform, home);
  const servers = await with_services(place, usual, true);
  return servers
    .filter(({ root }) => existsSync(join(root, 'data/planner.db')))
    .map((server) => ({ ...server, usual_folder: usual.includes(server.root) }));
}
async function with_services(
  place: ServerPlaceOptions,
  roots: readonly string[],
  include_custom = false,
): Promise<InstalledServer[]> {
  const found = new Map<string, string | null>(roots.map((root) => [root, null]));
  // The schedules and machine code append a word to the home service name.
  for (const name of await start_names(place)) {
    const root = await service_root(place, name).catch(() => null);
    if (!root || (!include_custom && !found.has(root))) continue;
    const previous = found.get(root);
    if (!previous || previous.length > name.length) found.set(root, name);
  }
  return [...found].map(([root, service]) => ({ root, service }));
}
