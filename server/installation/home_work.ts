/**
 * The work on this computer that a removal of a home ends or deletes. It changes nothing. A check
 * that fails says so, because a person can read a zero as "delete it".
 */
import { existsSync } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { executor_link_socket_path } from '../core/http/executor_link.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';
import { account_folders, LOGIN_FOLDERS } from '../executor/machine/login_folders/index.ts';
import { work_folders } from '../executor/machine/login_folders/work_folders.ts';
import { checkout_only_here } from '../executor/machine/removal/checkout.ts';
import { KeptWorkSearch } from '../executor/machine/removal/kept_work.ts';
import { names_in } from '../executor/machine/removal/owned.ts';
import { read_server_database } from '../executor/machine/server_move/old_servers.ts';
import { CHIEF_OWNER } from '../executor/machine/transport/artifact_sync.ts';
import { executor_link_server_folders } from '../executor/machine/transport/executor_link.ts';
import type { KeptWork, KeptWorkItem } from '../executor/wire.generated.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import type { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { ticket_is_archived } from '../managers/supervisors.ts';
import { checkouts } from '../ticket_workspaces/filesystem/shared.ts';
import type { WorkspaceOptions } from '../ticket_workspaces/contracts.ts';
import { create_worker_supervision_runtime } from '../worker_supervision/composition.ts';
import { INSPECTION_SECONDS } from '../worker_supervision/config.ts';
import * as records from '../worker_supervision/records.ts';
import type { HomePlace } from './contracts.ts';
import { every_form, INSTALLED_NAMES } from './names.ts';
import { refusal_words } from './refusal_words.ts';

export type HomeWorkKind = 'open_tickets' | 'running_agents' | 'other_machines' | 'folders';
export type HomeWorkPart = { readonly what: HomeWorkKind } & (
  | {
      readonly count: number;
      /** For `folders`, the first ones. */
      readonly items?: readonly { readonly path: string; readonly reason: string }[];
    }
  /** Nobody knows the number. */
  | { readonly failed: string }
);
export interface HomeWorkOptions {
  readonly account_home: string;
  readonly signal: AbortSignal;
  readonly git: NonNullable<WorkspaceOptions['git_execution']>;
  readonly running_agents: (machine_root: string) => Promise<number>;
  /** Called as soon as a part is ready. */
  readonly report: (part: HomeWorkPart) => void;
}

/** The machine code of a home on this computer works in the folders of the home itself. */
export const home_paths = (root: string): ExecutorPaths =>
  new ExecutorPaths(
    join(root, 'machine/data'),
    executor_link_server_folders(executor_link_socket_path(join(root, 'data/planner.db'))),
  );

export async function look_at_work(
  home: HomePlace,
  options: HomeWorkOptions,
): Promise<HomeWorkPart[]> {
  const { signal, report } = options;
  const check = async (
    what: HomeWorkKind,
    read: () => number | Promise<number> | Promise<KeptWork>,
  ): Promise<HomeWorkPart> => {
    let part: HomeWorkPart;
    try {
      const found = await read();
      part =
        typeof found === 'number'
          ? { what, count: found }
          : {
              what,
              count: found.count,
              items: found.items.map(({ path, reason }) => ({ path, reason })),
            };
    } catch (error) {
      signal.throwIfAborted();
      part = { what, failed: refusal_words(error) };
    }
    report(part);
    return part;
  };
  return Promise.all([
    check('open_tickets', () =>
      count(
        home.root,
        `SELECT COUNT(*) AS found FROM tickets t WHERE t.stage<>'done' AND NOT ${ticket_is_archived('t')}`,
      ),
    ),
    check('other_machines', () =>
      count(
        home.root,
        'SELECT COUNT(*) AS found FROM machines WHERE removed_at_ms IS NULL AND is_home=0',
      ),
    ),
    check('running_agents', async () => {
      // A damaged address hides the machine code of a home.
      if (!home.machines.length)
        throw new Error('The part that runs the agents of this home was not found.');
      let sum = 0;
      for (const { root } of home.machines) sum += await options.running_agents(root);
      return sum;
    }),
    check('folders', () => folders_with_work(home.root, options)),
  ]);
}
function count(root: string, query: string): number {
  const found = read_server_database(join(root, 'data'), (database) =>
    database.prepare(query).get(),
  )?.found;
  if (typeof found !== 'number') throw new Error('The database of this home could not be read.');
  return found;
}

