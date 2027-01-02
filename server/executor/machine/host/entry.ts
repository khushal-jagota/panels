import type { ShellCommands } from '../../../drivers/core/executor.ts';
import { shell_commands } from '../staff.ts';
import { MachineServerLink } from '../../../server_link/machine.ts';
import {
  move_agent_programs,
  moves_agent_programs,
} from '../../../conversation/snapshot/account_folder.ts';
import { backend_executable_path } from '../../../conversation/snapshot/environment.ts';
import { SHUTDOWN_GRACE_SECONDS, SHUTDOWN_HARD_SECONDS } from '../../../lifecycle/configuration.ts';
import { create_machine_adapter_host, load_executor_drivers } from '../adapters.ts';
import type { LoadedExecutorDriver, MachineAdapterHost } from '../adapters.ts';
import { create_machine_catalog } from '../catalog/production.ts';
import { MACHINE_RUNTIME_UPDATE_EXIT_CODE } from '../configuration.ts';
import { MachineUpdateController, create_update_session } from '../updates/controller.ts';
import { failure_detail } from '../failure_detail.ts';
import { note_failed_start } from '../transport/failures.ts';
import { MachineHostService } from './service.ts';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { BUILT_IN_DRIVERS } from '../../../drivers/built_in.ts';
import type { TranscriptDirectory } from '../../../conversation/usage/contracts.ts';
import { UsageService } from '../../../conversation/usage/UsageService.ts';
import type { MachineHostBindings, MachineHostOptions } from './contracts.ts';

export function production_bindings(
  configuration: MachineHostOptions,
  environment: Readonly<NodeJS.ProcessEnv>,
  drivers: readonly LoadedExecutorDriver[],
  replacing: () => void = () => {},
  commands?: ShellCommands,
): MachineHostBindings {
  return {
    staff_command: commands?.staff_command,
    adapters: (owners) => {
      const account_home = environment.HOME ?? homedir();
      const { paths, panels_server_url } = configuration;
      if (moves_agent_programs(paths.root, account_home, panels_server_url))
        move_agent_programs(join(account_home, '.local'));
      return create_machine_adapter_host({
        shell_commands: commands,
        ...owners,
        drivers,
        executor_root: configuration.paths.root,
        get panels_server_url() {
          return new MachineServerLink(configuration.paths.root, configuration.panels_server_url)
            .current_url;
        },
        environment,
        executable_path: (name) => backend_executable_path(name, environment),
      });
    },
    catalog: (host, owners, on_failure, client) =>
      create_machine_catalog({
        host,
        ...owners,
        on_failure,
        version_changed: (key, signal) => client.backend_changed(key, signal),
        resolve_backend_secret: (id) => client.backend_secret(id),
        recorded_usage: machine_recorded_usage(configuration, host),
      }),
    updates: (context) =>
      new MachineUpdateController({
        paths: context.paths,
        runner: context.runner,
        programs: context.backend_launch_guard,
        presence: { identity: context.identity, leased: () => context.presence.leased() },
        outbox: context.outbox,
        files: context.update_files,
        authentication_headers: () => context.client.authentication_headers(),
        runtime: context.runtime,
        session_factory: () =>
          create_update_session(context.client.server_url, {
            ...configuration.http,
            server_link: context.client.server_link,
          }),
        request_exit: () => {
          replacing();
          context.request_exit(MACHINE_RUNTIME_UPDATE_EXIT_CODE);
        },
        on_failure: context.on_failure,
      }),
  };
}

/** Of every account on this machine, also a removed one. A new account counts at the next read. */
async function transcript_directories(host: MachineAdapterHost): Promise<TranscriptDirectory[]> {
  const folders = [
    ...host.drivers.map(({ instance_id, host: { environment } }) => ({
      program: instance_id as string,
      environment,
    })),
    ...host.login_folders.usage_folders(),
  ];
  const directories = await Promise.all(
    folders.map(async ({ program, environment }) => {
      const { instance_id, transcript_usage } = host.drivers.find(
        (driver) => driver.instance_id === program,
      )!;
      const source = await transcript_usage?.(environment);
      if (source === undefined) return [];
      const { home_directories, kind, parser_module } = source;
      return home_directories.map((dir) => ({ provider: instance_id, dir, kind, parser_module }));
    }),
  );
  return directories.flat();
}

function machine_recorded_usage(
  configuration: MachineHostOptions,
  host: MachineAdapterHost,
): UsageService {
  const state_directory = join(configuration.paths.root, 'usage');
  mkdirSync(state_directory, { recursive: true });
  return new UsageService(state_directory, () => transcript_directories(host));
}

export async function run_machine_service(
  configuration: MachineHostOptions,
  environment: Readonly<NodeJS.ProcessEnv>,
): Promise<number> {
  let service: MachineHostService | undefined;
  let interrupted: number | undefined;
  const interrupt = (code: number) => {
    interrupted ??= code;
    service?.request_exit(code);
  };
  const sigint = () => interrupt(130),
    sigterm = () => interrupt(143);
  const options = () => ({ deadline: performance.now() / 1000 + SHUTDOWN_GRACE_SECONDS });
  // The fixed supervisor swaps runtimes only on the update exit code. Once the swap is saved,
  // failed or unfinished cleanup of this runtime cannot keep it.
  let replaced = false;
  const replacing = () => {
    replaced = true;
  };
  // A killed agent that hangs never lets this program finish. Without an end, all agents here stay
  // stopped, and no new machine code starts. The next one reads the kill from the record.
  let forced: ReturnType<typeof setTimeout> | undefined;
  const exiting = (code: number) => {
    forced ??= setTimeout(() => {
      console.error('Machine code ends before its cleanup finished.');
      process.exit(replaced ? MACHINE_RUNTIME_UPDATE_EXIT_CODE : code);
    }, SHUTDOWN_HARD_SECONDS * 1000);
  };
  process.on('SIGINT', sigint);
  process.on('SIGTERM', sigterm);
  try {
    service = await MachineHostService.open(
      configuration,
      {
        ...production_bindings(
          configuration,
          environment,
          await load_executor_drivers(BUILT_IN_DRIVERS, configuration.executor_id),
          replacing,
          await shell_commands(environment, configuration.panels_server_url),
        ),
        exiting,
      },
      options(),
    );
    if (interrupted !== undefined) {
      service.request_exit(interrupted);
      await service.settled();
      return interrupted;
    }
    return await service.run();
  } catch (error) {
    if (!service && interrupted === undefined) note_failed_start(configuration.paths.root);
    if (!replaced) throw error;
    console.error('Executor cleanup failed before its replacement:', failure_detail(error));
    return MACHINE_RUNTIME_UPDATE_EXIT_CODE;
  } finally {
    try {
      if (service) {
        try {
          await service.stop(options());
        } finally {
          await service.settled();
        }
      }
    } catch (error) {
      if (!replaced) throw error;
    } finally {
      // A handle that outlives this return still cannot hold the exit.
      forced?.unref();
      process.removeListener('SIGINT', sigint);
      process.removeListener('SIGTERM', sigterm);
    }
  }
}
