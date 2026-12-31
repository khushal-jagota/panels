/**
 * Removes one home. Until its folder has another name, the home is whole and can start again. After
 * that, each new try goes on to the end. Outside the folder, only what the list names is deleted,
 * and only while it still is what the list says.
 */
import { home_command_wrapper } from './logic/home.ts';
import { STAFF_COMMAND, owns_legacy_command } from './commands.ts';
import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  existsSync,
  lstatSync,
  openSync,
  readdirSync,
  readFileSync,
} from 'node:fs';
import { access, lstat, readFile, readlink, rename, rmdir, stat } from 'node:fs/promises';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { loadConfig } from '../core/config.ts';
import { fsync_directory_sync } from '../core/fsync.ts';
import { probe_loopback_port } from '../core/http/loopback_port.ts';
import { flock } from '../core/locks/flock.ts';
import { runtime_authority_path } from '../core/locks/index.ts';
import { path_is_within } from '../core/path_containment.ts';
import { is_record } from '../core/records.ts';
import { resolve_path_sync } from '../core/path_resolution.ts';
import { atomic_write_json } from '../environments/updates/attempts.ts';
import { selected_release } from '../environments/updates/installer/selection.ts';
import { ExecutorPaths } from '../executor/machine/configuration.ts';
import { login_folders_on_disk } from '../executor/machine/login_folders/delete.ts';
import { account_folders, LOGIN_FOLDERS } from '../executor/machine/login_folders/index.ts';
import {
  erase_failure,
  own_simulators,
  own_skills,
  remove_tree,
} from '../executor/machine/removal/erase.ts';
import { absent, names_in, own_scratch_folders } from '../executor/machine/removal/owned.ts';
import { account_driver_folders } from '../executor/machine/skills/legacy_server_links.ts';
import { resolve_server_lifecycle_lease_path } from '../lifecycle/lease.ts';
import { GBRAIN_HELPER } from '../executor/imessage/gbrain_helper.ts';
import { copied_skill_source } from '../skills/native_publication.ts';
import { checkouts } from '../ticket_workspaces/filesystem/shared.ts';
import { SCRATCH_ROOT_NAME } from '../worker_supervision/config.ts';
import { HOME_LOCK_WAIT_SECONDS } from './configuration.ts';
import type { HomeInstallHost, HomePlace, HomeServiceControl, LeftThing } from './contracts.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { home_paths } from './home_work.ts';
import { remove_leftovers } from './leftovers.ts';
import { every_form, home_move_folder, INSTALLED_NAMES } from './names.ts';
import { HomeRefusal, refusal_words } from './refusal_words.ts';

export interface HomeRemovalDependencies {
  readonly host: HomeInstallHost;
  readonly execution: ReleaseExecution;
  readonly services: HomeServiceControl;
  /** Signs out each account that the person added to this home. Returns those with no proof. */
  readonly sign_out: (
    root: string,
    environment: Readonly<NodeJS.ProcessEnv>,
    /** The machine code of others. A copy of a home has the same accounts, and they stay. */
    others: readonly ExecutorPaths[],
  ) => Promise<LeftThing[]>;
  readonly remove_tailscale_entries: (port: number) => Promise<LeftThing[]>;
  readonly mount_points: () => Promise<readonly string[]>;
  readonly remove_simulators: (ids: readonly string[]) => Promise<void>;
  /**
   * Asks for `finish_removal` in a new process of the home's own program, from its new place. Null when
   * this process does not run from the home, so it can go on itself.
   */
  readonly go_on_in: (root: string, folder: string) => Promise<HomeRemovalAnswer> | null;
}
export type HomeRemovalAnswer =
  /** Only the program and the list are left, in `folder`. The caller deletes that folder. */
  | { readonly answer: 'removed'; readonly folder: string; readonly left: readonly LeftThing[] }
  | {
      readonly answer: 'not_finished';
      /** The request that goes on from here. */
      readonly try_again: 'turn_off' | 'turn_on' | 'look_at_work' | 'remove' | 'finish_removal';
      readonly reason: string;
      readonly still_running: readonly string[];
    };
