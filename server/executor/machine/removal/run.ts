/** Regular Staff leaves this machine. It runs only after the server's order. */
import { spawn } from 'node:child_process';
import { lstat, readdir, readFile, readlink, rm, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { randomUUID } from 'node:crypto';
import { path_is_within } from '../../../core/path_containment.ts';
import { remove_owned_tree } from '../../../environments/release/archive.ts';
import { run_release_command } from '../../../environments/release/process.ts';
import { PROTOCOL_VERSION, SPOOL_FORMAT_VERSION } from '../../../execution_configuration.ts';
import { production_home_dependencies } from '../../../installation/production.ts';
import { remove_darwin_home_service } from '../../../installation/darwin.ts';
import { remove_linux_home_service } from '../../../installation/linux.ts';
import { SHUTDOWN_GRACE_SECONDS } from '../../../lifecycle/configuration.ts';
import { OneShotChildren } from '../../../lifecycle/one_shot_children.ts';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import { create_worker_supervision_runtime } from '../../../worker_supervision/composition.ts';
import { SCRATCH_ROOT_NAME } from '../../../worker_supervision/config.ts';
import { reconcile } from '../../../worker_supervision/inspection.ts';
import { credential_path } from '../../credential_file.ts';
import type { KeptWork } from '../../wire.generated.ts';
import type { ExecutorPaths } from '../configuration.ts';
import { error_code } from '../file_metadata.ts';
import { failure_detail } from '../failure_detail.ts';
import { FilesService } from '../files.ts';
import { mac_installation_paths } from '../platform.ts';
import { old_server_command, old_servers } from '../server_move/old_servers.ts';
import { mac_simctl, inventory } from '../simulators/simctl.ts';
import { account_skill_homes } from '../skills/legacy_server_links.ts';
import { OutboxStore } from '../storage/outbox.ts';
import { MachineArtifactSync, artifact_sync_folders } from '../transport/artifact_sync.ts';
import { ExecutorHttpError, says_removed } from '../transport/errors.ts';
import { MachineFileTransport } from '../transport/files.ts';
import { HomeDepartures } from '../transport/home_departure.ts';
import { MachineHttpClient } from '../transport/http.ts';
import { KeptWorkSearch } from './kept_work.ts';
import { order_removal, removal_order } from './order.ts';

/** A person pushes or copies the work in this time, so the removal looks again. */
const LOOK_AGAIN_SECONDS = 600;
const RETRY_SECONDS = 30;

export interface RemovalOptions {
  readonly paths: ExecutorPaths;
  readonly executor_id: string;
  readonly revision: string;
  readonly panels_server_url: string;
  readonly environment: Readonly<NodeJS.ProcessEnv>;
}
/** Removed, or the server knows this machine again, as after the restore of an old backup. */
type RemovalEnd = 'removed' | 'known_again';

/** True when the saved server itself says it now. Null when this answer decides nothing. */
export async function server_confirms_removal(
  client: Pick<MachineHttpClient, 'workspace_states'>,
  signal?: AbortSignal,
): Promise<boolean | null> {
  try {
    await client.workspace_states([], signal);
    return false;
  } catch (error) {
    signal?.throwIfAborted();
    if (says_removed(error)) return true;
    // It got past the credential, so the machine is on the list again.
    if (error instanceof ExecutorHttpError && error.code === 'executor_incarnation_not_current')
      return false;
    return null;
  }
}
/** Returns the exit code. A clean one ends the service for good. */
export async function run_removal(options: RemovalOptions): Promise<number> {
  const controller = new AbortController();
  const interrupt = () =>
    controller.abort(new DOMException('The removal was interrupted.', 'AbortError'));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  try {
    for (;;) {
      let wait = RETRY_SECONDS;
      try {
        const end = await remove_once(options, controller.signal);
        if (end === 'known_again') return 1;
        if (end === 'removed') return 0;
        if (end === 'kept') wait = LOOK_AGAIN_SECONDS;
      } catch (error) {
        controller.signal.throwIfAborted();
        console.warn('The removal of this machine did not finish:', failure_detail(error));
      }
      await pause(wait * 1000, undefined, { signal: controller.signal });
    }
  } catch (error) {
    if (controller.signal.aborted) return 143;
    throw error;
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
}
export async function remove_once(
  options: RemovalOptions,
  signal: AbortSignal,
): Promise<RemovalEnd | 'kept' | 'no_answer'> {
  const { paths, environment } = options;
  const child_processes = new ChildProcesses();
  const one_shot_children = new OneShotChildren(child_processes);
  const supervision_commands = new OneShotChildren();
  const supervision = create_worker_supervision_runtime({
    one_shot_children: supervision_commands,
  });
  const files = new FilesService();
  const stop_options = { deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS };
  const link = new MachineServerLink(paths.root, options.panels_server_url);
  const client = new MachineHttpClient(
    link.current_url,
    options.executor_id,
    {
      protocol_version: PROTOCOL_VERSION,
      spool_format_version: SPOOL_FORMAT_VERSION,
      application_revision: options.revision,
      executor_incarnation: randomUUID(),
      connection_generation: 0,
    },
    { server_link: link },
  );
  let outbox: OutboxStore | undefined;
  try {
    const { records } = await reconcile(join(paths.run, 'worker-processes'), {
      runtime: supervision,
    });
    const running = records.find((record) => !record.result.complete);
    if (running) throw new Error(`An agent is not proven stopped: ${running.result.reason}`);
    await client.ensure_credential(credential_path(paths.root));
    const confirmed = await server_confirms_removal(client, signal);
    if (confirmed === false) {
      await unlink(paths.removal_order);
      return 'known_again';
    }
    if (confirmed === null) return 'no_answer';
    const order = (await removal_order(paths))!;
    if (!order.erasing) {
      outbox = await OutboxStore.open(
        paths.spool,
        {
          monotonic: () => performance.now() / 1000,
          now_ns: () => BigInt(Date.now()) * 1_000_000n,
        },
        stop_options,
        (error) => console.warn('The outbox failed:', failure_detail(error)),
      );
      const store = outbox;
      const transfer = new MachineFileTransport(client, files);
      const sync = (scope: 'ticket' | 'manager') =>
        new MachineArtifactSync({
          ...artifact_sync_folders(paths, scope),
          store,
          files,
          transfer,
          now_ns: () => BigInt(Date.now()) * 1_000_000n,
          warn: console.warn,
        });
      const kept = await new KeptWorkSearch({
        paths,
        home: environment.HOME || homedir(),
        tickets: sync('ticket'),
        managers: sync('manager'),
        departures: new HomeDepartures({
          files,
          transfer,
          list_folder: paths.run,
          departed_folder: paths.departed_homes,
          warn: console.warn,
        }),
        git: { children: one_shot_children, environment },
        server: () => link.current(),
      }).find(signal);
      await client.report_kept_work(kept, signal);
      if (kept.count) {
        log_kept_work(kept);
        return 'kept';
      }
      await outbox.stop(stop_options);
      await outbox.settled();
      outbox = undefined;
      // The search can take minutes, so the server says it again right before the first deletion.
      if (!(await server_confirms_removal(client, signal))) return 'no_answer';
      await order_removal(paths, { ...order, erasing: true });
    }
    await erase(options, link.current().server_id, child_processes, signal);
    return 'removed';
  } finally {
    child_processes.seal();
    one_shot_children.seal();
    const deadline = { deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS };
    void supervision.close(deadline).catch(() => {});
    await supervision.shutdown_settled;
    supervision_commands.seal();
    await Promise.allSettled([
      client.stop(deadline),
      client.settled(),
      outbox?.stop(deadline),
      outbox?.settled(),
      files.stop(deadline),
      files.settled(),
      child_processes.settled(),
      one_shot_children.settled(),
      supervision_commands.settled(),
    ]);
  }
}
function log_kept_work({ items, count }: KeptWork): void {
  console.warn(`Regular Staff was removed, but ${count} things are only on this machine:`);
  for (const { path, reason } of items) console.warn(`${path}: ${reason}`);
}
const absent = (error: unknown) => ['ENOENT', 'ENOTDIR'].includes(error_code(error) ?? '');
async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    (error: unknown) => {
      if (absent(error)) return false;
      throw error;
    },
  );
}
async function remove_tree(path: string): Promise<void> {
  if (await exists(path)) await remove_owned_tree(path);
}
/** The one start file of the account that names this machine's own data folder. */
async function own_start_file(root: string, home: string): Promise<string | null> {
  const folder = join(
    home,
    process.platform === 'darwin' ? 'Library/LaunchAgents' : '.config/systemd/user',
  );
  const names = await readdir(folder).catch((error: unknown) => {
    if (absent(error)) return [];
    throw error;
  });
  for (const name of names) {
    if (!/\.(?:plist|service)$/.test(name)) continue;
    const text = await readFile(join(folder, name), 'utf8').catch(() => '');
    const named =
      process.platform === 'darwin'
        ? /<key>PLAN_EXECUTOR_ROOT<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1]
        : /^Environment="?PLAN_EXECUTOR_ROOT=(.*?)"?$/m
            .exec(text)?.[1]
            ?.replace(/%([%h])/g, (_, code) => (code === 'h' ? home : '%'));
    if (named === root) return join(folder, name);
  }
  return null;
}
/** Only links into this machine's own skills. The agents keep every other skill. */
async function remove_skill_links(
  root: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<void> {
  for (const { path, skills_directory } of account_skill_homes(environment)) {
    const folder = join(path, skills_directory);
    const names = await readdir(folder).catch((error: unknown) => {
      if (absent(error)) return [];
      throw error;
    });
    for (const name of names) {
      const target = await readlink(join(folder, name)).catch(() => null);
      if (target === null) continue;
      const source = isAbsolute(target) ? target : resolve(folder, target);
      if (path_is_within(join(root, 'skills'), source)) await unlink(join(folder, name));
    }
  }
}
async function remove_simulators(root: string, child_processes: ChildProcesses): Promise<void> {
  const names = await readdir(join(root, 'simulator-clones')).catch(() => []);
  const ours = new Set(names.map((name) => basename(name, '.json').toUpperCase()));
  if (!ours.size) return;
  const simctl = mac_simctl(child_processes);
  for (const { udid } of await inventory(simctl)) if (ours.has(udid)) await simctl('delete', udid);
}
/**
 * The start file and the folder that holds the order go last, so a stop in the middle goes on at
 * the next start. The person's files, the agents, their sign-ins and Tailscale are never named.
 */
async function erase(
  { paths, environment }: RemovalOptions,
  server_id: string | null,
  child_processes: ChildProcesses,
  signal: AbortSignal,
): Promise<void> {
  const { root } = paths;
  const home = environment.HOME || homedir();
  const darwin = process.platform === 'darwin';
  const execution = { child_processes, signal, deadline: null };
  const start_file = await own_start_file(root, home);
  const place = {
    platform: darwin ? ('darwin' as const) : ('linux' as const),
    home,
    saved_folders: paths.server_folders,
  };
  await remove_skill_links(root, environment);
  if (darwin) await remove_simulators(root, child_processes);
  await remove_tree(join(home, SCRATCH_ROOT_NAME));
  const servers = await old_servers(place);
  if (servers.length) {
    const command = await old_server_command({ ...place, server_id: server_id! }, '');
    if (command?.ours) await rm(command.path);
    const host = await production_home_dependencies(execution, environment);
    const remove_service = darwin ? remove_darwin_home_service : remove_linux_home_service;
    for (const server of servers) {
      if (server.service !== null)
        await remove_service(server.root, server.service, host, execution);
      if (!path_is_within(server.root, root)) await remove_tree(server.root);
    }
  }
  const command = (argv: readonly string[]) =>
    run_release_command(argv, { environment, timeout_seconds: 30, allow_nonzero: true }, execution);
  if (start_file !== null) {
    if (!darwin) await command(['systemctl', '--user', 'disable', basename(start_file)]);
    await rm(start_file, { force: true });
  }
  const folders = new Set<string>(
    servers.filter((server) => path_is_within(server.root, root)).map((server) => server.root),
  );
  if (darwin) {
    const installed = mac_installation_paths(home);
    if (installed.state === root) folders.add(installed.app).add(installed.install);
  } else if (basename(root) === 'data' && (await exists(join(dirname(root), 'releases'))))
    folders.add(dirname(root));
  folders.add(root);
  for (const folder of folders) await remove_tree(folder);
  if (start_file === null) return;
  if (!darwin) await command(['systemctl', '--user', 'daemon-reload']);
  else
    // launchd ends this process with its job, so nothing can come after it.
    spawn(
      '/bin/launchctl',
      ['bootout', `gui/${process.getuid!()}/${basename(start_file, '.plist')}`],
      { detached: true, stdio: 'ignore' },
    ).unref();
}
