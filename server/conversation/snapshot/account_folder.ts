/** The programs of agents that Regular Staff installed in the machine account. */
import { existsSync, lstatSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { waits_for_its_home } from '../../executor/machine/runtime/chosen_home.ts';
import {
  move_folders,
  move_folders_back,
  unmoved_folders,
} from '../../executor/machine/runtime/installation_move.ts';
import { every_form, INSTALLED_NAMES } from '../../installation/names.ts';

const NAME = INSTALLED_NAMES.agent_programs_folder;
const is_link = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink();
/** `local` is `.local` in the home folder of the account. The folder can still be at its old name. */
export function account_folder(local: string, name: string): string {
  const places = every_form(NAME).map((form) => join(local, 'share', form, name));
  return places.find((path) => existsSync(path)) ?? places[0]!;
}
/** True for a path in the folder, at each of its names. */
export const is_in_account_folder = (path: string, name: string) =>
  every_form(NAME).some((form) => path.includes(`/share/${form}/${name}/`));

const moves_of = (local: string) =>
  NAME.earlier.flatMap((earlier) =>
    ['backends', 'npm', 'installed-acp'].map((name) => ({
      from: join(local, 'share', earlier, name),
      to: join(local, 'share', NAME.newest, name),
    })),
  );

const is_folder = (path: string) => !!lstatSync(path, { throwIfNoEntry: false })?.isDirectory();
/**
 * These folders are for the whole account, so only the machine code of a home or of a join in its
 * usual place moves them, and never a test home. An earlier version beside it does not know the newest
 * names, so the move waits for it. `root` is the data folder of the machine code.
 */
export function moves_agent_programs(
  root: string,
  account_home: string,
  server_url: string | null,
): boolean {
  const mac = process.platform === 'darwin';
  const homes = mac ? INSTALLED_NAMES.mac_home_folder : INSTALLED_NAMES.linux_home_folder;
  const joined = mac
    ? INSTALLED_NAMES.mac_joined_machine_data_folder
    : INSTALLED_NAMES.linux_joined_machine_folder;
  const at = (name: string) => join(account_home, name);
  const joined_at = (name: string) => at(mac ? name : join('.local/share', name));
  const own = root.replace(/\/machine\/data$/, '');
  const is_home = own !== root && every_form(homes).map(at).includes(own.replace(/-\d+$/, ''));
  const joins = every_form(joined).map((name) =>
    mac ? joined_at(name) : joined_at(name) + '/data',
  );
  if (!is_home && !joins.includes(root)) return false;
  if (!is_home && server_url !== null && waits_for_its_home(root, server_url, account_home))
    return false;
  // Only an installation with its own logins for the agents has this folder.
  if (is_folder(join(dirname(root), 'providers'))) return false;
  const earlier = [...homes.earlier.map(at), ...joined.earlier.map(joined_at)];
  return !earlier.some((path) => is_folder(path) && path !== own && !root.startsWith(path + '/'));
}

/** An earlier version on this machine, and an agent that runs, still find them at the old name. */
export function move_agent_programs(local: string): void {
  const moves = unmoved_folders(moves_of(local));
  if (!moves.length) return;
  mkdirSync(join(local, 'share', NAME.newest), { recursive: true, mode: 0o700 });
  move_folders(moves);
}
/** For a machine that goes back to its earlier version, which knows only the old names. */
export function move_agent_programs_back(local: string): void {
  move_folders_back(moves_of(local).filter(({ from }) => is_link(from)));
}