export interface RemovableHome extends HomePlace {
  readonly port: number;
}
/** What else Regular Staff has in this account. */
export interface Neighbors {
  /** The port is null when nobody could read it. */
  readonly homes: readonly { readonly root: string; readonly port: number | null }[];
  /** The machine code of a join, or null. */
  readonly joined: readonly string[];
}

/** It goes only while this is still true. */
type Proof =
  | { readonly link: string }
  | { readonly sha256: string }
  | { readonly copied_from: string }
  /** The entry of a work folder in a repository of the person. */
  | { readonly work_folder: string };
interface OutsideFile {
  readonly path: string;
  readonly proof: Proof;
}
interface RemovalList {
  readonly version: 1;
  readonly root: string;
  readonly port: number;
  readonly files: readonly OutsideFile[];
  /** They lead to the home, and go last. A person can name the home by such a link. */
  readonly links: readonly OutsideFile[];
  readonly comeback_units: readonly string[];
  readonly scratch: readonly string[];
  readonly simulators: readonly string[];
  /** Null when something else uses the same port, so nobody knows whose entry it is. */
  readonly tailscale_port: number | null;
  readonly left: readonly LeftThing[];
}

const LIST = INSTALLED_NAMES.home_removal_list.newest;
const present = (path: string): boolean => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
const with_suffix = (root: string, name: 'home_removing_suffix' | 'home_removed_suffix') =>
  every_form(INSTALLED_NAMES[name]).map((suffix) => root + suffix);
const removing_folder = (root: string): string => {
  const names = with_suffix(root, 'home_removing_suffix');
  return names.find(present) ?? names[0]!;
};
const removed_folder = (root: string): string => {
  const names = with_suffix(root, 'home_removed_suffix');
  return names.find(present) ?? names[0]!;
};
function read_list(folder: string): RemovalList {
  const value: unknown = JSON.parse(readFileSync(join(folder, LIST), 'utf8'));
  if (!is_record(value) || value.version !== 1 || typeof value.root !== 'string')
    throw new Error(`The list of the removal is not valid: ${join(folder, LIST)}`);
  return value as unknown as RemovalList;
}
/** A person can have a folder with such a name. */
const has_list = (folder: string): boolean => present(join(folder, LIST));
export interface StartedRemoval {
  /**
   * Where the home was. `finish_removal` goes on. A new home can be there now, and `remove` would
   * mean that one.
   */
  readonly root: string;
  readonly state: 'removing' | 'removed';
}
/** The removals beside the usual folders of a home. */
export async function started_removals(usual_roots: readonly string[]): Promise<StartedRemoval[]> {
  const found: StartedRemoval[] = [];
  for (const parent of new Set(usual_roots.map((root) => dirname(root))))
    for (const name of await names_in(parent)) {
      const path = join(parent, name);
      for (const [suffix, state] of [
        ['home_removing_suffix', 'removing'],
        ['home_removed_suffix', 'removed'],
      ] as const)
        for (const end of every_form(INSTALLED_NAMES[suffix]))
          if (name.endsWith(end) && has_list(path))
            found.push({ root: path.slice(0, -end.length), state });
    }
  return found;
}
/** True when a removal of this home passed the point of no return. */
export const removal_started = (root: string): boolean => has_list(removing_folder(root));
/** True when only the caller's own deletion is left. */
export const removal_ended = (root: string): boolean => has_list(removed_folder(root));

// --- Before anything changes ----------------------------------------------------------------

