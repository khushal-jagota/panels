import { assert_installer_path } from './installer/configuration.ts';
import { AppValidationError } from '../release/contracts.ts';
import { installer_unit_environment } from '../../core/config.ts';
import { environment_lines, unit_command } from '../../installation/service_definition.ts';

export function selected_installer_environment(
  environment: Readonly<NodeJS.ProcessEnv>,
): NodeJS.ProcessEnv {
  const selection = installer_unit_environment(environment);
  for (const value of Object.values(selection.environment))
    if (value?.includes('\0')) throw new AppValidationError('installer environment contains NUL');
  for (const path of selection.paths) assert_installer_path(path, environment);
  const selected = selection.environment;
  return selected;
}
/** A registered job survives its home. Retry its retained command at most once if it exits abnormally. */
export function supervised_installer(command: readonly string[]): string[] {
  return [
    '/bin/sh',
    '-c',
    '"$@"; code=$?; case "$code" in 0|2) exit "$code";; esac; exec "$@"',
    'panels-installer',
    ...command,
  ];
}
/** A regular user unit survives loss of the manager. The marker disappears when the trial settles. */
export function installer_unit(
  command: readonly string[],
  marker: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): string {
  if (!marker.startsWith('/') || /[\x00-\x1f\x7f]/.test(marker))
    throw new Error('Invalid installer marker path');
  return [
    '[Unit]',
    'Description=Regular Staff home update',
    'ConditionPathExists=' + marker.replaceAll('%', '%%'),
    '[Service]',
    'Type=simple',
    'Restart=on-abnormal',
    'SuccessExitStatus=2',
    'UnsetEnvironment=NODE_OPTIONS NODE_PATH LD_PRELOAD LD_LIBRARY_PATH VITEST PYTEST_CURRENT_TEST',
    ...environment_lines(selected_installer_environment(environment) as Record<string, string>),
    'ExecStart=' + unit_command(supervised_installer(command)),
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n');
}
/** A unit whose start still waits is also "inactive", but `Job` then holds a number. */
export function installer_unit_ended(properties: string): boolean {
  return /^ActiveState=(?:inactive|failed)$/m.test(properties) && !/^Job=[1-9]/m.test(properties);
}
