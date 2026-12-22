/** Work that nobody else has. A removal must never delete it. */
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { LOGS_DIRECTORY } from '../../../agent_homes/agent_home.ts';
import {
  ARTIFACTS_DIRECTORY,
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
  ticket_worktree,
} from '../../../files/logic/ticket_folder.ts';
import { executor_link_socket_path } from '../../../core/http/executor_link.ts';
import { executor_link_server_folders } from '../transport/executor_link.ts';
import type { MachineServerRecord } from '../../../server_link/contracts.ts';
import { OWNERSHIP_FILE, TICKET_ID_PATTERN } from '../../../ticket_workspaces/contracts.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { checkouts, entry_stat } from '../../../ticket_workspaces/filesystem/shared.ts';
import type { KeptWork, KeptWorkItem } from '../../wire.generated.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { error_code } from '../file_metadata.ts';
import { old_servers, read_old_server_location } from '../server_move/old_servers.ts';
import { CHIEF_OWNER } from '../transport/artifact_sync.ts';
import { checkout_only_here, is_rebuilt } from './checkout.ts';
import type { MachineArtifactSync } from '../transport/artifact_sync.ts';
import type { HomeDepartures } from '../transport/home_departure.ts';
import { ARRIVAL_NAMES, EARLIER_FILES } from '../../logic/arrival_names.ts';

const SHOWN_ITEMS = 200;
/** Each folder can ask origin, so a few go at one time. */
const SEARCHES = 4;
const MANAGER_FOLDER = /^(?:si|m)_[0-9a-z]+$/;
/** What Regular Staff puts in a Ticket folder. Its artifacts and logs have a check of their own. */
const TICKET_ENTRIES = new Set<string>([
  OWNERSHIP_FILE,
  'AGENTS.md',
  'CLAUDE.md',
  ARTIFACTS_DIRECTORY,
  LOGS_DIRECTORY,
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
  ...ARRIVAL_NAMES.filter((name) => name !== EARLIER_FILES),
]);
const OLDER_FILES = 'older files that a move set aside';