/** A deletion goes into a mount. A folder of the same disk can be mounted too. */
async function mount_inside(
  folders: readonly string[],
  deps: HomeRemovalDependencies,
): Promise<string | undefined> {
  return (await deps.mount_points()).find((mount) =>
    folders.some((folder) => path_is_within(folder, mount)),
  );
}
/** Every reason to refuse that can be known now. */
export async function refuse_removal(
  home: RemovableHome,
  { homes, joined }: Neighbors,
  deps: HomeRemovalDependencies,
): Promise<void> {
  const { root } = home;
  const own = join(root, 'machine/data');
  if (home.machines.length !== 1 || home.machines[0]!.root !== own)
    throw new HomeRefusal(
      'This home moved to this computer, and the part that runs its agents is in another folder. Regular Staff cannot remove such a home yet. You can turn it off.',
    );
  const inside = [deps.host.account_home, ...homes.map((other) => other.root), ...joined].find(
    (path) => path !== null && path_is_within(root, path),
  );
  if (inside != null)
    throw new HomeRefusal(`${inside} is inside the folder of this home, so the home stays.`);
  const around = homes.find((other) => path_is_within(other.root, root));
  if (around) throw new HomeRefusal(`This home is inside the folder ${around.root}, so it stays.`);
  const parent = dirname(root);
  const info = await lstat(root);
  if (!info.isDirectory() || info.uid !== process.getuid!())
    throw new HomeRefusal(`The folder ${root} belongs to another account.`);
  const scratch = await own_scratch_folders(home_paths(root), deps.host.account_home);
  const mount = await mount_inside([root, ...scratch], deps);
  if (mount !== undefined)
    throw new HomeRefusal(
      `Another disk or folder is connected at ${mount}. The removal can delete what is on it, so the home stays. Disconnect it, then try again.`,
    );
  const can_rename = await access(parent, constants.W_OK | constants.X_OK).then(
    () => true,
    () => false,
  );
  if (!can_rename)
    throw new HomeRefusal(
      `This account cannot rename the folder ${root}, so the home cannot be removed.`,
    );
  const in_the_way = [removing_folder(root), removed_folder(root)].find(
    (path) => present(path) && !has_list(path),
  );
  if (in_the_way !== undefined)
    throw new HomeRefusal(`The folder ${in_the_way} is in the way. Move it, then try again.`);
}

// --- The list ---------------------------------------------------------------------------------

