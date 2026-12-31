import type { APNsConfig } from '../notifications/contracts.ts';
import { load_apns_config } from '../notifications/config.ts';
import { readFileSync, existsSync, lstatSync } from 'node:fs';
import { isAbsolute, dirname, join, delimiter, resolve } from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { PlannerError } from './contracts.ts';
import { copy_environment } from './environment.ts';
import { current_release_repository } from '../environments/release/source.ts';
import { settings_to_move, VOICE_KEY_FILE, type SettingsToMove } from './moved_settings.ts';
import { BUILT_IN_MANIFESTS } from '../drivers/built_in_manifests.ts';
export { executor_client_settings } from './environment.ts';
export const HOST = '127.0.0.1';
export { SHUTDOWN_GRACE_SECONDS } from '../lifecycle/configuration.ts';
export const MAX_CONVERSATION_SEND_REQUEST_BYTES = 20 * 1024 * 1024;
/** Only these explicit host inputs cross the installed application launcher boundary. */
export const EXTERNAL_RUNTIME_ENVIRONMENT_KEYS: ReadonlySet<string> = new Set([
  'HOME',
  'LOGNAME',
  'PATH',
  'SHELL',
  'LANG',
  'TERM',
  'TMPDIR',
  'USER',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'REGULAR_STAFF_CONFIG_PATH',
  'REGULAR_STAFF_DB_PATH',
  'REGULAR_STAFF_SERVER_ROOT',
  'REGULAR_STAFF_PORT',
  'REGULAR_STAFF_BOUNDARY_HOUR',
  'REGULAR_STAFF_TICK_SECONDS',
  'REGULAR_STAFF_DISPATCH_ENABLED',
  'REGULAR_STAFF_AUTOMATIC_TICKETS_CREATED_AFTER',
  'REGULAR_STAFF_NOTIFICATIONS_ENABLED',
  'REGULAR_STAFF_READ_THREADS_LISTS',
  'REGULAR_STAFF_SHOW_UNTRIED_SERVICES',
  'REGULAR_STAFF_DISPATCHER_LOCK_PATH',
  'REGULAR_STAFF_LOGS_DIR',
  'REGULAR_STAFF_BACKUP_DIR',
  'REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER',
  'REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN',
  'REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN',
  'REGULAR_STAFF_HOME_NAME',
  'REGULAR_STAFF_GROQ_API_KEY',
  'REGULAR_STAFF_APNS_KEY_PATH',
  'REGULAR_STAFF_APNS_KEY_ID',
  'REGULAR_STAFF_APNS_TEAM_ID',
  'REGULAR_STAFF_APNS_BUNDLE_IDS',
  'REGULAR_STAFF_SERVER_CONTROL_SOCKET',
  'REGULAR_STAFF_UPDATE_REPOSITORY',
  'REGULAR_STAFF_UPDATE_TOKEN_FILE',
  'GOOGLE_API_KEY',
  // TS's explicit lifecycle address must survive the first launcher boundary.
  'REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH',
  'REGULAR_STAFF_SERVER_LISTENER_FD',
  // Each driver's home and the further inputs its launcher passes.
  ...BUILT_IN_MANIFESTS.flatMap(({ manifest }) => [
    ...(manifest.home ? [manifest.home.environment_name] : []),
    ...manifest.launcher_environment_names,
  ]),
]);
export interface Config {
  apns?: APNsConfig | null;
  db_path: string;
  port: number;
  tick_seconds: number;
  dispatch_enabled: boolean;
  /** Ticket lists and Ticket search read on their own threads. Off sends them to the main line. */
  read_threads_lists?: boolean;
  read_threads_versions?: boolean;
  automatic_tickets_created_after?: number;
  notifications_enabled?: boolean;
  dispatcher_lock_path: string;
  logs_dir: string;
  backup_dir: string;
  trusted_ingress_provider: string | null;
  trusted_ingress_allowed_login: string | null;
  trusted_ingress_canonical_origin: string | null;
  /** Empty means no list. */
  package_list_url: string;
  push_service_url: string;
  /** Without trusted ingress, one more name of the home, for example through the owner's proxy. */
  home_name: string | null;
  /** Only the public demo sets this, in code. It holds fictional work. */
  answers_to_any_name?: boolean;
  voice_transcription_base_url: string;
  voice_transcription_model: string;
  voice_transcription_api_key: string | null;
  /** What a server move takes along. */
  moved_settings: SettingsToMove;
  test_mode: boolean;
  fake_now: string | null;
  app_sha: string | null;
  /** Only the move to Connections reads this file. It goes when no backup needs it. */
  old_credential_key_path: string;
  measure_source_timeout_seconds: number;
  workspace_root: string | null;
  ticket_scratch_root: string | null;
  ticket_scratch_database: string | null;
}
export function parseConfigBoolean(
  value: unknown,
  key: string,
  source = String(value).trim(),
): boolean {
  if (typeof value === 'boolean') return value;
  const text = source.toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(text)) return true;
  if (['0', 'false', 'no', 'off'].includes(text)) return false;
  throw new PlannerError('validation', `invalid boolean for ${key}: ${JSON.stringify(value)}`);
}
/** The I/O guards use the same environment-only test setting as loadConfig. */
export function testModeFromEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return parseConfigBoolean(env.REGULAR_STAFF_TEST_MODE ?? '0', 'test_mode');
}
export function machine_runtime_settings(env: Readonly<NodeJS.ProcessEnv> = process.env) {
  return {
    child: env.REGULAR_STAFF_EXECUTOR_RUNTIME_CHILD === '1',
    ready_path: env.REGULAR_STAFF_EXECUTOR_RUNTIME_READY ?? null,
    handoff_path: env.REGULAR_STAFF_EXECUTOR_RUNTIME_HANDOFF ?? null,
  };
}
/** Lifecycle consumers share raw inputs and a copy that does not forward the listener. */
export function lifecycle_launch_settings(env: Readonly<NodeJS.ProcessEnv>) {
  const environment = copy_environment(env);
  const listener_fd = env.REGULAR_STAFF_SERVER_LISTENER_FD;
  delete environment.REGULAR_STAFF_SERVER_LISTENER_FD;
  return {
    environment,
    config_path: env.REGULAR_STAFF_CONFIG_PATH,
    control_socket_path: env.REGULAR_STAFF_SERVER_CONTROL_SOCKET,
    lease_path: env.REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH,
    listener_fd,
  };
}
/** Update discovery uses the invocation snapshot, without another Config load. */
export function update_repository_configuration(
  environment: Readonly<NodeJS.ProcessEnv>,
  server_root?: string,
): { readonly repository: string; readonly token_file: string | null } | null {
  if (!environment.REGULAR_STAFF_UPDATE_REPOSITORY) return null;
  const repository = current_release_repository(environment.REGULAR_STAFF_UPDATE_REPOSITORY);
  const default_file = server_root ? resolve(server_root, 'secrets/update-token') : null;
  const setting = environment.REGULAR_STAFF_UPDATE_TOKEN_FILE ?? default_file;
  const token_file = setting && server_root ? resolve(server_root, setting) : setting || null;
  if (token_file && token_file === default_file) {
    try {
      lstatSync(token_file);
    } catch (error) {
      // Installed services also name this path when the owner installed without a token.
      // Other access errors belong to the release request and must not prevent startup.
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT')
        return { repository, token_file: null };
    }
  }
  return { repository, token_file };
}

