import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join } from 'node:path';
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
import type { OwnedChildProcesses, OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import type { AccountSkillHome } from './skills/legacy_server_links.ts';
import type { WorkerSupervisionRuntime } from '../../worker_supervision/runtime.ts';
import type { MachineSignIns } from '../../agent_sign_ins/machine/index.ts';
import type { BackendLaunchGuard, LaunchLease } from './runner/backend_launch_guard.ts';
import { prepare_session } from './login_folders/saved_session.ts';
import { create_login_folders } from './login_folders/index.ts';
import type { AddedAccount, LoginFolder, LoginFolders } from './login_folders/index.ts';
import { chat_folders, make_chat_folder, type ChatAccount } from './login_folders/chat_folders.ts';
import type { PrivateChat } from './runner/deleted_chat_folders.ts';
import { expand_executor_path } from './platform.ts';

export interface LoadedExecutorDriver {
  readonly driver_kind: DriverKind;
  readonly label: string;
  readonly manifest: DriverManifest;
  readonly executor: ExecutorDriver;
  readonly transcript_usage?: AnyAgentDriver['transcript_usage'];
}
export async function load_executor_drivers(
  drivers: readonly AnyAgentDriver[] = BUILT_IN_DRIVERS,
  machine_id?: string,
): Promise<readonly LoadedExecutorDriver[]> {
  const loaded = await Promise.all(
    drivers.map(async ({ driver_kind, client, manifest, executor, transcript_usage }) => {
      const local = await executor(machine_id);
      return local
        ? { driver_kind, label: client.label, manifest, executor: local, transcript_usage }
        : null;
    }),
  );
  return loaded.filter((driver) => driver !== null);
}
export interface MachineAdapterOptions {
  readonly backend_launch_guard?: BackendLaunchGuard;
  readonly drivers: readonly LoadedExecutorDriver[];
  readonly executor_root: string;
  readonly panels_server_url: string;
  readonly executable_path: (name: string) => string | null;
  readonly child_processes: OwnedChildProcesses;
  readonly one_shot_children: OwnedOneShotChildren;
  readonly worker_supervision: WorkerSupervisionRuntime;
  readonly agent_sign_ins?: Pick<MachineSignIns, 'for_agent'>;
  readonly shell_commands?: ExecutorDriverHost['shell_commands'];
  readonly environment?: Readonly<NodeJS.ProcessEnv>;
  readonly platform?: NodeJS.Platform;
}
export interface MachineDriver {
  readonly driver_kind: DriverKind;
  readonly label: string;
  readonly instance_id: BackendInstanceId;
  readonly manifest: DriverManifest;
  readonly executor: ExecutorDriver;
  readonly transcript_usage?: AnyAgentDriver['transcript_usage'];
  readonly host: ExecutorDriverHost;
}
export interface MachineAdapterHost {
  readonly environment: Readonly<NodeJS.ProcessEnv>;
  executable_path(name: string): string | null;
  /** Each program with its first account. */
  readonly drivers: readonly MachineDriver[];
  /** The program with one account. Only a sign-in makes the folder of an account. */
  account(backend: string, account_id?: string, options?: { create: boolean }): MachineDriver;
  added_accounts(): AddedAccount[];
  /** The private folders of single conversations, with each account. */
  private_chats(): PrivateChat[];
  readonly login_folders: Pick<LoginFolders, 'leave' | 'stay' | 'usage_folders'>;
  /** The program with an account that leaves. Null: its folder goes without a sign-out. */
  account_to_sign_out(account: AddedAccount): MachineDriver | null;
  /** Ends what the program left running with an account that leaves. It throws if that did not end. */
  stop_leftover(account: AddedAccount): Promise<void>;
  factory(start: ResolvedConversationStart, launch?: LaunchLease): BackendChildFactory;
  native_skill_home(backend: string, account_id?: string): AccountSkillHome;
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
  // An empty or relative entry has no fixed folder.
  environment.PATH = [...(environment.PATH ?? '').split(delimiter), ...own_folders]
    .filter(isAbsolute)
    .join(delimiter);
  const expand = (path: string) => expand_executor_path(path, environment);
  const overrides = new Map<DriverKind, string>();
  for (const { driver_kind, manifest } of options.drivers) {
    const override = executable_override(manifest.executable, environment, expand);
    if (override === undefined) continue;
    environment[manifest.executable.override_environment_name!] = override;
    overrides.set(driver_kind, override);
  }
  const login_folders = create_login_folders({
    drivers: options.drivers,
    environment,
    executor_root: options.executor_root,
    platform: options.platform ?? process.platform,
  });
  const chats_of = ({ driver_kind }: LoadedExecutorDriver, account_id?: string): ChatAccount => ({
    program: default_instance_id_for_driver(driver_kind),
    account_id,
  });
  const in_folder = (
    driver: LoadedExecutorDriver,
    folder: LoginFolder,
    account_id?: string,
  ): MachineDriver => {
    const { name } = driver.manifest.executable;
    const override = overrides.get(driver.driver_kind);
    return {
      ...driver,
      instance_id: default_instance_id_for_driver(driver.driver_kind),
      host: {
        ...folder,
        chat_folders: () =>
          chat_folders(options.executor_root, chats_of(driver, account_id)).map(({ path }) => path),
        get panels_server_url() {
          return options.panels_server_url;
        },
        child_processes: options.child_processes,
        one_shot_children: options.one_shot_children,
        worker_supervision: options.worker_supervision,
        get home_sign_in() {
          return driver.manifest.home_sign_in === undefined
            ? undefined
            : options.agent_sign_ins?.for_agent(
                account_id ?? default_instance_id_for_driver(driver.driver_kind),
              );
        },
        get executable() {
          return override !== undefined
            ? selected_executable(name, override, environment)
            : (options.executable_path(name) ?? name);
        },
      },
    };
  };
  const drivers = options.drivers.map((driver) =>
    in_folder(driver, login_folders.open(default_instance_id_for_driver(driver.driver_kind))),
  );
  const driver_of = (backend: string) => drivers.find(({ instance_id }) => instance_id === backend);
  const account: MachineAdapterHost['account'] = (
    backend,
    account_id,
    { create } = { create: false },
  ) => {
    const borrowed =
      driver_of(backend)?.manifest.home_sign_in !== undefined &&
      options.agent_sign_ins?.for_agent(account_id ?? backend) !== undefined;
    const folder = login_folders[create || borrowed ? 'create' : 'open'](backend, account_id);
    return in_folder(driver_of(backend)!, folder, account_id === backend ? undefined : account_id);
  };
  return {
    environment,
    executable_path: (name) => options.executable_path(name),
    drivers,
    account,
    added_accounts: () => login_folders.list(),
    private_chats: () =>
      [
        ...drivers.map((driver) => ({ driver, account_id: undefined })),
        ...login_folders
          .list()
          .map(({ program, account_id }) => ({ driver: driver_of(program)!, account_id })),
      ].flatMap(({ driver, account_id }) =>
        chat_folders(options.executor_root, chats_of(driver, account_id)).map((chat) => ({
          ...chat,
          stop: async () => driver.executor.stop_chat?.(driver.host, chat.path),
        })),
      ),
    login_folders,
    account_to_sign_out(account) {
      const folder = login_folders.open_for_sign_out(account);
      if (folder === null) return null;
      const driver = driver_of(account.program)!;
      const { can_share_a_login } = driver.executor;
      const others = [driver.host.home!, ...login_folders.other_added_folders(account)];
      if (can_share_a_login && others.some((other) => can_share_a_login(folder.home!, other)))
        return null;
      return in_folder(driver, folder, account.account_id);
    },
    async stop_leftover(account) {
      const folder = login_folders.open_leaving(account);
      if (folder === null) return;
      const { executor, host } = in_folder(driver_of(account.program)!, folder, account.account_id);
      await executor.stop_leftover?.(host);
    },
    factory(start, launch) {
      const driver = account(start.backend_key, start.account_id);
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
        shell_commands: options.shell_commands,
        ...host,
        executable,
        make_chat_folder: () =>
          make_chat_folder(
            options.executor_root,
            chats_of(driver, start.account_id === start.backend_key ? undefined : start.account_id),
            start,
          ),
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
          prepare_session: (cursor, format) =>
            prepare_session(options.executor_root, login_folders, start, cursor, format),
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
    native_skill_home(backend, account_id) {
      const { host, manifest } = account(backend, account_id);
      if (host.home === null)
        throw new BackendSpawnFailed(`This machine cannot run the ${backend} backend.`);
      // Nobody signs in there, so the agent did not run yet and did not make its folder.
      if (host.home_sign_in !== undefined) mkdirSync(host.home, { recursive: true, mode: 0o700 });
      const { directory, form } = manifest.home!.skills;
      return { path: host.home, skills_directory: directory, skill_form: form };
    },
  };
}