const sha256 = (content: Buffer) => createHash('sha256').update(content).digest('hex');
async function proof_of(path: string): Promise<Proof> {
  const info = await lstat(path);
  return info.isSymbolicLink()
    ? { link: await readlink(path) }
    : { sha256: sha256(await readFile(path)) };
}
/** True for an entry that Git made for a work folder at `work_folder`. */
async function is_work_folder_entry(entry: string, work_folder: string): Promise<boolean> {
  const read = (name: string) => readFile(join(entry, name), 'utf8').catch(() => null);
  return (
    basename(dirname(entry)) === 'worktrees' &&
    (await read('gitdir'))?.trim() === join(work_folder, '.git') &&
    (await read('HEAD')) !== null &&
    (await read('commondir')) !== null
  );
}
/** Older work folders are attached to a repository that the person has somewhere else. */
async function work_folder_entries(folders: readonly string[], root: string) {
  const entries: OutsideFile[] = [];
  const left: LeftThing[] = [];
  for (const folder of folders)
    try {
      for (const checkout of await checkouts(folder)) {
        const link = join(checkout, '.git');
        if (!(await lstat(link)).isFile()) continue;
        const entry = /^gitdir: (\/.+)$/m.exec(await readFile(link, 'utf8'))?.[1];
        if (entry === undefined || path_is_within(root, entry)) continue;
        if (await is_work_folder_entry(entry, checkout))
          entries.push({ path: entry, proof: { work_folder: checkout } });
      }
    } catch (error) {
      left.push({
        what: folder,
        reason: `Not sure. This folder could not be read, so a repository of yours can still name a work folder in it. (${refusal_words(error)})`,
      });
    }
  return { entries, left };
}
/** The folders of the home that its settings put somewhere else. */
async function folders_elsewhere(
  home: HomePlace,
  { host, services }: HomeRemovalDependencies,
): Promise<LeftThing[]> {
  const words = {
    backup_dir: 'The backups of this home. They are yours, so they stay.',
    logs_dir: 'The logs of this home. A person chose this folder, so it stays.',
    workspace_root: 'Work folders of this home. A person chose this folder, so it stays.',
  };
  try {
    const environment = await services.environment(home, 'home');
    const config = loadConfig(join(home.root, 'data/config.yaml'), environment, {
      home: host.account_home,
    });
    return (Object.keys(words) as (keyof typeof words)[]).flatMap((key) => {
      const path = config[key] === null ? null : resolve_path_sync(config[key]);
      return path === null || path_is_within(home.root, path) || !existsSync(path)
        ? []
        : [{ what: path, reason: words[key] }];
    });
  } catch (error) {
    return [
      {
        what: 'The backups',
        reason: `Not sure. The settings of this home could not be read, so its backups can be in another folder. (${refusal_words(error)})`,
      },
    ];
  }
}
const paths_of = ({ homes, joined }: Neighbors): ExecutorPaths[] => [
  ...homes.map((other) => home_paths(other.root)),
  ...joined.map((root) => new ExecutorPaths(root)),
];
/** The home is off, and nothing is deleted yet. */
async function find_outside(
  home: RemovableHome,
  { homes, joined }: Neighbors,
  usual_links: readonly string[],
  deps: HomeRemovalDependencies,
): Promise<RemovalList> {
  const { root, port } = home;
  const { host, services } = deps;
  const { account_home } = host;
  const paths = home_paths(root);
  const files: OutsideFile[] = [];
  const left: LeftThing[] = [];

  const starts = await services.start_files(home);
  for (const path of starts.own) files.push({ path, proof: await proof_of(path) });
  for (const what of starts.unsure)
    left.push({ what, reason: 'Not sure. It has a name of this home, but no proof is in it.' });

  for (const name of [...every_form(INSTALLED_NAMES.command), STAFF_COMMAND]) {
    const path = join(account_home, name);
    if (!present(path)) continue;
    const entry = lstatSync(path);
    const link = entry.isSymbolicLink();
    if (!(link ? await stat(path).catch(() => null) : entry)?.isFile()) continue;
    const text = await readFile(path, 'utf8').catch(() => '');
    if (
      !link &&
      (name === STAFF_COMMAND
        ? text === home_command_wrapper(root, 'staff')
        : owns_legacy_command(account_home, root, text))
    )
      files.push({ path, proof: await proof_of(path) });
    else if (text.includes(root + '/'))
      left.push({ what: path, reason: 'A person changed this command, so it stays.' });
  }

  const machine_environment = await services.environment(home, 'machine');
  for (const path of await own_skills({
    paths,
    environment: { ...machine_environment, HOME: account_home },
  })) {
    if (path_is_within(root, path)) continue;
    const copied_from = copied_skill_source(dirname(path), basename(path));
    files.push({ path, proof: copied_from ? { copied_from } : await proof_of(path) });
  }

  // A copy of a home has the same Tickets, so a folder can belong to two homes.
  const others = paths_of({ homes, joined });
  const of_others = new Set<string>();
  for (const other of others)
    for (const path of await own_scratch_folders(other, account_home)) of_others.add(path);
  const own = new Set(await own_scratch_folders(paths, account_home));
  const scratch = [...own].filter((path) => !of_others.has(path));
  const scratch_root = join(account_home, SCRATCH_ROOT_NAME);
  for (const name of await names_in(scratch_root)) {
    const what = join(scratch_root, name);
    if (own.has(what) ? of_others.has(what) : !of_others.has(what) && /-[0-9a-f]{6}$/.test(name))
      left.push({ what, reason: 'Not sure. No proof says whose temporary folder this is.' });
  }

  const linked = await work_folder_entries(
    [
      paths.ticket_folders,
      paths.managers,
      ...(paths.former_manager_root === null ? [] : [paths.former_manager_root]),
      paths.chief_home,
      join(root, 'workspaces'),
      ...account_folders(join(paths.root, LOGIN_FOLDERS)).flatMap(({ folder, is_link }) =>
        is_link ? [] : [folder],
      ),
      ...scratch,
    ],
    root,
  );
  files.push(...linked.entries);
  left.push(...linked.left, ...(await folders_elsewhere(home, deps)));

  const lock = runtime_authority_path(join(root, 'data/planner.db'));
  if (present(lock)) files.push({ path: lock, proof: await proof_of(lock) });

  const same_port = homes.find((other) => other.port === port || other.port === null);
  // The home is off, so another program answers there.
  const port_in_use = await probe_loopback_port(port).then(
    () => false,
    () => true,
  );
  if (same_port || port_in_use)
    left.push({
      what: 'The address in Tailscale',
      reason: `Not sure. ${same_port ? `The home in ${same_port.root}` : 'Another program'} can use the same port ${port}, so an entry for it stays.`,
    });
  return {
    version: 1,
    root,
    port,
    files,
    links: await Promise.all(
      usual_links.map(async (path) => ({ path, proof: await proof_of(path) })),
    ),
    comeback_units: starts.comeback_units,
    scratch: present(home_move_folder(root)) ? [...scratch, home_move_folder(root)] : scratch,
    simulators: host.system === 'darwin' ? await own_simulators(paths) : [],
    tailscale_port: same_port || port_in_use ? null : port,
    left,
  };
}

