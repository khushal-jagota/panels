/**
 * The servers that this machine held before. A server that moved away leaves its folder here,
 * because Tickets still live in it. A move back puts the new server in the next free folder.
 */
import { randomUUID } from 'node:crypto';
import { lstat, readdir, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { lstatSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { probe_loopback_port } from '../../../core/http/loopback_port.ts';
import { HOME_COMMAND } from '../../../installation/configuration.ts';
import { home_command_wrapper } from '../../../installation/logic/home.ts';
import { SERVER_MOVE_DEFAULT_SERVICE } from '../../../server_move/contracts.ts';
import type { ServerMovePlatform } from '../../../server_move/contracts.ts';
import type { ServerLocation } from '../../../server_link/contracts.ts';
import { parse_server_location } from '../../../server_link/logic.ts';
import type { ServerFolders } from '../configuration.ts';
import { FREE_PORT_SEARCH } from './configuration.ts';
import { ServerMoveFailure } from './contracts.ts';
import { server_install_root } from './logic.ts';

const missing = (error: unknown) =>
  ['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '');

export function old_server_data_folder(folders: ServerFolders): string {
  return dirname(dirname(folders.tickets));
}
/**
 * Where the server of this data folder says it is, or null without a readable answer. It never
 * changes the folder. A stopped server left everything in the main file, so SQLite must not make
 * its side files there. A running server has frames in its log, so the read joins them. A log
 * without its index, as in a copied folder, is no answer, because a read makes the index.
 */
export function read_old_server_location(data_folder: string): ServerLocation | null {
  const path = join(data_folder, 'planner.db');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) return null;
  const url = pathToFileURL(path);
  if (!lstatSync(path + '-wal', { throwIfNoEntry: false })?.size)
    url.searchParams.set('immutable', '1');
  else if (!lstatSync(path + '-shm', { throwIfNoEntry: false })) return null;
  try {
    const database = new DatabaseSync(url, { readOnly: true });
    try {
      return parse_server_location(
        database
          .prepare(
            'SELECT server_id, move_number, server_url, state FROM server_link WHERE singleton = 1',
          )
          .get(),
      );
    } finally {
      database.close();
    }
  } catch (error) {
    console.warn(`The server record in ${data_folder} could not be read`, error);
    return null;
  }
}
function moved_away(root: string, server_id: string): boolean {
  const location = read_old_server_location(join(root, 'data'));
  return location?.state === 'moved' && location.server_id === server_id;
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
}
/** The default server folder and its numbered siblings that exist on this machine. */
async function server_roots(options: ServerPlaceOptions): Promise<string[]> {
  const first = server_install_root(options.platform, options.home);
  const names = await readdir(dirname(first)).catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  return names
    .filter(
      (name) =>
        name === basename(first) ||
        (name.startsWith(basename(first) + '-') &&
          /^[1-9]\d*$/.test(name.slice(basename(first).length + 1))),
    )
    .map((name) => join(dirname(first), name));
}
/** The server folder that a service name starts, or null when nothing uses the name. */
async function service_root(options: ServerPlaceOptions, service: string): Promise<string | null> {
  const directory = join(
    options.home,
    options.platform === 'darwin' ? 'Library/LaunchAgents' : '.config/systemd/user',
  );
  const names = await readdir(directory).catch((error: unknown) => {
    if (missing(error)) return [];
    throw error;
  });
  if (!names.some((name) => name.startsWith(service + '.'))) return null;
  try {
    // Each LaunchAgent is a link to `<root>/agents/<label>.plist`.
    if (options.platform === 'darwin')
      return dirname(dirname(await realpath(join(directory, service + '.plist'))));
    const unit = await readFile(join(directory, service + '.service'), 'utf8');
    const root = /^WorkingDirectory=(.+)$/m.exec(unit)?.[1];
    if (root !== undefined) return root.replaceAll('%%', '%');
  } catch (error) {
    if (!missing(error)) throw error;
  }
  throw new ServerMoveFailure(`Another service on this machine already uses the name ${service}.`);
}
/**
 * The first free folder and service name. Every server folder that is already here must be one
 * that this same server left. Any other server stops the move, so one machine never runs two.
 */
export async function place_for_server(options: ServerPlaceOptions): Promise<ServerPlace> {
  const refuse_other_server = (root: string) => {
    if (!moved_away(root, options.server_id))
      throw new ServerMoveFailure(`A server is already installed at ${root}.`);
  };
  const roots = await server_roots(options);
  roots.forEach(refuse_other_server);
  const first = server_install_root(options.platform, options.home);
  for (let number = 1; ; number++) {
    const suffix = number === 1 ? '' : `-${number}`;
    const place = { root: first + suffix, service: SERVER_MOVE_DEFAULT_SERVICE + suffix };
    const user = await service_root(options, place.service);
    if (user !== null) refuse_other_server(user);
    if (user === null && !roots.includes(place.root)) return place;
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
/**
 * The `panels` command of a server that moved away opens the new server from now on. A command
 * that this program did not write stays as it is.
 */
export async function point_command_at(
  options: ServerPlaceOptions & { readonly saved_folders: ServerFolders | null },
  root: string,
): Promise<void> {
  const command = join(options.home, HOME_COMMAND);
  try {
    if (!(await lstat(command)).isFile()) return;
  } catch (error) {
    if (missing(error)) return;
    throw error;
  }
  const current = await readFile(command, 'utf8');
  const old_roots = await server_roots(options);
  if (options.saved_folders !== null)
    old_roots.push(dirname(old_server_data_folder(options.saved_folders)));
  if (
    !old_roots.some(
      (old) =>
        old !== root && current === home_command_wrapper(old) && moved_away(old, options.server_id),
    )
  )
    return;
  const temporary = `${command}.${randomUUID()}`;
  try {
    await writeFile(temporary, home_command_wrapper(root), { flag: 'wx', mode: 0o755 });
    await rename(temporary, command);
  } finally {
    await rm(temporary, { force: true });
  }
}