export interface KeptWorkOptions {
  readonly paths: ExecutorPaths;
  /** The account home. */
  readonly home: string;
  readonly tickets: Pick<MachineArtifactSync, 'only_here'>;
  readonly managers: Pick<MachineArtifactSync, 'only_here'>;
  readonly departures: Pick<HomeDepartures, 'has_departed'>;
  readonly git: WorkspaceOptions['git_execution'];
  readonly server: () => MachineServerRecord;
}
async function names_in(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).sort();
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '')) return [];
    throw error;
  }
}
/** Claude leaves its own lock in the folder of a Ticket. */
async function only_agent_lock(folder: string): Promise<boolean> {
  return (await names_in(join(folder, '.claude'))).every((name) => name.endsWith('.lock'));
}
export class KeptWorkSearch {
  private readonly options: KeptWorkOptions;
  private readonly items: KeptWorkItem[] = [];
  constructor(options: KeptWorkOptions) {
    this.options = options;
  }
  private keep(owner_id: string, path: string, reason: string): void {
    this.items.push({ owner_id, path, reason });
  }
  async find(signal: AbortSignal): Promise<KeptWork> {
    const { paths, home } = this.options;
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
    const servers = await old_servers({ platform, home, saved_folders: paths.server_folders });
    const searches: (() => Promise<void>)[] = [];
    const add_tickets = async (root: string, own: boolean) => {
      for (const name of await names_in(root)) {
        const id = new RegExp(`^(${TICKET_ID_PATTERN})(?:-|$)`).exec(name)?.[1];
        if (id) searches.push(() => this.ticket(id, join(root, name), own, signal));
        else if (!is_rebuilt(name)) this.keep('', join(root, name), 'a folder beside the Tickets');
      }
    };
    await add_tickets(paths.ticket_folders, true);
    const homes = new Map<string, string>();
    for (const root of [paths.managers, paths.former_manager_root])
      for (const name of root === null ? [] : await names_in(root)) {
        if (!MANAGER_FOLDER.test(name)) {
          if (!name.startsWith('.home-probe-'))
            this.keep('', join(root!, name), 'a folder beside the homes');
          continue;
        }
        const owner = paths.manager_workspaces.owner_for_folder(name);
        homes.set(owner, paths.manager_home(owner));
      }
    homes.set(CHIEF_OWNER, paths.chief_home);
    for (const [owner, folder] of homes)
      searches.push(() => this.home(owner, folder, paths.server_folders === null, signal));
    for (const { root } of servers) {
      this.old_server(root);
      const folders = executor_link_server_folders(
        executor_link_socket_path(join(root, 'data/planner.db')),
      );
      if (folders.tickets === paths.ticket_folders) continue;
      await add_tickets(folders.tickets, false);
      for (const name of await names_in(folders.managers))
        if (MANAGER_FOLDER.test(name))
          searches.push(() => this.home(name, join(folders.managers, name), false, signal));
      searches.push(() => this.home(CHIEF_OWNER, folders.chief, false, signal));
    }
    const queue = searches.values();
    await Promise.all(
      Array.from({ length: SEARCHES }, async () => {
        for (const search of queue) {
          signal.throwIfAborted();
          await search();
        }
      }),
    );
    this.items.sort((a, b) => (a.path < b.path ? -1 : 1));
    return { items: this.items.slice(0, SHOWN_ITEMS), count: this.items.length };
  }
  /** Only a server that this machine's present server took over can go. */
  private old_server(root: string): void {
    const location = read_old_server_location(join(root, 'data'));
    const { server_id, highest_move_number } = this.options.server();
    if (
      location?.state !== 'moved' ||
      location.server_id !== server_id ||
      location.move_number >= highest_move_number
    )
      this.keep('', root, 'a server that did not move to your present home');
  }
  /** `own` is false for the folders of an old server that this machine does not work in. */
  private async ticket(
    owner_id: string,
    folder: string,
    own: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    await this.checkouts_in(owner_id, folder, signal);
    const names = await names_in(folder);
    const worktree = ticket_worktree(folder);
    if ((await names_in(worktree)).length && !(await entry_stat(join(worktree, '.git'))))
      this.keep(owner_id, worktree, 'files in a work folder without Git');
    for (const name of names)
      if (name === EARLIER_FILES) this.keep(owner_id, join(folder, name), OLDER_FILES);
      else if (
        !TICKET_ENTRIES.has(name) &&
        !is_rebuilt(name) &&
        !name.startsWith('.clone-') &&
        !(name === '.claude' && (await only_agent_lock(folder)))
      )
        this.keep(owner_id, join(folder, name), 'work beside the checkout');
    // An old server took this folder from another machine, and its move copied each file.
    const served_copy =
      this.options.paths.server_folders !== null && !names.includes(OWNERSHIP_FILE);
    if (!own || served_copy) return;
    for (const path of await this.options.tickets.only_here(owner_id))
      this.keep(owner_id, join(folder, path), 'a file that Regular Staff did not take');
  }
  private async checkouts_in(owner_id: string, folder: string, signal: AbortSignal): Promise<void> {
    const options = { git_execution: this.options.git, signal };
    const cache = join(folder, BUILD_CACHE_DIRECTORY);
    for (const checkout of [...(await checkouts(folder)), ...(await checkouts(cache))])
      for (const reason of await checkout_only_here(checkout, folder, options))
        this.keep(owner_id, checkout, reason);
  }
  /** `own` is false when the server served the artifacts of this home itself. */
  private async home(
    owner_id: string,
    folder: string,
    own: boolean,
    signal: AbortSignal,
  ): Promise<void> {
    const names = await names_in(folder);
    if ((await names_in(join(folder, EARLIER_FILES))).length)
      this.keep(owner_id, join(folder, EARLIER_FILES), OLDER_FILES);
    const content = names.filter((name) => name !== EARLIER_FILES);
    await this.checkouts_in(owner_id, folder, signal);
    if (!content.length || (await this.options.departures.has_departed(owner_id, folder, signal)))
      return;
    // The Boss's artifacts have no sync, so nothing proves that the server has them.
    if (owner_id === CHIEF_OWNER || content.some((name) => name !== ARTIFACTS_DIRECTORY))
      this.keep(owner_id, folder, 'its home, with its notes, rules and logs');
    else if (own)
      for (const path of await this.options.managers.only_here(owner_id))
        this.keep(owner_id, join(folder, path), 'a file that Regular Staff did not take');
  }
}
