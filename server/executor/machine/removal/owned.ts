/** How the removal knows that something on this account belongs to this machine's work. */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { command_run_scratch_owner } from '../../../conversation/worker_scratch.ts';
import type { MachineServerRecord } from '../../../server_link/contracts.ts';
import { TICKET_ID_PATTERN } from '../../../ticket_workspaces/contracts.ts';
import { SCRATCH_ROOT_NAME } from '../../../worker_supervision/config.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { error_code } from '../file_metadata.ts';
import { read_old_server_location } from '../server_move/old_servers.ts';

export const MANAGER_FOLDER = /^(?:si|m)_[0-9a-z]+$/;
export const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
export async function names_in(folder: string): Promise<string[]> {
  return (
    await readdir(folder).catch((error: unknown) => {
      if (absent(error)) return [];
      throw error;
    })
  ).sort();
}
export function ticket_of_folder(name: string): string | undefined {
  return new RegExp(`^(${TICKET_ID_PATTERN})(?:-|$)`).exec(name)?.[1];
}
/** Only a server that this machine's present server took over can go. */
export function is_old_server_of(root: string, server: MachineServerRecord): boolean {
  const location = read_old_server_location(join(root, 'data'));
  return (
    location?.state === 'moved' &&
    location.server_id === server.server_id &&
    location.move_number < server.highest_move_number
  );
}
/** Other installations of the account use the same scratch root, so the name must be ours. */
export async function own_scratch_folders(paths: ExecutorPaths, home: string): Promise<string[]> {
  const tickets = (await names_in(paths.ticket_folders)).flatMap(
    (name) => ticket_of_folder(name) ?? [],
  );
  const managers = [
    ...(await names_in(paths.managers)),
    ...(paths.former_manager_root === null ? [] : await names_in(paths.former_manager_root)),
  ].flatMap((name) =>
    MANAGER_FOLDER.test(name) ? [name, paths.manager_workspaces.owner_for_folder(name)] : [],
  );
  const owners = new Set([
    ...tickets.flatMap((id) => [id, command_run_scratch_owner(id)]),
    ...managers,
  ]);
  const root = join(home, SCRATCH_ROOT_NAME);
  return (await names_in(root))
    .filter((name) => owners.has(/^(.+)-[0-9a-f]{6}$/.exec(name)?.[1] ?? ''))
    .map((name) => join(root, name));
}
