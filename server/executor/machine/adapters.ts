import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { RELEASE_COPY, managed_root } from '../../conversation/snapshot/bundled.ts';
import {
  AgentNotInstalled,
  BackendSpawnFailed,
  TurnEnded,
} from '../../conversation/backends/contracts.ts';
import type { BackendChildFactory } from '../../conversation/backends/contracts.ts';
import { RefusalCode } from '../../conversation/contracts.ts';
import type { ResolvedConversationStart } from '../../conversation/contracts.ts';
import {
  executable_override,
  has_account_copy,
  selected_executable,
} from '../../conversation/snapshot/environment.ts';
import { BUILT_IN_DRIVERS } from '../../drivers/built_in.ts';
import type { AnyAgentDriver } from '../../drivers/core/driver.ts';
import type {
  ExecutorDriver,
  ExecutorDriverHost,
  HomeSignInOnMachine,
} from '../../drivers/core/executor.ts';
import { default_instance_id_for_driver } from '../../drivers/core/identity.ts';
import type { BackendInstanceId, DriverKind } from '../../drivers/core/identity.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
import { home_stays_unset } from '../../drivers/core/paths.ts';
import { resolve_native_skill_path } from '../../skills/native_publication.ts';
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { AccountSkillHome } from './skills/legacy_server_links.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import type { MachineSignIns } from '../../agent_sign_ins/machine/index.ts';
import type { BackendLaunchGuard, LaunchLease } from './runner/backend_launch_guard.ts';
import { expand_executor_path } from './platform.ts';

export interface LoadedExecutorDriver {
  readonly driver_kind: DriverKind;
  readonly label: string;
  readonly manifest: DriverManifest;
  readonly executor: ExecutorDriver;
}
export async function load_executor_drivers(
  drivers: readonly AnyAgentDriver[] = BUILT_IN_DRIVERS,
  machine_id?: string,
): Promise<readonly LoadedExecutorDriver[]> {
  const loaded = await Promise.all(
    drivers.map(async ({ driver_kind, client, manifest, executor }) => {
      const local = await executor(machine_id);
      return local ? { driver_kind, label: client.label, manifest, executor: local } : null;
    }),
  );
  return loaded.filter((driver) => driver !== null);
}
export interface MachineAdapterOptions {
  readonly backend_launch_guard?: BackendLaunchGuard;
  readonly drivers: readonly LoadedExecutorDriver[];
  readonly panels_server_url: string;
  readonly executable_path: (name: string) => string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly agent_sign_ins?: Pick<MachineSignIns, 'for_agent'>;
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
}
export interface MachineDriver {
  readonly driver_kind: DriverKind;
  readonly label: string;
  readonly instance_id: BackendInstanceId;
  readonly manifest: DriverManifest;
  readonly executor: ExecutorDriver;
  readonly host: ExecutorDriverHost;
}
export interface MachineAdapterHost {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  executable_path(name: string): string | null;
  readonly drivers: readonly MachineDriver[];
  factory(start: ResolvedConversationStart, launch?: LaunchLease): BackendChildFactory;
  native_skill_home(backend: string): AccountSkillHome;
}
function cannot_run(backend: string): BackendSpawnFailed {
  return new BackendSpawnFailed(`This machine cannot run the ${backend} backend.`);
}
/** Only the machine knows whose sign-in the agent used, and most agents do not say why they failed. */
function judged_ending(ending: TurnEnded, home: HomeSignInOnMachine | undefined): TurnEnded {
  const sign_in_needed =
    ending.ending === 'failed' &&
    home !== undefined &&
    home.state !== 'unknown' &&
    (ending.sign_in_needed || home.state === 'signed_out');
  return new TurnEnded({ ...ending, sign_in_needed });
}
/** Without a program, the host keeps the bare name of the command. */
const is_installed = ({ host, manifest }: MachineDriver) =>
  host.executable !== manifest.executable.name;