/** Account launch inputs are environment-only, shared by native hosts and discovery. */
/** Each driver's home, under every variable that carries it. */
const driver_home_environment_names = BUILT_IN_MANIFESTS.flatMap(({ manifest }) =>
  manifest.home
    ? [manifest.home.environment_name, ...(manifest.home.extra_environment_names ?? [])]
    : [],
);
const installer_unit_environment_names = new Set([
  'HOME',
  ...driver_home_environment_names,
  'PATH',
  'LANG',
  'LANGUAGE',
  'TERM',
  'TMPDIR',
  'TMP',
  'TEMP',
  'USER',
  'LOGNAME',
  'XDG_RUNTIME_DIR',
  'DBUS_SESSION_BUS_ADDRESS',
  'REGULAR_STAFF_CONFIG_PATH',
  'REGULAR_STAFF_DB_PATH',
  'REGULAR_STAFF_SERVER_ROOT',
  'REGULAR_STAFF_APP_ROOT',
  'REGULAR_STAFF_LOGS_DIR',
  'REGULAR_STAFF_BACKUP_DIR',
  'REGULAR_STAFF_WORKSPACE_ROOT',
  'REGULAR_STAFF_TICKET_SCRATCH_ROOT',
  'REGULAR_STAFF_TICKET_SCRATCH_DATABASE',
  'REGULAR_STAFF_CREDENTIAL_KEY_PATH',
  'REGULAR_STAFF_DISPATCHER_LOCK_PATH',
  'REGULAR_STAFF_SERVER_CONTROL_SOCKET',
  'REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH',
  'REGULAR_STAFF_SERVER_URL',
  'REGULAR_STAFF_TEST_MODE',
]);
const installer_unit_path_names = new Set([
  'HOME',
  ...driver_home_environment_names,
  'TMPDIR',
  'TMP',
  'TEMP',
  'XDG_RUNTIME_DIR',
  'REGULAR_STAFF_CONFIG_PATH',
  'REGULAR_STAFF_DB_PATH',
  'REGULAR_STAFF_SERVER_ROOT',
  'REGULAR_STAFF_APP_ROOT',
  'REGULAR_STAFF_LOGS_DIR',
  'REGULAR_STAFF_BACKUP_DIR',
  'REGULAR_STAFF_WORKSPACE_ROOT',
  'REGULAR_STAFF_TICKET_SCRATCH_ROOT',
  'REGULAR_STAFF_TICKET_SCRATCH_DATABASE',
  'REGULAR_STAFF_CREDENTIAL_KEY_PATH',
  'REGULAR_STAFF_DISPATCHER_LOCK_PATH',
  'REGULAR_STAFF_SERVER_CONTROL_SOCKET',
  'REGULAR_STAFF_SERVER_LIFECYCLE_LEASE_PATH',
]);
/** Select explicit production-unit inputs without forwarding test-runner markers. */
export function installer_unit_environment(env: Readonly<NodeJS.ProcessEnv>): {
  environment: NodeJS.ProcessEnv;
  paths: readonly string[];
} {
  const environment: NodeJS.ProcessEnv = {},
    paths: string[] = [];
  for (const [name, value] of Object.entries(env)) {
    if (
      (!installer_unit_environment_names.has(name) && !/^LC_[A-Z_]+$/.test(name)) ||
      value === undefined
    )
      continue;
    environment[name] = value;
    if (installer_unit_path_names.has(name) && value) paths.push(value);
  }
  return { environment, paths };
}

