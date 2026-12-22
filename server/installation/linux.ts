/** User systemd units for one new home, with loaded-fragment checks before cleanup. */
import { lstat, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { resolved_path } from '../environments/paths.ts';
import type { ReleaseExecution } from '../environments/release/contracts.ts';
import { assert_release_execution } from '../environments/release/process.ts';
import { first_machine_arguments } from './machine.ts';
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
  MACHINE_SUFFIX,
  SCHEDULED_SUFFIXES,
  unit_directory,
  unit_works_in,
} from './service_definition.ts';
import type {
  HomeInstallRequest,
  HomeInstallHost,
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
/** `machine: false` plans the home without machine code, for a machine that already runs it. */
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
      const linger = await host.command(
        ['loginctl', 'show-user', String(host.uid), '--property=Linger', '--value'],
        execution,
        HOME_SERVICE_OBSERVATION_TIMEOUT_SECONDS,
        true,
      );
      if (linger.code !== 0 || linger.stdout.trim() !== 'yes')
        throw new Error('Enable user lingering before installation');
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
    },
  };
}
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
  const directory = unit_directory(host.account_home);
  // Timers first, so a service file never leaves before the timer that starts it.
  const names = [
    ...SCHEDULED_SUFFIXES.map((suffix) => service + suffix + '.timer'),
    ...SCHEDULED_SUFFIXES.map((suffix) => service + suffix + '.service'),
    service + '.service',
  ];
  const command = (args: readonly string[], observation = false, allow_nonzero = false) =>
    host.command(
      ['systemctl', '--user', ...args],
      execution,
      systemctl_seconds(args, observation),
      allow_nonzero,
    );
  const read = async (name: string): Promise<string | null> => {
    try {
      const info = await lstat(join(directory, name));
      if (!info.isFile()) throw new Error(`The service file is not a regular file: ${name}`);
      return await readFile(join(directory, name), 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  };
  const contents = new Map<string, string | null>();
  for (const name of names) contents.set(name, await read(name));
  const owned = (name: string): boolean => {
    const content = contents.get(name);
    if (content == null) return false;
    if (name.endsWith('.service')) return unit_works_in(content, root, host.account_home);
    return (
      content.split('\n').includes(`Unit=${name.replace(/\.timer$/, '.service')}`) &&
      owned(name.replace(/\.timer$/, '.service'))
    );
  };
  const loaded: string[] = [];
  for (const name of names) {
    if (contents.get(name) != null && !owned(name))
      throw new Error(`The service belongs to another installation: ${name}`);
    const result = await command(['show', name, '--property=FragmentPath', '--value'], true, true);
    const fragment = result.code === 0 ? result.stdout.trim() : '';
    if (!fragment) continue;
    if ((await resolved_path(fragment)) !== (await resolved_path(join(directory, name))))
      throw new Error(`The service belongs to another installation: ${name}`);
    loaded.push(name);
  }
  for (const name of loaded) {
    assert_release_execution(execution);
    await command(['stop', name]);
    if (contents.get(name) != null) await command(['disable', name]);
  }
  for (const name of names) {
    const result = await command(['is-active', name], true, true);
    if (!['inactive', 'failed'].includes(result.stdout.trim()))
      throw new Error(`Cannot confirm that the moved home service stopped: ${name}`);
  }
  for (const name of names)
    if (contents.get(name) != null) {
      assert_release_execution(execution);
      await unlink(join(directory, name));
    }
  if (loaded.length || [...contents.values()].some((content) => content != null))
    await command(['daemon-reload']);
};
