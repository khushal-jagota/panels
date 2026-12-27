import { once } from 'node:events';
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { extract_app_archive } from '../environments/release/archive.ts';
import { admit_runtime } from '../environments/release/admission.ts';
import { run_release_command, assert_release_execution } from '../environments/release/process.ts';
import { MAC_HOME } from '../environments/release/contracts.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { healthy } from '../environments/updates/installer/health.ts';
import { installer_test_mode } from '../environments/updates/installer/configuration.ts';
import { refusal_words } from './refusal_words.ts';
import {
  HOME_HEALTH_TIMEOUT_SECONDS,
  MOVED_HOME_HEALTH_TIMEOUT_SECONDS,
  TAILSCALE_COMMAND_SECONDS,
} from './configuration.ts';
import { remove_service_manager_comeback } from '../executor/machine/runtime/service_manager_comeback.ts';
import {
  create_linux_home_service,
  linux_home_control,
  remove_linux_home_service,
} from './linux.ts';
import {
  create_darwin_home_service,
  darwin_home_control,
  remove_darwin_home_service,
} from './darwin.ts';
import { read_mounts } from '../core/mounts.ts';
import { path_is_within } from '../core/path_containment.ts';
import { is_record } from '../core/records.ts';
import { remove_simulators } from '../executor/machine/removal/erase.ts';
import type { ChildProcesses } from '../lifecycle/owned_processes.ts';
import { OneShotChildren } from '../lifecycle/one_shot_children.ts';
import type { HomeControlDependencies } from './home_control.ts';
import type { HomeRemovalAnswer } from './home_removal.ts';
import { count_running_agents } from './home_work.ts';
import { sign_out_accounts } from './sign_out_accounts.ts';
import { remove_tailscale_entries, tailscale_tool } from './tailscale_entry.ts';
import { stop_agents } from './stop_agents.ts';
import { installed_sha } from '../environments/updates/installer/selection.ts';
import type { HomeInstallDependencies, HomeCommand, HomeMoveDependencies } from './contracts.ts';
import { prepare_first_machine, wait_for_first_machine } from './machine.ts';
import { check_moved_home_database, initialize_candidate_home_database } from './database.ts';