/** What an install and the updates put directly in the folder of a home. */
const OWN_ENTRIES = new Set([
  'app',
  'data',
  'logs',
  'workspaces',
  'machine',
  'agents',
  '.DS_Store',
  'installation-unfinished.json',
  ...every_form(INSTALLED_NAMES.home_removal_list),
]);
async function folders_with_work(root: string, options: HomeWorkOptions): Promise<KeptWork> {
  const { signal, git, account_home } = options;
  const paths = home_paths(root);
  const extra: KeptWorkItem[] = [];
  const keep = (path: string, reason: string) => extra.push({ owner_id: '', path, reason });
  const check = async (folder: string, around: string) => {
    for (const reason of await checkout_only_here(folder, around, { git_execution: git, signal }))
      keep(folder, reason);
  };
  for (const name of await names_in(root))
    if (!OWN_ENTRIES.has(name) && !/^\.(?:release|app)-/.test(name))
      keep(join(root, name), 'something that Regular Staff did not put there');
  const workspaces = join(root, 'workspaces');
  for (const name of await names_in(workspaces)) {
    const folder = join(workspaces, name);
    const found = await checkouts(folder);
    for (const checkout of found) await check(checkout, folder);
    if (await holds_something(folder, found)) keep(folder, 'files in a work folder without Git');
  }
  for (const { folder, is_link } of account_folders(join(paths.root, LOGIN_FOLDERS)))
    if (!is_link) for (const work of await work_folders(folder)) await check(work, folder);
  const nothing = { only_here: async () => [] };
  return new KeptWorkSearch({
    paths,
    home: account_home,
    // Each file and each note of the home itself goes, and the person hears that in any case. So
    // only code and folders that agents made count here.
    tickets: nothing,
    managers: nothing,
    departures: { has_departed: async () => false },
    deleted_managers: async (ids) => [...ids, CHIEF_OWNER],
    git,
    server: () => ({ server_id: null, highest_move_number: 0, server_url: '' }),
    servers: [],
    in_login_folders: extra,
  }).find(signal);
}
async function holds_something(path: string, except: readonly string[]): Promise<boolean> {
  if (except.includes(path)) return false;
  const entries = await readdir(path, { withFileTypes: true }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code === 'ENOTDIR') return null;
    throw error;
  });
  if (entries === null) return true;
  for (const entry of entries)
    if (!entry.isDirectory() || (await holds_something(join(path, entry.name), except)))
      return true;
  return false;
}

/** Every agent whose program runs now, from the records of the machine code. It ends nothing. */
export async function count_running_agents(
  machine_root: string,
  child_processes: ChildProcesses,
): Promise<number> {
  const folder = join(new ExecutorPaths(machine_root).run, 'worker-processes');
  if (!existsSync(folder)) return 0;
  const commands = new OneShotChildren(child_processes);
  const runtime = create_worker_supervision_runtime({ one_shot_children: commands });
  try {
    const context = await runtime.context(performance.now() / 1000 + INSPECTION_SECONDS);
    let running = 0;
    for (const name of await names_in(folder)) {
      if (!name.endsWith('.json')) continue;
      const record = await records.read(join(folder, name)).catch((error: unknown) => {
        // It ended after the list was read.
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      });
      if (!record || record.state === 'complete' || record.boot !== context.host.boot) continue;
      if (record.launchd) {
        if (!runtime.jobs) throw new Error('The jobs of the agents could not be read.');
        if (
          (await runtime.jobs.status(
            record.launchd,
            performance.now() / 1000 + INSPECTION_SECONDS,
          )) !== 'absent'
        )
          running++;
        continue;
      }
      const known = [record.root ?? record.owner, ...record.processes];
      let lives = false;
      for (const process of known)
        lives ||=
          process != null &&
          !(await context.primitives.is_absent(
            process,
            performance.now() / 1000 + INSPECTION_SECONDS,
          ));
      if (!lives && record.cgroup && runtime.cgroups)
        lives =
          (
            await runtime.cgroups.members(record.cgroup).catch((error: NodeJS.ErrnoException) => {
              if (error.code === 'ENOENT') return [];
              throw error;
            })
          ).length > 0;
      if (lives) running++;
    }
    return running;
  } finally {
    void runtime
      .close({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS })
      .catch(() => {});
    await runtime.shutdown_settled;
    commands.seal();
    await commands.settled();
  }
}