/** Application evidence selects its root through the environment. */
export function applicationRootFromEnvironment(env: NodeJS.ProcessEnv = process.env): string {
  return env.REGULAR_STAFF_APP_ROOT ?? fileURLToPath(new URL('../../', import.meta.url));
}
/** An older server brought the key as this file when it moved. The first start saves it as a key. */
function saved_voice_key(state_root: string): string | null {
  const path = join(state_root, VOICE_KEY_FILE);
  return existsSync(path) ? readFileSync(path, 'utf8').trim() || null : null;
}
export function loadConfig(
  path: string | undefined = undefined,
  env: NodeJS.ProcessEnv = process.env,
  paths: { readonly home?: string; readonly admit_path?: (path: string) => string } = {},
): Config {
  path ??= env.REGULAR_STAFF_CONFIG_PATH ?? 'config.yaml';
  path = paths.admit_path?.(path) ?? path;
  const file: unknown = existsSync(path) ? parse(readFileSync(path, 'utf8')) : {};
  if (file !== null && (typeof file !== 'object' || Array.isArray(file)))
    throw new PlannerError('validation', `config root must be a mapping: ${path}`);
  const values = (file ?? {}) as Record<string, unknown>;
  // A person who empties this line turns the service off, and YAML reads an empty value as null.
  if (values.push_service_url === null) values.push_service_url = '';
  const raw = (key: string, variable: string, fallback?: unknown): unknown =>
    env[variable] ?? values[key] ?? fallback;
  const text = (key: string, variable: string, fallback: string): string =>
    String(raw(key, variable, fallback));
  const optional = (key: string, variable: string): string | null => {
    const v = raw(key, variable);
    return v == null ? null : String(v).trim() || null;
  };
  const integer = (key: string, variable: string, fallback: number): number => {
    const v = raw(key, variable, fallback);
    if (
      typeof v === 'boolean' ||
      !/^[+-]?\d+$/.test(String(v).trim()) ||
      !Number.isSafeInteger(Number(v))
    )
      throw new PlannerError('validation', `invalid integer for ${key}: ${JSON.stringify(v)}`);
    return Number(v);
  };

  const test_mode = testModeFromEnvironment(env);
  let provider =
    optional('trusted_ingress_provider', 'REGULAR_STAFF_TRUSTED_INGRESS_PROVIDER')?.toLowerCase() ??
    null;
  let login = optional(
    'trusted_ingress_allowed_login',
    'REGULAR_STAFF_TRUSTED_INGRESS_ALLOWED_LOGIN',
  );
  let origin = optional(
    'trusted_ingress_canonical_origin',
    'REGULAR_STAFF_TRUSTED_INGRESS_CANONICAL_ORIGIN',
  );
  if (!provider && (login || origin))
    throw new PlannerError(
      'validation',
      'trusted_ingress_provider is required when trusted ingress is configured',
    );
  if (provider) {
    if (provider !== 'tailscale')
      throw new PlannerError('validation', `unsupported trusted_ingress_provider: ${provider}`);
    if (!login)
      throw new PlannerError(
        'validation',
        'trusted_ingress_allowed_login is required for Tailscale trusted ingress',
      );
    if (!origin)
      throw new PlannerError(
        'validation',
        'trusted_ingress_canonical_origin is required for trusted ingress',
      );
    let valid = false;
    let invalid_cause: unknown;
    try {
      const u = new URL(origin);
      valid =
        (u.protocol === 'https:' ||
          (test_mode &&
            u.protocol === 'http:' &&
            ['127.0.0.1', 'localhost'].includes(u.hostname))) &&
        u.pathname === '/' &&
        !u.search &&
        !u.hash;
      origin = u.origin;
    } catch (error) {
      invalid_cause = error; // Reported below.
    }
    if (!valid)
      throw new PlannerError(
        'validation',
        'trusted_ingress_canonical_origin must be an HTTPS origin with no path',
        {},
        invalid_cause === undefined ? undefined : { cause: invalid_cause },
      );
  } else {
    provider = login = origin = null;
  }
  const app_sha = optional('app_sha', 'REGULAR_STAFF_APP_SHA');
  if (app_sha && !/^[a-f0-9]{40}$/.test(app_sha))
    throw new PlannerError('validation', 'app SHA must be a 40-character lowercase Git SHA');
  // An explicit root is relative to the settings file, never the launch directory.
  // Legacy settings without a root retain their existing path interpretation.
  const configured_root = optional('server_root', 'REGULAR_STAFF_SERVER_ROOT');
  const server_root =
    configured_root === null
      ? null
      : env.REGULAR_STAFF_DB_PATH &&
          isAbsolute(env.REGULAR_STAFF_DB_PATH) &&
          !env.REGULAR_STAFF_SERVER_ROOT
        ? resolve(dirname(env.REGULAR_STAFF_DB_PATH))
        : resolve(dirname(path), configured_root);
  const server_path = (key: string, variable: string, fallback: string): string => {
    const value = text(key, variable, fallback);
    return server_root === null ? value : resolve(server_root, value);
  };
  const db_path = server_path(
    'db_path',
    'REGULAR_STAFF_DB_PATH',
    server_root ? 'planning.db' : 'data/planning.db',
  );
  if (server_root !== null && dirname(db_path) !== server_root)
    throw new PlannerError('validation', 'The database must be directly inside server_root');
  const state_root = dirname(resolve(db_path));
  const automatic_cutoff = optional(
    'automatic_tickets_created_after',
    'REGULAR_STAFF_AUTOMATIC_TICKETS_CREATED_AFTER',
  );
  const automatic_tickets_created_after =
    automatic_cutoff === null ? undefined : Number(automatic_cutoff);
  if (
    automatic_tickets_created_after !== undefined &&
    (!Number.isFinite(automatic_tickets_created_after) || automatic_tickets_created_after < 0)
  )
    throw new Error('Automatic Ticket creation cutoff must be a nonnegative Unix timestamp');
  const timeout = integer(
    'measure_source_timeout_seconds',
    'REGULAR_STAFF_MEASURE_SOURCE_TIMEOUT_SECONDS',
    30,
  );
  if (timeout <= 0)
    throw new PlannerError(
      'validation',
      `measure_source_timeout_seconds must be greater than zero: ${timeout}`,
    );
  return {
    apns: load_apns_config(env, state_root, values),
    moved_settings: settings_to_move(env, values),
    db_path,
    automatic_tickets_created_after,
    port: integer('port', 'REGULAR_STAFF_PORT', 8767),
    tick_seconds: integer('tick_seconds', 'REGULAR_STAFF_TICK_SECONDS', 60),
    dispatch_enabled: parseConfigBoolean(
      raw('dispatch_enabled', 'REGULAR_STAFF_DISPATCH_ENABLED', true),
      'dispatch_enabled',
    ),
    read_threads_lists: parseConfigBoolean(
      raw('read_threads_lists', 'REGULAR_STAFF_READ_THREADS_LISTS', true),
      'read_threads_lists',
    ),
    read_threads_versions: parseConfigBoolean(
      raw('read_threads_versions', 'REGULAR_STAFF_READ_THREADS_VERSIONS', true),
      'read_threads_versions',
    ),
    notifications_enabled:
      raw('notifications_enabled', 'REGULAR_STAFF_NOTIFICATIONS_ENABLED') == null
        ? undefined
        : parseConfigBoolean(
            raw('notifications_enabled', 'REGULAR_STAFF_NOTIFICATIONS_ENABLED'),
            'notifications_enabled',
          ),
    dispatcher_lock_path: server_path(
      'dispatcher_lock_path',
      'REGULAR_STAFF_DISPATCHER_LOCK_PATH',
      server_root ? 'dispatcher.lock' : 'data/dispatcher.lock',
    ),
    logs_dir: server_path('logs_dir', 'REGULAR_STAFF_LOGS_DIR', server_root ? 'logs' : 'data/logs'),
    backup_dir: server_path(
      'backup_dir',
      'REGULAR_STAFF_BACKUP_DIR',
      server_root ? 'backups' : 'data/backups',
    ),
    trusted_ingress_provider: provider,
    trusted_ingress_allowed_login: login,
    trusted_ingress_canonical_origin: origin,
    package_list_url: text(
      'package_list_url',
      'REGULAR_STAFF_PACKAGE_LIST_URL',
      test_mode ? '' : 'https://packages.regularstaff.com',
    ),
    push_service_url: text(
      'push_service_url',
      'REGULAR_STAFF_PUSH_SERVICE_URL',
      test_mode ? '' : 'https://push.regularstaff.com',
    ).trim(),
    home_name: optional('home_name', 'REGULAR_STAFF_HOME_NAME'),
    voice_transcription_base_url: text(
      'voice_transcription_base_url',
      'REGULAR_STAFF_VOICE_TRANSCRIPTION_BASE_URL',
      'https://api.groq.com/openai/v1',
    ),
    voice_transcription_model: text(
      'voice_transcription_model',
      'REGULAR_STAFF_VOICE_TRANSCRIPTION_MODEL',
      'whisper-large-v3-turbo',
    ),
    voice_transcription_api_key:
      env.REGULAR_STAFF_GROQ_API_KEY?.trim() || saved_voice_key(state_root),
    test_mode,
    fake_now: test_mode ? env.REGULAR_STAFF_FAKE_NOW || null : null,
    app_sha,
    old_credential_key_path: server_path(
      'credential_key_path',
      'REGULAR_STAFF_CREDENTIAL_KEY_PATH',
      server_root ? 'credential-secrets/key' : join(dirname(db_path), 'credential-secrets', 'key'),
    ),
    measure_source_timeout_seconds: timeout,
    workspace_root: optional('workspace_root', 'REGULAR_STAFF_WORKSPACE_ROOT'),
    ticket_scratch_root: optional('ticket_scratch_root', 'REGULAR_STAFF_TICKET_SCRATCH_ROOT'),
    ticket_scratch_database: optional(
      'ticket_scratch_database',
      'REGULAR_STAFF_TICKET_SCRATCH_DATABASE',
    ),
  };
}