export async function production_home_dependencies(
  execution: ReleaseExecution,
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): Promise<HomeInstallDependencies> {
  const system = process.platform,
    architecture = process.arch === 'x64' ? 'x86_64' : process.arch;
  if (!(
    (system === 'linux' && architecture === 'x86_64') ||
    (system === 'darwin' && architecture === 'arm64')
  ))
    throw new Error('Use an Apple Silicon Mac or a Linux x86_64 machine');
  const account_home = await realpath(environment.HOME || homedir()),
    uid = process.getuid?.();
  if (uid === undefined) throw new Error('Home installation requires a Unix account');
  const command_environment: NodeJS.ProcessEnv = {
    HOME: account_home,
    PATH: environment.PATH || '/usr/local/bin:/usr/bin:/bin',
    LANG: 'C.UTF-8',
    ...(environment.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: environment.XDG_RUNTIME_DIR } : {}),
    ...(environment.DBUS_SESSION_BUS_ADDRESS
      ? { DBUS_SESSION_BUS_ADDRESS: environment.DBUS_SESSION_BUS_ADDRESS }
      : {}),
  };
  const command: HomeCommand = (argv, scope, timeout_seconds, allow_nonzero = false) => {
    if (installer_test_mode(environment) && ['systemctl', 'launchctl'].includes(basename(argv[0]!)))
      throw new Error('Home service actions are unavailable in tests');
    return run_release_command(
      argv,
      { timeout_seconds, allow_nonzero, environment: command_environment },
      scope,
    );
  };
  const node_executable = await realpath(process.execPath);
  return {
    execution,
    environment,
    system,
    architecture,
    account_home,
    node_executable,
    uid,
    command,
    ...(system === 'linux' &&
      !installer_test_mode(environment) && { remove_comeback: remove_service_manager_comeback }),
    extract: (archive, destination, digest, revision, scope) =>
      extract_app_archive(
        archive,
        destination,
        digest,
        revision,
        scope.child_processes,
        undefined,
        scope,
        system === 'darwin' ? MAC_HOME : undefined,
      ),
    async admit(app, manifest, scope) {
      assert_release_execution(scope);
      if (manifest.runtime_contract?.version !== 2)
        throw new Error('First home installation requires a sealed Node version-2 release');
      await admit_runtime(app, manifest, scope.child_processes);
      assert_release_execution(scope);
    },
    initialize_database: (app, path, scope, machine_root, owner_time_zone) =>
      initialize_candidate_home_database(
        app,
        path,
        scope,
        join(app, 'node/bin/node'),
        machine_root,
        owner_time_zone,
      ),
    prepare_machine: prepare_first_machine,
    machine_healthy: (request, scope, started_ms) =>
      wait_for_first_machine(
        request,
        { system, architecture, account_home, node_executable, uid, environment, command },
        scope,
        started_ms,
      ),
    healthy: (port, revision, signal) =>
      wait_for_ready_home(port, revision, HOME_HEALTH_TIMEOUT_SECONDS, signal, environment),
    service: (request, host, { names_app }) =>
      system === 'darwin'
        ? create_darwin_home_service(request, host, true, names_app)
        : create_linux_home_service(request, host),
  };
}
function wait_for_ready_home(
  port: number,
  revision: string,
  timeout_seconds: number,
  signal: AbortSignal,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<boolean> {
  const url = `http://127.0.0.1:${port}/api/health`;
  return healthy(url, revision, timeout_seconds, signal, { ...environment }, true);
}
export async function production_move_dependencies(
  execution: ReleaseExecution,
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): Promise<HomeMoveDependencies> {
  const home = await production_home_dependencies(execution, environment);
  const { system, architecture, account_home, node_executable, uid, command } = home;
  return {
    execution,
    environment,
    system,
    architecture,
    account_home,
    node_executable,
    uid,
    command,
    extract: home.extract,
    admit: home.admit,
    healthy: (port, revision, signal) =>
      wait_for_ready_home(port, revision, MOVED_HOME_HEALTH_TIMEOUT_SECONDS, signal, environment),
    service: (request, host) =>
      system === 'darwin'
        ? create_darwin_home_service(request, host, false)
        : create_linux_home_service(request, host, false),
    check_database: (app, path, scope) =>
      check_moved_home_database(app, path, scope, join(app, 'node/bin/node')),
    remove_service: system === 'darwin' ? remove_darwin_home_service : remove_linux_home_service,
  };
}
/** After the rename, this program is not at the path that it started from. */
async function go_on_in(
  root: string,
  folder: string,
  { child_processes }: ReleaseExecution,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<HomeRemovalAnswer> {
  const app = join(folder, 'app');
  const child = child_processes.spawn(
    join(app, 'node/bin/node'),
    [join(app, 'server/installation/home_control_main.ts')],
    { cwd: folder, env: environment, stdio: ['pipe', 'pipe', 'inherit'] },
  );
  // One that cannot start says so with its end.
  child.stdin!.on('error', () => {});
  // "remove" can mean a new home in the same place.
  child.stdin!.end(JSON.stringify({ command: 'finish_removal', root }));
  const [output, [code]] = await Promise.all([text(child.stdout!), once(child, 'close')]);
  if (code !== 0) throw new Error('The program of the home stopped.');
  return JSON.parse(output) as HomeRemovalAnswer;
}
/** `systemctl --user` needs this folder, and a shell of `su` or cron does not name it. */
function with_runtime_folder(environment: Readonly<NodeJS.ProcessEnv>): NodeJS.ProcessEnv {
  const uid = process.getuid?.();
  const folder = `/run/user/${uid}`;
  const info = statSync(folder, { throwIfNoEntry: false });
  return !environment.XDG_RUNTIME_DIR && info?.isDirectory() && info.uid === uid
    ? { ...environment, XDG_RUNTIME_DIR: folder }
    : environment;
}
export async function production_home_control_dependencies(
  execution: ReleaseExecution & { readonly child_processes: ChildProcesses },
  environment: Readonly<NodeJS.ProcessEnv> = process.env,
): Promise<HomeControlDependencies> {
  const host = await production_home_dependencies(execution, with_runtime_folder(environment));
  return {
    host,
    execution,
    services: (host.system === 'darwin' ? darwin_home_control : linux_home_control)(
      host,
      execution,
    ),
    stop_agents: (machine_root, home_root) =>
      stop_agents(machine_root, home_root, execution.signal),
    async answers(root, port) {
      // The start can put the previous release back, so each try reads the selected one again.
      const sha = installed_sha(join(root, 'app'));
      try {
        const response = await fetch(`http://127.0.0.1:${port}/api/health?expected_sha=${sha}`, {
          signal: AbortSignal.any([execution.signal, AbortSignal.timeout(5000)]),
        });
        const health: unknown = await response.json();
        return is_record(health) && health.ready === true && health.app_sha === sha;
      } catch {
        execution.signal.throwIfAborted();
        return false;
      }
    },
    now_ms: Date.now,
    work: {
      children: new OneShotChildren(execution.child_processes),
      running_agents: (machine_root) =>
        count_running_agents(machine_root, execution.child_processes),
      report: (part) => console.log(JSON.stringify({ answer: 'work_part', ...part })),
    },
    sign_out: (root, account_environment, others) =>
      sign_out_accounts(root, account_environment, others, execution),
    async remove_tailscale_entries(port) {
      const tool = await tailscale_tool(environment);
      if (tool === null) return [];
      return remove_tailscale_entries(tool, port, async (argv) => {
        try {
          // The program inside the Mac app opens a window without this.
          return await host.command(
            ['/usr/bin/env', 'TAILSCALE_BE_CLI=1', ...argv],
            execution,
            TAILSCALE_COMMAND_SECONDS,
            true,
          );
        } catch (error) {
          execution.signal.throwIfAborted();
          return { code: -1, stdout: '', stderr: refusal_words(error) };
        }
      });
    },
    mount_points: async () =>
      (await read_mounts(execution.child_processes)).map(({ path }) => path),
    remove_simulators: (ids) => remove_simulators(ids, execution.child_processes),
    go_on_in(root, folder) {
      if (!path_is_within(root, fileURLToPath(import.meta.url))) return null;
      return go_on_in(root, folder, execution, environment);
    },
  };
}
