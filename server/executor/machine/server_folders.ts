/**
 * Two separate facts about the server's own folders. Machine code of the first install that
 * launched on the local link works in them, and keeps working in them after the server moves
 * away, so its sessions resume in the same place. They are also the served folders only while
 * the current address is the local link of that same server folder.
 */
import { existsSync, readFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import { HOME_MACHINE_ID } from '../../execution_identity.ts';
import { local_server_address } from '../../server_link/logic.ts';
import { old_server_data_folder, read_old_server_location } from './server_move/old_servers.ts';
import { ExecutorValidationError } from '../protocol_errors.ts';
import type { ServerFolders } from './configuration.ts';
import { executor_link_server_folders } from './transport/executor_link.ts';

export function server_folders_path(root: string): string {
  return join(root, 'server-folders.json');
}
function read_server_folders(root: string): ServerFolders | null {
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(server_folders_path(root), 'utf8'));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw error;
  }
  const folders = value as Partial<Record<keyof ServerFolders, unknown>> | null;
  const paths = [folders?.tickets, folders?.chief, folders?.managers];
  if (!paths.every((path) => typeof path === 'string' && isAbsolute(path)))
    throw new ExecutorValidationError('The saved server folders are invalid.');
  return {
    tickets: folders!.tickets,
    chief: folders!.chief,
    managers: folders!.managers,
  } as ServerFolders;
}
/**
 * The work folders for this launch. Only the machine that was installed with its server works in
 * the server's folders, on the local link. That choice is saved, so a later launch on another
 * address keeps them. A launch on the link of a new server keeps them too when the server moved
 * away and came back: the Tickets of this machine still live in the old server folder.
 */
export function launch_server_folders(
  root: string,
  executor_id: string,
  server_url: string,
): ServerFolders | null {
  if (executor_id !== HOME_MACHINE_ID) return null;
  const saved = read_server_folders(root);
  const link = local_server_address(server_url);
  if (link === null) return saved;
  const folders = executor_link_server_folders(link);
  if (isDeepStrictEqual(saved, folders)) return folders;
  if (saved !== null && holds_work_of_moved_server(saved)) return saved;
  atomic_write_json(server_folders_path(root), { ...folders });
  return folders;
}
/** An existing folder keeps its Tickets, unless its own server is still the active one. */
function holds_work_of_moved_server(folders: ServerFolders): boolean {
  if (!existsSync(folders.tickets)) return false;
  return read_old_server_location(old_server_data_folder(folders))?.state !== 'active';
}
/** True while the current address is the local link whose server folder holds these folders. */
export function work_folders_are_served(folders: ServerFolders | null, address: string): boolean {
  if (folders === null) return false;
  const link = local_server_address(address);
  return link !== null && isDeepStrictEqual(executor_link_server_folders(link), folders);
}
