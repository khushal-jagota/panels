import { is_setting } from '../../core/setting_names.ts';
import { expand_path } from '../paths.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';
import type { EnvironmentRunOptions, ResolvedEnvironmentInstance } from './contracts.ts';
import { validate_environment_values } from './logic.ts';

const ALLOWED_AMBIENT = new Set(['LANG', 'LANGUAGE', 'PATH', 'TERM', 'TMPDIR']);

export function build_environment_run_env(
  instance: ResolvedEnvironmentInstance,
  options: EnvironmentRunOptions,
): Record<string, string> {
  const ambient: Record<string, string> = {};
  for (const [key, value] of Object.entries(options.ambient))
    if (value !== undefined && (ALLOWED_AMBIENT.has(key) || key.startsWith('LC_')))
      ambient[key] = value;
  return {
    ...ambient,
    ...validate_environment_values(options.credentials, instance.kind),
    REGULAR_STAFF_DB_PATH: instance.db_path,
    REGULAR_STAFF_PORT: String(options.runtime_port),
    REGULAR_STAFF_LOGS_DIR: instance.logs_dir,
    REGULAR_STAFF_DISPATCHER_LOCK_PATH: instance.dispatcher_lock_path,
    REGULAR_STAFF_SERVER_CONTROL_SOCKET: instance.server_control_socket_path,
    ...(options.ambient.HOME === undefined
      ? {}
      : { HOME: options.ambient.HOME, ...carried_homes(options.ambient.HOME) }),
  };
}
function carried_homes(account_home: string): Record<string, string> {
  const homes: Record<string, string> = {};
  for (const { manifest } of BUILT_IN_MANIFESTS)
    if (manifest.home && is_setting(manifest.home.environment_name))
      homes[manifest.home.environment_name] = expand_path(manifest.home.default_path, account_home);
  return homes;
}
export function build_test_environment_run_env(
  instance: ResolvedEnvironmentInstance,
  options: EnvironmentRunOptions,
): Record<string, string> {
  return {
    ...build_environment_run_env(instance, options),
    REGULAR_STAFF_TEST_MODE: '1',
    REGULAR_STAFF_FAKE_NOW: '2026-07-04T12:00:00+00:00',
    REGULAR_STAFF_TICK_SECONDS: '1',
  };
}