// --- The point of no return ---------------------------------------------------------------

/** The caller holds the locks of the updates, and the home is off. */
export async function remove_off_home(
  home: RemovableHome,
  neighbors: Neighbors,
  usual_links: readonly string[],
  deps: HomeRemovalDependencies,
): Promise<HomeRemovalAnswer | null> {
  const { root } = home;
  const { signal } = deps.execution;
  let signed_out = false;
  try {
    const list = await find_outside(home, neighbors, usual_links, deps);
    const path = join(root, LIST);
    atomic_write_json(path, { ...list });
    // On a Mac a login is named for the path of its folder, so this comes before the rename.
    const { HOME, PATH, XDG_RUNTIME_DIR } = deps.host.environment;
    signed_out = login_folders_on_disk(join(root, 'machine/data')).length > 0;
    const signed_in = await deps.sign_out(
      root,
      {
        ...{ HOME, PATH, XDG_RUNTIME_DIR },
        ...(await deps.services.environment(home, 'machine')),
      },
      paths_of(neighbors),
    );
    if (signed_in.length) atomic_write_json(path, { ...list, left: [...list.left, ...signed_in] });
    const old = removed_folder(root);
    if (present(old)) await remove_tree(old);
    signal.throwIfAborted();
    const [folder] = with_suffix(root, 'home_removing_suffix');
    await rename(root, folder!);
    fsync_directory_sync(dirname(root));
    return null;
  } catch (error) {
    signal.throwIfAborted();
    return {
      answer: 'not_finished',
      try_again: 'remove',
      reason: `Regular Staff is off, and none of your files is deleted yet. ${signed_out ? 'The agent accounts that you added can be signed out already. ' : ''}Try again. (${refusal_words(error)})`,
      still_running: [],
    };
  }
}
/**
 * True also when nobody can read the folder. An install writes here before it writes anything
 * outside.
 */
export function home_is_there(root: string): boolean {
  try {
    return readdirSync(root).length > 0;
  } catch (error) {
    return !absent(error);
  }
}
const is_there_again = (root: string) =>
  `Not sure. A home is in ${root} again, and this can belong to it.`;