export function create_machine_adapter_host(options: MachineAdapterOptions): MachineAdapterHost {
  const environment: NodeJS.ProcessEnv = { ...(options.environment ?? process.env) };
  // Last, so a Worker finds the `gh` that Regular Staff installed only if there is no other. The
  // same for an agent kept from a release: Workers ran it by name from that release's folder.
  const own_folders = [
    'gh',
    ...options.drivers
      .map(({ manifest }) => manifest.executable.name)
      .filter((name) => has_account_copy(name, environment, [RELEASE_COPY])),
  ].map((name) =>
    join(managed_root(join(environment.HOME ?? homedir(), '.local'), name), 'current/bin'),
  );
  environment.PATH = [environment.PATH, ...own_folders].filter(Boolean).join(delimiter);
  const expand = (path: string) => expand_executor_path(path, environment);
  const system = options.platform ?? process.platform;
  const drivers: MachineDriver[] = options.drivers.map((driver) => {
    const { executable, home } = driver.manifest;
    const override = executable_override(executable, environment, expand);
    if (override !== undefined) environment[executable.override_environment_name!] = override;
    let home_path: string | null = null;
    if (home !== undefined) {
      const configured = environment[home.environment_name];
      home_path = expand(configured || home.default_path);
      const real_path = (path: string) => resolve_native_skill_path(resolve(path));
      if (
        home_stays_unset(
          home,
          system,
          configured ? real_path(home_path) : null,
          real_path(expand(home.default_path)),
        )
      )
        delete environment[home.environment_name];
      else environment[home.environment_name] = home_path;
    }
    return {
      ...driver,
      instance_id: default_instance_id_for_driver(driver.driver_kind),
      host: {
        environment,
        get panels_server_url() {
          return options.panels_server_url;
        },
        child_processes: options.child_processes,
        one_shot_children: options.one_shot_children,
        worker_supervision: options.worker_supervision,
        home: home_path,
        get home_sign_in() {
          return driver.manifest.home_sign_in === undefined
            ? undefined
            : options.agent_sign_ins?.for_agent(default_instance_id_for_driver(driver.driver_kind));
        },
        get executable() {
          return override !== undefined
            ? selected_executable(executable.name, override, environment)
            : (options.executable_path(executable.name) ?? executable.name);
        },
      },
    };
  });
  const driver_of = (backend: string): MachineDriver => {
    const driver = drivers.find((candidate) => candidate.instance_id === backend);
    if (driver === undefined) throw cannot_run(backend);
    return driver;
  };
  return {
    environment,
    executable_path: (name) => options.executable_path(name),
    drivers,
    factory(start, launch) {
      const driver = driver_of(start.backend_key);
      const host = driver.host;
      const executable = host.executable;
      if (!is_installed(driver))
        throw new AgentNotInstalled(
          `${driver.label} is not installed on this machine. Install it in Settings, Backends.`,
          drivers.some(is_installed)
            ? RefusalCode.agent_not_installed
            : RefusalCode.no_agent_installed,
        );
      launch?.select(executable);
      const child_factory = driver.executor.child_factory({
        ...host,
        executable,
        child_processes:
          options.backend_launch_guard?.launch_processes(
            driver.instance_id,
            host.child_processes,
            launch,
          ) ?? host.child_processes,
      });
      const factory: BackendChildFactory = ({ event_sink, ...given }) =>
        child_factory({
          ...given,
          event_sink: {
            ...event_sink,
            report: (turn, event) =>
              event_sink.report(
                turn,
                event instanceof TurnEnded ? judged_ending(event, host.home_sign_in) : event,
              ),
          },
        });
      return Object.assign(factory, { can_overlap_checkout: child_factory.can_overlap_checkout });
    },
    native_skill_home(backend) {
      const driver = driver_of(backend);
      if (driver.host.home === null) throw cannot_run(backend);
      // Nobody signs in there, so the agent did not run yet and did not make its folder.
      if (driver.host.home_sign_in !== undefined)
        mkdirSync(driver.host.home, { recursive: true, mode: 0o700 });
      return {
        path: driver.host.home,
        skills_directory: driver.manifest.home!.skills.directory,
        skill_form: driver.manifest.home!.skills.form,
      };
    },
  };
}
