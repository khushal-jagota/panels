import { basename, dirname, isAbsolute, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { userInfo } from 'node:os';
import { lstat, readFile, realpath, rm } from 'node:fs/promises';
import { ChildProcesses } from '../../../lifecycle/owned_processes.ts';
import { run_release_command } from '../../../environments/release/process.ts';
import {
  home_machine_job,
  home_machine_unit,
  environment_lines_with_both_names,
  joined_machine_job,
  joined_machine_unit,
  type LaunchJob,
  mac_job_start,
  mac_launcher_program,
  mac_start_program,
  login_link,
  MACHINE_SUFFIX,
  names_mac_app,
  unit_command,
  unit_value,
} from '../../../installation/service_definition.ts';
import { every_form, INSTALLED_NAMES } from '../../../installation/names.ts';
import { replace_existing_text } from '../../../environments/updates/attempts.ts';
import {
  launchd_field,
  loaded_job_file,
} from '../../../environments/updates/darwin/logic/launchd.ts';
import { WORKER_LAUNCHER_MODE } from '../../../platform_runtime/darwin/launchd/configuration.ts';
import {
  darwin_worker_process_birth,
  MAC_APP_NAME,
  MAC_RUNTIME_LAUNCHER_APP,
  mac_installation_paths,
  plist,
} from '../platform.ts';
import { LINUX_EXECUTOR_ENTRYPOINT } from '../../../environments/linux_executor/configuration.ts';

import { MACHINE_SERVICE_STOP_TIMEOUT_SECONDS, MACHINE_WORKER_APP_ENV } from '../configuration.ts';
import {
  folders_to_move,
  unit_changes,
  with_new_names,
  type NameChange,
} from './installation_move.ts';
import { executor_link_data_folder } from '../../../core/http/executor_link.ts';
import { local_server_address } from '../../../server_link/logic.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import { usual_server_roots } from '../server_move/logic.ts';
const linux_control = '/usr/bin/systemctl';
const mac_control = '/bin/launchctl';
const domain = () => 'gui/' + process.getuid!();
const login_file = (label: string) => login_link(userInfo().homedir, label);

export type MachineService = {
  label: string;
  path: string;
  previous: string;
  candidate: string;
  installed_app?: string;
  previous_app?: string;
  launcher?: string;
  /** The job names the desktop app, so the job of its update does too. */
  names_app?: boolean;
  /** Only for a machine that this update moves to the newest names. */
  move?: MachineMove;
};
/** What a joined machine from an earlier version gets under a new name. */
export type MachineMove = {
  label: string;
  path: string;
  root: string;
  folders: NameChange[];
  /** The signed app. The old one starts the job of the update, so it stays until the end. */
  app?: NameChange;
};

export async function machine_service_command(argv: string[], allow_nonzero = false) {
  const children = new ChildProcesses();
  try {
    return await run_release_command(
      argv,
      { timeout_seconds: MACHINE_SERVICE_STOP_TIMEOUT_SECONDS, allow_nonzero },
      { child_processes: children, signal: new AbortController().signal, deadline: null },
    );
  } finally {
    children.seal();
    await children.settled();
  }
}

/**
 * True for a joined machine that works for a home of the same account, in a folder that a person
 * chose. That home moves only when the person starts it, and the machine moves with it.
 */
function waits_for_its_home(root: string, args: readonly string[]): boolean {
  const first_address = args[args.indexOf('--panels-server-url') + 1]!;
  const address = local_server_address(new MachineServerLink(root, first_address).current_url);
  if (address === null) return false;
  // A server that moved back to this computer has a number after the name of its folder.
  const home = dirname(executor_link_data_folder(address)).replace(/-\d+$/, '');
  return !usual_server_roots('linux', userInfo().homedir).includes(home);
}

export async function installed_machine_service(
  root: string,
  runtime: string,
  args: string[],
): Promise<MachineService | null> {
  const command = machine_service_command;
  if (process.platform === 'linux') {
    const membership = (await readFile('/proc/self/cgroup', 'utf8'))
      .split('\n')
      .find((line) => line.startsWith('0::'))
      ?.slice(3);
    const label = basename(membership ?? '');
    const joined_service = every_form(INSTALLED_NAMES.linux_joined_machine_service).includes(label);
    if (!joined_service && !/^[\w.-]+\.machine\.service$/.test(label)) return null;
    if (!membership?.includes('/user@' + process.getuid!() + '.service/'))
      throw new Error('The machine does not belong to the account systemd manager.');
    const group = (
      await command([linux_control, '--user', 'show', '-P', 'ControlGroup', label])
    ).stdout.trim();
    if (group !== membership)
      throw new Error('The loaded machine service belongs to a different cgroup.');
    const path = (
      await command([linux_control, '--user', 'show', '-P', 'FragmentPath', label])
    ).stdout.trim();
    if (!isAbsolute(path) || basename(path) !== label || !(await lstat(path)).isFile())
      throw new Error('Cannot locate the installed machine service.');
    const previous = await readFile(path, 'utf8');
    if (
      !previous.includes('Environment=' + unit_value('PLAN_EXECUTOR_ROOT=' + root)) ||
      [...previous.matchAll(/^ExecStart=.+$/gm)].length !== 1
    )
      throw new Error('The installed machine service has different startup inputs.');
    const start = [
      join(runtime, 'node/bin/node'),
      join(runtime, LINUX_EXECUTOR_ENTRYPOINT),
      ...args,
    ];
    // The environment belongs to this installation. All the rest comes from the new release.
    const environment = environment_lines_with_both_names(previous, userInfo().homedir);
    if (!joined_service)
      return {
        ...{ label, path, previous },
        candidate: home_machine_unit(dirname(dirname(root)), start, environment),
      };
    const move = waits_for_its_home(root, args)
      ? undefined
      : move_to(INSTALLED_NAMES.linux_joined_machine_service.newest, label, path, root);
    const candidate = with_new_names(
      joined_machine_unit(start, environment),
      unit_changes(move?.folders ?? [], userInfo().homedir),
    );
    return { label, path, previous, candidate, ...(move && { move }) };
  }

  const joined = mac_installation_paths(userInfo().homedir, root);
  const at_joined_path = root === joined.state;
  const home_root = dirname(dirname(root));
  let label = joined.job;
  let path = joined.plist;
  if (!at_joined_path) {
    if (root !== join(home_root, 'machine/data')) return null;
    const home = JSON.parse(
      await readFile(join(home_root, 'data/mac-home-installation.json'), 'utf8'),
    );
    if (home.root !== home_root || !/^[A-Za-z0-9][A-Za-z0-9.-]*$/.test(home.label))
      throw new Error('Cannot identify the Mac home machine service.');
    label = home.label + MACHINE_SUFFIX;
    path = join(home_root, 'agents', label + '.plist');
  }
  const loaded = await command([mac_control, 'print', domain() + '/' + label], true);
  if (loaded.code !== 0 && at_joined_path && !(await file_exists(path))) return null;
  if (loaded.code !== 0) throw new Error('Cannot inspect the installed Mac machine service.');
  path = await realpath(path);
  if ((await realpath(loaded_job_file(loaded.stdout, login_file(label)))) !== path)
    throw new Error('The loaded Mac machine service has a different definition.');
  const previous = await readFile(path, 'utf8');
  const job = JSON.parse(
    (await command(['/usr/bin/plutil', '-convert', 'json', '-o', '-', path])).stdout,
  );
  if (job.Label !== label || job.EnvironmentVariables?.PLAN_EXECUTOR_ROOT !== root)
    throw new Error('The installed Mac machine service has different startup inputs.');
  const newest_app = join(dirname(joined.app), MAC_APP_NAME);
  const move = at_joined_path
    ? move_to(INSTALLED_NAMES.mac_joined_machine_job.newest, label, path, root, {
        from: joined.app,
        to: newest_app,
      })
    : undefined;
  const launcher = at_joined_path
    ? mac_launcher_program(newest_app)
    : mac_start_program(runtime, MAC_RUNTIME_LAUNCHER_APP);
  const names_app = !at_joined_path && names_mac_app(job);
  const start = [
    launcher,
    WORKER_LAUNCHER_MODE,
    join(runtime, 'node/bin/node'),
    join(runtime, LINUX_EXECUTOR_ENTRYPOINT),
    ...args,
  ];
  const environment = { ...job.EnvironmentVariables, [MACHINE_WORKER_APP_ENV]: launcher };
  const candidate = plist(
    at_joined_path
      ? new_job_names(
          joined_machine_job({
            label: move?.label ?? label,
            bundle_id: joined.bundle_id,
            command: start,
            environment,
            stdout: joined.stdout,
            stderr: joined.stderr,
          }),
          move?.folders ?? [],
        )
      : home_machine_job(
          home_root,
          label,
          { ...mac_job_start(runtime, [], names_app), ProgramArguments: start },
          environment,
        ),
  );
  const previous_launcher = job.EnvironmentVariables[MACHINE_WORKER_APP_ENV];
  return {
    label,
    path,
    previous,
    candidate,
    launcher: move ? joined.app_executable : launcher,
    ...(move && { move }),
    ...(names_app && { names_app }),
    ...(at_joined_path
      ? { installed_app: joined.app }
      : typeof previous_launcher === 'string'
        ? { previous_app: dirname(dirname(dirname(previous_launcher))) }
        : {}),
  };
}

/** Undefined for a machine that has the newest names already. */
function move_to(
  label: string,
  old_label: string,
  old_path: string,
  root: string,
  app?: NameChange,
): MachineMove | undefined {
  const folders = folders_to_move(root, userInfo().homedir);
  const new_app = app && app.from !== app.to ? app : undefined;
  if (label === old_label && !folders.length && !new_app) return undefined;
  return {
    label,
    path: join(
      dirname(old_path),
      basename(old_path).replace(old_label, () => label),
    ),
    root: with_new_names(root, folders),
    folders,
    ...(new_app && { app: new_app }),
  };
}
function new_job_names(job: LaunchJob, folders: readonly NameChange[]): LaunchJob {
  return JSON.parse(JSON.stringify(job), (_, value: unknown) =>
    typeof value === 'string' ? with_new_names(value, folders) : value,
  ) as LaunchJob;
}

async function file_exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

type Started = Pick<MachineService, 'label' | 'path'>;
export async function stop_machine_service(service: Started) {
  if (process.platform === 'linux') {
    await machine_service_command([linux_control, '--user', 'stop', service.label]);
  } else {
    const target = domain() + '/' + service.label;
    const loaded = await machine_service_command([mac_control, 'print', target], true);
    if (loaded.code !== 0 && /Could not find service/i.test(loaded.stderr)) return;
    if (
      loaded.code !== 0 ||
      (await realpath(loaded_job_file(loaded.stdout, login_file(service.label)))) !== service.path
    )
      throw new Error('Cannot identify the loaded Mac machine service for stop.');
    const pid = Number(launchd_field(loaded.stdout, 'pid'));
    const birth = pid > 0 ? darwin_worker_process_birth(pid) : null;
    await machine_service_command([mac_control, 'bootout', target]);
    const deadline = performance.now() + MACHINE_SERVICE_STOP_TIMEOUT_SECONDS * 1000;
    for (;;) {
      const label_state = await machine_service_command([mac_control, 'print', target], true);
      if (
        label_state.code !== 0 &&
        /Could not find service/i.test(label_state.stderr) &&
        (birth === null || darwin_worker_process_birth(pid) !== birth)
      )
        return;
      if (performance.now() >= deadline)
        throw new Error('The previous Mac machine job did not stop.');
      await delay(100);
    }
  }
}

/** Only a joined machine changes its unit, and its join put it into the login of the account. */
export const machine_unit_at_login = (label: string, wanted: boolean) =>
  machine_service_command([linux_control, '--user', wanted ? 'enable' : 'disable', label]);

export async function start_machine_service(service: Started) {
  if (process.platform === 'linux') {
    await machine_service_command([linux_control, '--user', 'daemon-reload']);
    await machine_service_command([linux_control, '--user', 'start', service.label]);
  } else await machine_service_command([mac_control, 'bootstrap', domain(), service.path]);
}

/** The coordinator belongs to its own job so a machine stop cannot terminate it. */
export async function start_machine_coordinator(
  service: MachineService,
  helper_label: string,
  args: string[],
) {
  if (process.platform === 'linux') {
    const path = join(dirname(service.path), helper_label);
    replace_existing_text(
      path,
      '[Unit]\nDescription=Regular Staff machine update\n[Service]\nType=exec\n' +
        'ExecStart=' +
        unit_command(args) +
        '\nRestart=on-failure\nRestartSec=2\n[Install]\nWantedBy=default.target\n',
    );
    await machine_service_command([linux_control, '--user', 'enable', '--now', '--no-block', path]);
  } else {
    const path = join(userInfo().homedir, 'Library/LaunchAgents', helper_label + '.plist');
    replace_existing_text(
      path,
      plist({
        Label: helper_label,
        AssociatedBundleIdentifiers: [
          service.names_app
            ? INSTALLED_NAMES.mac_app_identifier.newest
            : mac_installation_paths(userInfo().homedir).bundle_id,
        ],
        ProgramArguments: args,
        RunAtLoad: true,
        KeepAlive: { SuccessfulExit: false },
      }),
    );
    await machine_service_command([mac_control, 'bootstrap', domain(), path]);
  }
}

export async function remove_machine_coordinator(service: MachineService, helper_label: string) {
  if (process.platform === 'linux') {
    await machine_service_command([linux_control, '--user', 'disable', helper_label]);
    await rm(join(dirname(service.path), helper_label), { force: true });
    await machine_service_command([linux_control, '--user', 'daemon-reload']);
  } else {
    await rm(join(userInfo().homedir, 'Library/LaunchAgents', helper_label + '.plist'), {
      force: true,
    });
    await machine_service_command([mac_control, 'bootout', domain() + '/' + helper_label], true);
  }
}
