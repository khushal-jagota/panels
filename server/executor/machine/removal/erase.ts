/**
 * Deletes what Regular Staff put on this machine. Each step can run again after a failure or a
 * restart. The person's files, the agents, their own sign-ins and Tailscale are never named. The
 * logins of added accounts are in this machine's folder, and `sign_out.ts` ends them first.
 */
import { spawn } from 'node:child_process';
import { lstat, readFile, readlink, realpath, rm, rmdir, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { path_is_within } from '../../../core/path_containment.ts';
import { remove_owned_tree } from '../../../environments/release/archive.ts';
import { run_release_command } from '../../../environments/release/process.ts';
import { remove_darwin_home_service } from '../../../installation/darwin.ts';
import { linux_machine_root } from '../../../installation/service_definition.ts';
import { remove_linux_home_service } from '../../../installation/linux.ts';
import { production_home_dependencies } from '../../../installation/production.ts';
import type { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import type { MachineServerRecord } from '../../../server_link/contracts.ts';
import { copied_skill_source } from '../../../skills/native_publication.ts';
import { machine_server_path } from '../../../server_link/machine.ts';
import { credential_path } from '../../credential_file.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { error_code } from '../file_metadata.ts';
import { mac_installation_paths } from '../platform.ts';
import { old_server_command, old_servers } from '../server_move/old_servers.ts';
import { links_to_moved_folders } from '../runtime/installation_move.ts';
import { remove_service_manager_comeback } from '../runtime/service_manager_comeback.ts';
import { inventory, mac_simctl } from '../simulators/simctl.ts';
import { account_skill_homes } from '../skills/legacy_server_links.ts';
import { absent, is_old_server_of, names_in, own_scratch_folders } from './owned.ts';
import type { ErasePlan } from './order.ts';

export interface EraseOptions {
  readonly paths: ExecutorPaths;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  readonly child_processes: ChildProcesses;
  readonly signal: AbortSignal;
}
const darwin = process.platform === 'darwin';
const account_home = ({ environment }: Pick<EraseOptions, 'environment'>) =>
  environment.HOME || homedir();
/** For the person. */
export function erase_failure(error: unknown): string {
  const { path, code } = error as NodeJS.ErrnoException;
  if (path && ['EACCES', 'EPERM'].includes(code ?? ''))
    return `This account has no right to delete ${path}.`;
  if (path) return `It cannot delete ${path}.`;
  return error instanceof Error ? error.message : String(error);
}
/** A link goes alone. Its target belongs to somebody else. */
export async function remove_tree(path: string): Promise<void> {
  const info = await lstat(path).catch((error: unknown) => {
    if (absent(error)) return null;
    throw error;
  });
  if (info === null) return;
  if (info.isDirectory()) await remove_owned_tree(path);
  else await unlink(path);
}
/** The one start file of the account that names this machine's own data folder. */
async function own_start_file(root: string, home: string): Promise<string | null> {
  const folder = join(home, darwin ? 'Library/LaunchAgents' : '.config/systemd/user');
  for (const name of await names_in(folder)) {
    if (!/\.(?:plist|service)$/.test(name)) continue;
    const text = await readFile(join(folder, name), 'utf8').catch(() => '');
    const named = darwin
      ? /<key>PLAN_EXECUTOR_ROOT<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]
      : linux_machine_root(text, home);
    if (named === root) return join(folder, name);
  }
  return null;
}
/** Run it right after a search that found nothing. */
export async function plan_erase({
  paths,
  environment,
}: Pick<EraseOptions, 'paths' | 'environment'>): Promise<ErasePlan> {
  const { root } = paths;
  const home = account_home({ environment });
  const programs: string[] = [];
  if (darwin) {
    const installed = mac_installation_paths(home, root);
    if (installed.state === root)
      programs.push(installed.app, installed.install);
  }
  const install = dirname(root);
  // The installer made this folder for the machine code alone.
  const beside = await names_in(install);
  if (basename(root) === 'data' && (beside.includes('releases') || beside.includes('runtime')))
    for (const name of beside) if (name !== 'data') programs.push(join(install, name));
  programs.push(join(root, 'updates'), ...links_to_moved_folders(root));
  const start_file = await own_start_file(root, home);
  const target = start_file === null ? null : await realpath(start_file);
  return {
    start_file,
    start_file_target: target === start_file ? null : target,
    servers: await old_servers({
      platform: darwin ? 'darwin' : 'linux',
      home,
      saved_folders: paths.server_folders,
    }),
    scratch: await own_scratch_folders(paths, home),
    programs,
  };
}
/** Its database is the proof that it can go, so the database goes last. */
async function remove_old_server(
  { root, service }: ErasePlan['servers'][number],
  { start_file_target }: ErasePlan,
  options: EraseOptions,
  server: MachineServerRecord,
): Promise<void> {
  const data = join(root, 'data');
  const kept = [options.paths.root, start_file_target].filter((path) => path !== null);
  const own = (path: string) => kept.some((inside) => path_is_within(path, inside));
  const left = [
    ...(await names_in(root)).map((name) => join(root, name)).filter((path) => path !== data),
    ...(await names_in(data)).map((name) => join(data, name)),
  ].filter((path) => !own(path));
  if (left.length) {
    const database = join(data, 'planner.db');
    if (!left.includes(database))
      throw new Error(`Nobody can prove whose server is in ${root}, because it has no database.`);
    // The person can have a new home in this folder since the search. That one stays.
    if (!is_old_server_of(root, server)) return;
    if (service !== null) {
      const host = await production_home_dependencies(
        { child_processes: options.child_processes, signal: options.signal, deadline: null },
        options.environment,
      );
      await (darwin ? remove_darwin_home_service : remove_linux_home_service)(
        root,
        service,
        host,
        host.execution,
      );
    }
    for (const path of left) if (!path.startsWith(database)) await remove_tree(path);
    // After a crash, only the log can hold that this server moved. The main file must say it alone.
    const folded = new DatabaseSync(database);
    try {
      folded.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally {
      folded.close();
    }
    for (const path of left)
      if (path.startsWith(database) && path !== database) await rm(path, { force: true });
    await unlink(database);
  }
  for (const path of [data, root])
    await rmdir(path).catch((error: unknown) => {
      // This machine's own folder can be inside. It goes at the end.
      if (!absent(error) && error_code(error) !== 'ENOTEMPTY') throw error;
    });
}
/** Only links to this machine's own skills and copies of them. The agents keep every other skill. */
export async function own_skills({
  paths,
  environment,
}: Pick<EraseOptions, 'paths' | 'environment'>): Promise<string[]> {
  const found: string[] = [];
  for (const { path, skills_directory } of account_skill_homes(environment)) {
    const folder = join(path, skills_directory);
    for (const name of await names_in(folder)) {
      const target = await readlink(join(folder, name)).catch(() => null);
      if (target === null) {
        const copied = copied_skill_source(folder, name);
        if (copied && path_is_within(paths.skills, copied)) found.push(join(folder, name));
        continue;
      }
      const source = isAbsolute(target) ? target : resolve(folder, target);
      if (path_is_within(paths.skills, source)) found.push(join(folder, name));
    }
  }
  return found;
}
export async function own_simulators(paths: ExecutorPaths): Promise<string[]> {
  const names = await names_in(join(paths.root, 'simulator-clones'));
  return names.map((name) => basename(name, '.json').toUpperCase());
}
export async function remove_simulators(
  own: readonly string[],
  child_processes: ChildProcesses,
): Promise<void> {
  if (!own.length) return;
  const simctl = mac_simctl(child_processes);
  for (const { udid } of await inventory(simctl))
    if (own.includes(udid)) await simctl('delete', udid);
}
/** After this, only the machine's key, its server, the order and the start file are left. */
export async function erase_contents(
  options: EraseOptions,
  plan: ErasePlan,
  server: MachineServerRecord,
): Promise<void> {
  const { paths } = options;
  for (const path of await own_skills(options)) await remove_tree(path);
  if (darwin) await remove_simulators(await own_simulators(paths), options.child_processes);
  for (const path of plan.scratch) await remove_tree(path);
  if (plan.servers.length) {
    const command = await old_server_command(
      {
        platform: darwin ? 'darwin' : 'linux',
        home: account_home(options),
        saved_folders: paths.server_folders,
        server_id: server.server_id!,
      },
      '',
    );
    if (command?.ours) await rm(command.path);
    for (const old of plan.servers) await remove_old_server(old, plan, options, server);
  }
  const last = new Set([
    paths.removal_order,
    credential_path(paths.root),
    machine_server_path(paths.root),
    ...plan.programs,
  ]);
  for (const name of await names_in(paths.root)) {
    const path = join(paths.root, name);
    if (!last.has(path)) await remove_tree(path);
  }
  for (const path of plan.programs) await remove_tree(path);
}
/** The folders above can hold something else, so each goes only when it is empty. */
async function remove_empty_parents(path: string): Promise<void> {
  for (const folder of [dirname(path), dirname(dirname(path))])
    if (
      !(await rmdir(folder).then(
        () => true,
        () => false,
      ))
    )
      return;
}
/** The order goes with the folder here, so the caller keeps the plan for another try. */
export async function finish_erase(options: EraseOptions, plan: ErasePlan): Promise<void> {
  const { paths, environment, child_processes, signal } = options;
  await rm(credential_path(paths.root), { force: true });
  await rm(machine_server_path(paths.root), { force: true });
  await remove_tree(paths.root);
  const { start_file } = plan;
  if (start_file === null) return remove_empty_parents(paths.root);
  const systemctl = (...argv: string[]) =>
    run_release_command(
      ['systemctl', '--user', ...argv],
      { environment, timeout_seconds: 30, allow_nonzero: true },
      { child_processes, signal, deadline: null },
    );
  if (!darwin) {
    remove_service_manager_comeback(start_file);
    await systemctl('disable', basename(start_file));
  }
  await rm(start_file, { force: true });
  if (plan.start_file_target !== null) {
    await rm(plan.start_file_target, { force: true });
    await remove_empty_parents(plan.start_file_target);
  }
  await remove_empty_parents(paths.root);
  if (!darwin) await systemctl('daemon-reload');
  else
    // launchd ends this process with its job, so nothing can come after it.
    spawn(
      '/bin/launchctl',
      ['bootout', `gui/${process.getuid!()}/${basename(start_file, '.plist')}`],
      { detached: true, stdio: 'ignore' },
    ).unref();
}
