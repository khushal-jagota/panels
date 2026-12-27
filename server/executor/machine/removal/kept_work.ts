/** Work that nobody else has. A removal must never delete it. */
import { basename, join } from 'node:path';
import { LOGS_DIRECTORY, instruction_file_names } from '../../../agent_homes/agent_home.ts';
import {
  ARTIFACTS_DIRECTORY,
  BUILD_CACHE_DIRECTORY,
  WORKTREE_DIRECTORY,
  ticket_worktree,
} from '../../../files/logic/ticket_folder.ts';
import { executor_link_socket_path } from '../../../core/http/executor_link.ts';
import { executor_link_server_folders } from '../transport/executor_link.ts';
import type { MachineServerRecord } from '../../../server_link/contracts.ts';
import { OWNERSHIP_FILE } from '../../../ticket_workspaces/contracts.ts';
import type { WorkspaceOptions } from '../../../ticket_workspaces/contracts.ts';
import { further_checkouts } from '../../../ticket_workspaces/filesystem/further_folders.ts';
import { checkouts, entry_stat } from '../../../ticket_workspaces/filesystem/shared.ts';
import type { KeptWork, KeptWorkItem } from '../../wire.generated.ts';
import { MAX_WORKSPACE_STATE_IDS, type ExecutorPaths } from '../configuration.ts';
import { old_servers } from '../server_move/old_servers.ts';
import { CHIEF_OWNER } from '../transport/artifact_sync.ts';
import {
  MANAGER_FOLDER,
  is_old_server_of,
  names_in,
  own_scratch_folders,
  ticket_of_folder,
} from './owned.ts';
import { checkout_only_here, is_rebuilt } from './checkout.ts';
import type { MachineArtifactSync } from '../transport/artifact_sync.ts';
import type { HomeDepartures } from '../transport/home_departure.ts';
import { ARRIVAL_NAMES, EARLIER_FILES } from '../../logic/arrival_names.ts';

const SHOWN_ITEMS = 200;
/** Each folder can ask origin, so a few go at one time. */
const SEARCHES = 4;
/** What Regular Staff puts in a Ticket folder. Its artifacts and logs have a check of their own. */
const TICKET_ENTRIES = new Set<string>([
  OWNERSHIP_FILE,
  ...instruction_file_names(),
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
  /** The answer of the home. */
  readonly deleted_managers: (
    ids: readonly string[],
    signal: AbortSignal,
  ) => Promise<readonly string[] | null>;
  readonly git: WorkspaceOptions['git_execution'];
  readonly server: () => MachineServerRecord;
  /** The other servers of the account to search. Without it, each one that this machine held. */
  readonly servers?: readonly { readonly root: string }[];
  /** Unsaved work that the removal of the added accounts found. */
  readonly in_login_folders?: readonly KeptWorkItem[];
}
/** Some agents leave a hidden folder with only their own lock. */
async function holds_only_locks(folder: string): Promise<boolean> {
  const names = await names_in(folder);
  return names.length > 0 && names.every((name) => name.endsWith('.lock'));
}
export class KeptWorkSearch {
  private readonly options: KeptWorkOptions;
  private readonly items: KeptWorkItem[] = [];
  constructor(options: KeptWorkOptions) {
    this.options = options;
    this.items.push(...(options.in_login_folders ?? []));
  }
  private keep(owner_id: string, path: string, reason: string): void {
    this.items.push({ owner_id, path, reason });
  }
  async find(signal: AbortSignal): Promise<KeptWork> {
    const { paths, home } = this.options;
    const platform = process.platform === 'darwin' ? 'darwin' : 'linux';
    const servers =
      this.options.servers ??
      (await old_servers({ platform, home, saved_folders: paths.server_folders }));
    const searches: (() => Promise<void>)[] = [];
    const add_tickets = async (root: string, own: boolean) => {
      for (const name of await names_in(root)) {
        const id = ticket_of_folder(name);
        if (id) searches.push(() => this.ticket(id, join(root, name), own, signal));
        else if (!is_rebuilt(name))
          this.keep('', join(root, name), 'a folder beside those of the Workers');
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
    const managers = [...homes.keys()];
    const deleted = new Set<string>();
    for (let start = 0; start < managers.length; start += MAX_WORKSPACE_STATE_IDS) {
      const batch = managers.slice(start, start + MAX_WORKSPACE_STATE_IDS);
      for (const id of (await this.options.deleted_managers(batch, signal)) ?? []) deleted.add(id);
    }
    homes.set(CHIEF_OWNER, paths.chief_home);
    for (const [owner, folder] of homes)
      searches.push(() =>
        // The person who deleted a Manager also deleted its notes, but not code that is not pushed.
        deleted.has(owner)
          ? this.checkouts_in(owner, folder, signal)
          : this.home(owner, folder, paths.server_folders === null, signal),
      );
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
    for (const folder of await own_scratch_folders(paths, home))
      searches.push(() =>
        this.checkouts_in(basename(folder).replace(/(?:_run)?-[0-9a-f]{6}$/, ''), folder, signal),
      );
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
    if (!is_old_server_of(root, this.options.server()))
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
    const further = new Set((await further_checkouts(folder)).map(([name]) => name));
    for (const name of names)
      if (name === EARLIER_FILES) this.keep(owner_id, join(folder, name), OLDER_FILES);
      else if (
        !TICKET_ENTRIES.has(name) &&
        !further.has(name) &&
        !(await entry_stat(join(folder, name)))?.isSymbolicLink() &&
        !is_rebuilt(name) &&
        !name.startsWith('.clone-') &&
        !(name.startsWith('.') && (await holds_only_locks(join(folder, name))))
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