/** After the rename. It can run any number of times. It never touches a home in `root`. */
export async function finish_removal(
  root: string,
  deps: HomeRemovalDependencies,
): Promise<HomeRemovalAnswer> {
  const folder = removing_folder(root);
  if (present(folder)) {
    try {
      const elsewhere = deps.go_on_in(root, folder);
      if (elsewhere !== null) return await elsewhere;
      const other = await with_list_held(folder, () => delete_everything(root, folder, deps));
      if (other !== null) return other;
    } catch (error) {
      deps.execution.signal.throwIfAborted();
      return {
        answer: 'not_finished',
        try_again: 'finish_removal',
        reason: `The removal is not finished. ${erase_failure(error)} Try again, and it goes on.`,
        still_running: [],
      };
    }
  }
  const removed = removed_folder(root);
  const { links, left: kept } = read_list(removed);
  const left = [...kept];
  for (const link of links) {
    if (!present(link.path) || !(await still_proven(link))) continue;
    if (home_is_there(root)) left.push({ what: link.path, reason: is_there_again(root) });
    else await remove_tree(link.path);
  }
  return { answer: 'removed', folder: removed, left };
}
/** One removal at a time. The system frees the lock when its owner ends. */
async function with_list_held(
  folder: string,
  action: () => Promise<void>,
): Promise<HomeRemovalAnswer | null> {
  // The folder keeps this lock when it gets another name.
  const lock = openSync(folder, 'r');
  try {
    const until = performance.now() + HOME_LOCK_WAIT_SECONDS * 1000;
    while (flock(lock, 'try-exclusive') !== 0) {
      if (performance.now() >= until)
        return {
          answer: 'not_finished',
          try_again: 'finish_removal',
          reason: 'Another try of this removal still runs. Wait some seconds, then try again.',
          still_running: [],
        };
      await pause(200);
    }
    // The other try can have reached the end while this one waited.
    if (present(folder)) await action();
    return null;
  } finally {
    closeSync(lock);
  }
}
async function still_proven({ path, proof }: OutsideFile): Promise<boolean> {
  if ('copied_from' in proof)
    return copied_skill_source(dirname(path), basename(path)) === proof.copied_from;
  const info = await lstat(path);
  if ('work_folder' in proof)
    return (
      info.isDirectory() &&
      !present(proof.work_folder) &&
      (await is_work_folder_entry(path, proof.work_folder))
    );
  if ('link' in proof) return info.isSymbolicLink() && (await readlink(path)) === proof.link;
  return info.isFile() && sha256(await readFile(path)) === proof.sha256;
}
async function delete_everything(
  root: string,
  folder: string,
  deps: HomeRemovalDependencies,
): Promise<void> {
  const { host, services, execution } = deps;
  const list = read_list(folder);
  const left: LeftThing[] = [...list.left];
  /** One thing that cannot go must not keep the rest. */
  const remove = (path: string) =>
    remove_tree(path).catch((error: unknown) => {
      left.push({ what: path, reason: erase_failure(error) });
    });
  const mount = await mount_inside([folder, ...list.scratch], deps);
  if (mount !== undefined)
    throw new Error(`Another disk or folder is connected at ${mount}. Disconnect it.`);
  // A person can install or restore a home here at any moment. Its files can have the same content,
  // so a proof is not enough, and each deletion outside looks again.
  const leave = (what: string) => left.push({ what, reason: is_there_again(root) });
  const paths_now = home_paths(root);
  // An entry of a work folder can go only after that folder.
  for (const path of list.scratch) {
    execution.signal.throwIfAborted();
    const taken =
      home_is_there(root) &&
      (await own_scratch_folders(paths_now, host.account_home)).includes(path);
    if (taken) leave(path);
    else await remove(path);
  }
  await rmdir(join(host.account_home, SCRATCH_ROOT_NAME)).catch(() => {});
  for (const file of list.files) {
    execution.signal.throwIfAborted();
    if (!present(file.path)) continue;
    const is_proven = await still_proven(file);
    if (home_is_there(root)) leave(file.path);
    else if (is_proven) await remove(file.path);
    else
      left.push({
        what: file.path,
        reason: 'Not sure. It is not the same as at the start of the removal.',
      });
  }
  await services.forget_files().catch((error: unknown) => {
    execution.signal.throwIfAborted();
    left.push({
      what: 'The service manager',
      reason: `It can still know the deleted start files. The next login clears that. (${refusal_words(error)})`,
    });
  });
  for (const unit of list.comeback_units) {
    execution.signal.throwIfAborted();
    const what = `The crontab line for ${unit}`;
    if (home_is_there(root)) leave(what);
    else if (host.remove_comeback?.(unit) === false)
      left.push({
        what,
        reason: 'Not sure. The crontab could not be read or written. Look with: crontab -l',
      });
  }
  execution.signal.throwIfAborted();
  if (list.tailscale_port !== null)
    if (home_is_there(root)) leave('The address in Tailscale');
    else left.push(...(await deps.remove_tailscale_entries(list.tailscale_port)));
  const kept = home_is_there(root) ? await own_simulators(paths_now) : [];
  for (const id of list.simulators) if (kept.includes(id)) leave(`The simulator ${id} of Xcode`);
  const simulators = list.simulators.filter((id) => !kept.includes(id));
  if (simulators.length)
    await deps.remove_simulators(simulators).catch((error: unknown) => {
      execution.signal.throwIfAborted();
      left.push({
        what: `Simulators of Xcode: ${simulators.join(', ')}`,
        reason: `Not sure. Xcode did not delete them. (${refusal_words(error)})`,
      });
    });

  // The program must stay whole, because another try can need it.
  const program = new Set([LIST, 'app']);
  try {
    program.add(basename(selected_release(folder)));
  } catch {
    // A broken program is only a folder that the caller deletes.
  }
  let failure: unknown;
  for (const name of await names_in(folder)) {
    execution.signal.throwIfAborted();
    if (program.has(name)) continue;
    await remove_tree(join(folder, name)).catch((error: unknown) => {
      // One file must not keep the rest.
      failure ??= error;
    });
  }
  if (failure !== undefined) throw failure;
  remove_leftovers(dirname(root), execution);
  left.push(...(await stays_for_others(host, list.port)));
  atomic_write_json(join(folder, LIST), { ...list, left });
  await rename(folder, with_suffix(root, 'home_removed_suffix')[0]!);
  fsync_directory_sync(dirname(root));
}

