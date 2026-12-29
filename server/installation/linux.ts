import { update_home_command } from './commands.ts';
import { existsSync, lstatSync } from 'node:fs';
import { lstat, mkdir, open, readdir, readFile, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { probe_loopback_port } from '../core/http/loopback_port.ts';
import { resolved_path } from '../environments/paths.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import {
  assert_release_execution,
  ReleaseCommandTimedOut,
} from '../environments/release/process.ts';
import { turn_on_lingering } from './lingering.ts';
import { first_machine_arguments } from './machine.ts';
import { every_form, INSTALLED_NAMES } from './names.ts';
import { HomeRefusal } from './refusal_words.ts';
import { service_answer } from './service_answer.ts';
import { holds_work } from './unfinished.ts';
import { home_service_environment, machine_service_environment } from './environment.ts';
import {
  HOME_SERVICE_COMMAND_TIMEOUT_SECONDS,
  HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS,
  HOME_SERVICE_STOP_TIMEOUT_SECONDS,
} from './configuration.ts';
import {
  environment_lines,
  home_machine_unit,
  home_units,
  home_update_unit,
  MACHINE_SUFFIX,
  SCHEDULED_SUFFIXES,
  unit_command,
  unit_directory,
  unit_environment,
  unit_value,
  unit_works_in,
} from './service_definition.ts';
import type {
  HomeInstallRequest,
  HomeInstallHost,
  HomeMachine,
  HomePart,
  HomePartRole,
  HomePlace,
  HomeServiceControl,
  HomeServicePlan,
  HomeServiceRemoval,
} from './contracts.ts';

