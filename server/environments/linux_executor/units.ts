/** The Linux user unit enters the existing shared executor CLI. */
import { join } from 'node:path';
import { validate_executor_launch } from '../../executor/machine/configuration.ts';
import { validate_app_sha } from '../release/logic/manifest.ts';
import { environment_lines, joined_machine_unit } from '../../installation/service_definition.ts';
import type { LinuxExecutorInstallation } from './contracts.ts';
import { LINUX_EXECUTOR_ENTRYPOINT } from './configuration.ts';
import { absolute_executor_path, linux_executor_path } from './logic/paths.ts';

export function render_service(configuration: LinuxExecutorInstallation, runtime: string): string {
  validate_executor_launch(
    configuration.executor_id,
    configuration.revision,
    configuration.server_url,
  );
  validate_app_sha(configuration.revision);
  for (const value of [
    configuration.installation,
    configuration.data,
    configuration.home,
    configuration.node_executable,
    runtime,
  ])
    absolute_executor_path(value);
  const environment = {
    HOME: configuration.home,
    PLAN_EXECUTOR_ROOT: configuration.data,
    PLAN_APP_ROOT: runtime,
    PLAN_APP_SHA: configuration.revision,
    PATH: linux_executor_path(runtime, configuration.node_executable, configuration.home),
  };
  const command = [
    configuration.node_executable,
    join(runtime, LINUX_EXECUTOR_ENTRYPOINT),
    'executor',
    'run',
    '--executor-id',
    configuration.executor_id,
    '--application-revision',
    configuration.revision,
    '--panels-server-url',
    configuration.server_url,
  ];
  return joined_machine_unit(command, environment_lines(environment));
}