// --- What stays ---------------------------------------------------------------------------

async function stays_for_others(host: HomeInstallHost, port: number): Promise<LeftThing[]> {
  const { uid, username } = userInfo();
  const at_home = (...names: string[]) => join(host.account_home, ...names);
  const administrator = `An administrator put it there, so only an administrator can delete it. This does it: sudo sh regular_staff_keep_running.sh --remove ${username}`;
  const known: [string, string][] = [
    ...every_form(INSTALLED_NAMES.agent_programs_folder).flatMap((name): [string, string][] => [
      [at_home('.local/share', name, 'backends'), 'The programs of the agents. The agents stay.'],
      [at_home('.local/share', name, 'npm'), 'It updates the programs of the agents.'],
    ]),
    ...account_driver_folders({ HOME: host.account_home }).map((path): [string, string] => [
      path,
      'The agents use it, also for work outside this home. The agents stay.',
    ]),
    [
      resolve_server_lifecycle_lease_path(port),
      'An empty file. Only the port is in its name, so another program can use it.',
    ],
  ];
  if (host.system === 'darwin')
    known.push([
      at_home('Applications', GBRAIN_HELPER),
      'An older Regular Staff can have put it there to read Messages and Contacts, and another program can use it too. If you do not need it, turn it off in System Settings, under Login Items, and move it to the Trash.',
    ]);
  else {
    for (const prefix of every_form(INSTALLED_NAMES.linux_comeback_file_prefix))
      known.push([`/etc/cron.d/${prefix}${uid}`, administrator]);
    for (const name of every_form(INSTALLED_NAMES.linux_protection_file))
      known.push([`/etc/systemd/system/user@${uid}.service.d/${name}`, administrator]);
    known.push([at_home('.config/systemd/user/exit.target'), administrator]);
    known.push([
      `/var/lib/systemd/linger/${username}`,
      '"Stay on after logout" stays, because other programs can use it.',
    ]);
  }
  return known.flatMap(([what, reason]) => (present(what) ? [{ what, reason }] : []));
}