/** A null machine environment leaves out the machine code unit: the machine already runs it. */
export function linux_home_units(
  request: HomeInstallRequest,
  environment: Readonly<Record<string, string>>,
  machine_environment: Readonly<Record<string, string>> | null,
  host: HomeInstallHost,
): Record<string, string> {
  const { root, service } = request;
  return {
    ...home_units(root, service, environment_lines(environment)),
    ...(machine_environment && {
      [service + MACHINE_SUFFIX + '.service']: home_machine_unit(
        root,
        first_machine_arguments(request, host),
        environment_lines(machine_environment),
      ),
    }),
  };
}
function systemctl_seconds(args: readonly string[], observation: boolean): number {
  if (observation) return HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS;
  return args[0] === 'stop'
    ? HOME_SERVICE_STOP_TIMEOUT_SECONDS
    : HOME_SERVICE_COMMAND_TIMEOUT_SECONDS;
}
async function require_absent(path: string): Promise<void> {
  try {
    await lstat(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
    throw error;
  }
  throw new Error(`The service file already exists: ${path}`);
}
export async function create_linux_home_service(
  request: HomeInstallRequest,
  host: HomeInstallHost,
  machine = true,
): Promise<HomeServicePlan> {
  const units = linux_home_units(
    request,
    await home_service_environment(request, host),
    machine ? await machine_service_environment(request, host) : null,
    host,
  );
  const files = Object.entries(units).map(([name, content]) => ({
    path: join(unit_directory(host.account_home), name),
    content,
    mode: 0o600,
  }));
  const names = Object.keys(units);
  const attempted: string[] = [];
  const command = (
    args: readonly string[],
    execution: ReleaseExecution,
    observation = false,
    allow_nonzero = false,
  ) =>
    host.command(
      ['systemctl', '--user', ...args],
      execution,
      systemctl_seconds(args, observation),
      allow_nonzero,
    );
  const bound_fragment = async (
    name: string,
    execution: ReleaseExecution,
    assert_owned: (path: string) => Promise<void>,
  ) => {
    const path = files[names.indexOf(name)]!.path;
    await assert_owned(path);
    const result = await command(
      ['show', name, '--property=FragmentPath', '--value'],
      execution,
      true,
      true,
    );
    if (
      result.code !== 0 ||
      !result.stdout.trim() ||
      (await resolved_path(result.stdout.trim())) !== (await resolved_path(path))
    )
      throw new Error(`The service no longer belongs to this installation: ${name}`);
  };
  return {
    files,
    links: [],
    async preflight(execution) {
      // Lingering also starts the service manager that the next command asks.
      await turn_on_lingering(host, execution);
      await command(['show-environment'], execution);
      for (const file of files) {
        await require_absent(file.path);
        const name = names[files.indexOf(file)]!;
        const result = await command(
          ['show', name, '--property=LoadState', '--value'],
          execution,
          true,
          true,
        );
        if (result.stdout.trim() !== 'not-found')
          throw new Error(`The service exists or cannot be inspected: ${name}`);
      }
    },
    async start_home(execution) {
      await command(['daemon-reload'], execution);
      const name = request.service + '.service';
      attempted.push(name);
      await command(['enable', '--now', name], execution);
    },
    async start_machine(execution) {
      const name = request.service + MACHINE_SUFFIX + '.service';
      if (!names.includes(name)) throw new Error('This home plan has no machine code service');
      attempted.push(name);
      await command(['enable', '--now', name], execution);
    },
    async start_auxiliaries(execution) {
      for (const suffix of SCHEDULED_SUFFIXES) {
        const name = request.service + suffix + '.timer';
        attempted.push(name);
        await command(['enable', '--now', name], execution);
      }
    },
    async finish_cleanup(execution) {
      await command(['daemon-reload'], execution);
    },
    async stop(execution, assert_owned) {
      if (!attempted.length) return;
      const machine_name = request.service + MACHINE_SUFFIX + '.service';
      for (const name of [
        ...names.filter((name) => name === machine_name),
        ...[...names].reverse().filter((name) => name !== machine_name),
      ]) {
        await bound_fragment(name, execution, assert_owned);
        await command(['stop', name], execution);
      }
      for (const name of [...attempted].reverse()) {
        await bound_fragment(name, execution, assert_owned);
        await command(['disable', name], execution);
      }
      for (const name of names) {
        const result = await command(['is-active', name], execution, true, true);
        if (!['inactive', 'failed'].includes(result.stdout.trim()))
          throw new Error(`Cannot confirm that the new service stopped: ${name}`);
      }
      if (attempted.includes(machine_name))
        host.remove_comeback?.(files[names.indexOf(machine_name)]!.path);
    },
  };
}
/** Reads and stops units of one account. */
function linux_units(host: HomeInstallHost, execution: ReleaseExecution) {
  const directory = unit_directory(host.account_home);
  const command = (args: readonly string[], observation = false, allow_nonzero = false) =>
    host.command(
      ['systemctl', '--user', ...args],
      execution,
      systemctl_seconds(args, observation),
      allow_nonzero,
    );
  const ask = (
    args: readonly string[],
    is_answer: Parameters<typeof service_answer>[1] = (result) => result.code === 0,
  ) => service_answer(command(args, true, true), is_answer, execution);
  const runs = async (name: string): Promise<boolean> => {
    const result = await ask(['is-active', name], ({ stdout }) => stdout.trim() !== '');
    return !['inactive', 'failed'].includes(result.stdout.trim());
  };
  /** A change that fails because systemd is gone is no answer either. */
  const change = async (args: readonly string[]): Promise<void> => {
    assert_release_execution(execution);
    try {
      await command(args);
    } catch (error) {
      if (!(error instanceof ReleaseCommandTimedOut)) await ask(['show-environment']);
      throw error;
    }
  };
  return {
    directory,
    change,
    runs,
    async enabled(name: string): Promise<boolean> {
      const result = await ask(
        ['is-enabled', name],
        // systemd before version 253 names a missing file only here.
        ({ stdout, stderr }) =>
          stdout.trim() !== '' ||
          /^Failed to get unit file state for .*: No such file or directory$/m.test(stderr),
      );
      return result.stdout.trim() === 'enabled';
    },
    async read(name: string): Promise<string | null> {
      try {
        const info = await lstat(join(directory, name));
        if (!info.isFile()) throw new Error(`The service file is not a regular file: ${name}`);
        return await readFile(join(directory, name), 'utf8');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw error;
      }
    },
    /** False when systemd does not know the unit. Another file of the same name is an error. */
    async loaded(name: string, path = join(directory, name)): Promise<boolean> {
      const result = await ask(['show', name, '--property=FragmentPath', '--value']);
      const fragment = result.stdout.trim();
      if (!fragment) return false;
      if ((await resolved_path(fragment)) !== (await resolved_path(path)))
        throw new Error(`The service belongs to another installation: ${name}`);
      return true;
    },
    /** False when the unit still runs after the stop limit. */
    async stop(name: string): Promise<boolean> {
      try {
        await change(['stop', name]);
      } catch (error) {
        if (!(error instanceof ReleaseCommandTimedOut)) throw error;
      }
      return !(await runs(name));
    },
    disable: (name: string) => change(['disable', name]),
  };
}
const timer_starts = (timer: string, name: string) =>
  timer.split('\n').includes(`Unit=${name.replace(/\.timer$/, '.service')}`);
/**
 * Stop and remove the home units of a moved home that did not take over. A service unit belongs
 * to `root` only when it works in `root`; a timer belongs only with its service. It never names
 * a machine code unit.
 */
export const remove_linux_home_service: HomeServiceRemoval = async (
  root,
  service,
  host,
  execution,
) => {
  const units = linux_units(host, execution);
  // Timers first, so a service file never leaves before the timer that starts it.
  const names = [
    ...SCHEDULED_SUFFIXES.map((suffix) => service + suffix + '.timer'),
    ...SCHEDULED_SUFFIXES.map((suffix) => service + suffix + '.service'),
    service + '.service',
  ];
  const contents = new Map<string, string | null>();
  for (const name of names) contents.set(name, await units.read(name));
  const owned = (name: string): boolean => {
    const content = contents.get(name);
    if (content == null) return false;
    if (name.endsWith('.service')) return unit_works_in(content, root, host.account_home);
    return timer_starts(content, name) && owned(name.replace(/\.timer$/, '.service'));
  };
  const loaded: string[] = [];
  for (const name of names) {
    if (contents.get(name) != null && !owned(name))
      throw new Error(`The service belongs to another installation: ${name}`);
    if (await units.loaded(name)) loaded.push(name);
  }
  for (const name of loaded) {
    if (!(await units.stop(name)))
      throw new Error(`Cannot confirm that the moved home service stopped: ${name}`);
    if (contents.get(name) != null) await units.disable(name);
  }
  // A timer can start its service again until the timer itself stopped.
  for (const name of names)
    if (await units.runs(name))
      throw new Error(`Cannot confirm that the moved home service stopped: ${name}`);
  for (const name of names)
    if (contents.get(name) != null) {
      assert_release_execution(execution);
      await unlink(join(units.directory, name));
    }
  if (loaded.length || [...contents.values()].some((content) => content != null))
    await units.change(['daemon-reload']);
};

/** Write what is missing, and what a power loss cut off. Nothing changes if a file has other words. */
async function complete_files(files: HomeServicePlan['files']): Promise<void> {
  const incomplete: HomeServicePlan['files'][number][] = [];
  for (const file of files) {
    const found = await readFile(file.path, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (found === file.content) continue;
    if (found !== null && !file.content.startsWith(found))
      throw new HomeRefusal(`A person changed this file, so the setup did not go on: ${file.path}`);
    incomplete.push(file);
  }
  for (const { path, content, mode } of incomplete) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const file = await open(path, 'w', mode);
    try {
      await file.writeFile(content);
      await file.sync();
    } finally {
      await file.close();
    }
    const folder = await open(dirname(path));
    try {
      await folder.sync();
    } finally {
      await folder.close();
    }
  }
}
/**
 * Bring an install that lost its power after its mark was gone to the point where `turn_on` can
 * finish it. A home that ran and is off now was turned off by a person, so it stays off.
 */
export async function complete_linux_home(
  request: HomeInstallRequest,
  command_link: HomeServicePlan['files'][number],
  host: HomeInstallHost,
  execution: ReleaseExecution,
): Promise<void> {
  const units = linux_units(host, execution);
  const name = request.service + '.service';
  if (await units.runs(name)) return;
  const { root, service } = request;
  if (holds_work({ system: 'linux', account_home: host.account_home, root, service }, null))
    throw new HomeRefusal(`Regular Staff in ${root} is not running. Start it, then try again.`);
  await probe_loopback_port(request.port).catch(() => {
    throw new HomeRefusal(
      `Another program uses port ${request.port}. Close that program, then try again.`,
    );
  });
  const { files } = await create_linux_home_service(request, host);
  const command = lstatSync(command_link.path, { throwIfNoEntry: false });
  const no_command = !command || (command.isFile() && command.size === 0);
  await complete_files(no_command ? [...files, command_link] : files);
  update_home_command(host.account_home, root);
  await units.change(['daemon-reload']);
  // One step, because the first look into the database leaves files, as a home that ran does.
  await units.change(['enable', '--now', name]);
}

interface LoginUnit {
  readonly role: HomePartRole;
  /** The unit that starts at login. */
  readonly name: string;
  /** The service of a timer. It can run while its timer is stopped. */
  readonly started: string | null;
  /** The file, when it is not in the unit folder itself. */
  readonly path?: string;
}
async function linux_machine_units(
  machine: HomeMachine,
  host: HomeInstallHost,
  read: (name: string) => Promise<string | null>,
): Promise<LoginUnit[]> {
  const found: LoginUnit[] = [];
  const names =
    machine.installed_with === null
      ? every_form(INSTALLED_NAMES.linux_joined_machine_service)
      : [machine.installed_with.service + MACHINE_SUFFIX + '.service'];
  const state = 'Environment=' + unit_value('PLAN_EXECUTOR_ROOT=' + machine.root);
  for (const name of names) {
    const content = await read(name);
    if (content === null) continue;
    if (!content.includes(state)) {
      if (machine.installed_with === null) continue;
      throw new Error(`The service belongs to another installation: ${name}`);
    }
    found.push({ role: 'machine', name, started: null });
  }
  const updates = unit_command(['', join(machine.root, 'updates')]).slice(3);
  for (const name of await readdir(unit_directory(host.account_home)))
    if (
      name.endsWith('.service') &&
      every_form(INSTALLED_NAMES.machine_update_job_prefix).some((form) => name.startsWith(form)) &&
      (await read(name))?.includes(` ${updates} `)
    )
      found.push({ role: 'machine_update', name, started: null });
  return found;
}
/** Off means that no unit of the home is enabled or active. The unit files stay, with their ports and keys. */
export function linux_home_control(
  host: HomeInstallHost,
  execution: ReleaseExecution,
): HomeServiceControl {
  const units = linux_units(host, execution);
  const known = new Map<string, LoginUnit>();
  const unit_of = (part: HomePart) => known.get(part.name)!;
  const home_units_of = async (home: HomePlace): Promise<LoginUnit[]> => {
    const found: LoginUnit[] = [];
    for (const suffix of ['', ...SCHEDULED_SUFFIXES]) {
      const service = home.service + suffix + '.service';
      const content = await units.read(service);
      if (content === null) continue;
      if (!unit_works_in(content, home.root, host.account_home))
        throw new Error(`The service belongs to another installation: ${service}`);
      if (suffix === '') {
        found.push({ role: 'home', name: service, started: null });
        continue;
      }
      const name = home.service + suffix + '.timer';
      const timer = await units.read(name);
      if (timer === null) continue;
      if (!timer_starts(timer, name))
        throw new Error(`The service belongs to another installation: ${name}`);
      found.push({ role: 'schedule', name, started: service });
    }
    const data = join(home.root, 'data'),
      update = home_update_unit(data),
      path = join(data, update);
    if (existsSync(path)) found.push({ role: 'home_update', name: update, started: null, path });
    return found;
  };
  return {
    async parts(home) {
      const found = await home_units_of(home);
      for (const machine of home.machines)
        found.push(...(await linux_machine_units(machine, host, units.read)));
      const parts: HomePart[] = [];
      for (const unit of found) {
        known.set(unit.name, unit);
        const loaded = await units.loaded(unit.name, unit.path);
        parts.push({
          role: unit.role,
          name: unit.name,
          at_login: loaded && (await units.enabled(unit.name)),
          runs:
            loaded &&
            ((await units.runs(unit.name)) ||
              (unit.started !== null && (await units.runs(unit.started)))),
        });
      }
      return parts;
    },
    async leave_login(part) {
      if (await units.enabled(part.name)) await units.disable(part.name);
    },
    async stop(part) {
      const { name, started, path } = unit_of(part);
      // The unit of an update leaves systemd when its link goes.
      if (path !== undefined && !(await units.loaded(name, path))) return;
      const stopped = await units.stop(name);
      // Machine code that runs writes its line again.
      if (part.role === 'machine' && stopped) host.remove_comeback?.(join(units.directory, name));
      if (started !== null) await units.stop(started);
    },
    enter_login: (part) => units.change(['enable', part.name]),
    // The job of a machine update waits for its own end, so nobody waits for it here.
    start: (part) =>
      units.change(['start', ...(part.role === 'machine_update' ? ['--no-block'] : []), part.name]),
    async start_files(home) {
      const names: string[] = [],
        stamps: string[] = [],
        unsure: string[] = [];
      const present = (name: string) =>
        lstatSync(join(units.directory, name), { throwIfNoEntry: false });
      for (const suffix of ['', ...SCHEDULED_SUFFIXES]) {
        const service = home.service + suffix + '.service',
          timer = home.service + suffix + '.timer';
        const content = await units.read(service);
        const own = content !== null && unit_works_in(content, home.root, host.account_home);
        if (content !== null) (own ? names : unsure).push(service);
        const starts = suffix === '' ? null : await units.read(timer);
        if (starts === null) continue;
        (own && timer_starts(starts, timer) ? names : unsure).push(timer);
        // systemd keeps the time of the last run there.
        const stamp = join(host.account_home, '.local/share/systemd/timers', 'stamp-' + timer);
        if (own && existsSync(stamp)) stamps.push(stamp);
      }
      const machines: string[] = [];
      for (const machine of home.machines)
        for (const { role, name } of await linux_machine_units(machine, host, units.read)) {
          names.push(name);
          if (role === 'machine') machines.push(name);
        }
      // Only its link is in the unit folder.
      const update = home_update_unit(join(home.root, 'data'));
      if (present(update)) names.push(update);
      const path = (name: string) => join(units.directory, name);
      return {
        own: [...names.map(path), ...stamps],
        comeback_units: machines.map(path),
        // A person writes such a folder.
        unsure: [
          ...unsure,
          ...names.map((name) => name + '.d').filter((name) => present(name) !== undefined),
        ].map(path),
      };
    },
    async environment(home, part) {
      const name = home.service + (part === 'machine' ? MACHINE_SUFFIX : '') + '.service';
      return unit_environment((await units.read(name)) ?? '', host.account_home);
    },
    forget_files: () => units.change(['daemon-reload']),
  };
}
