import { remove_dead_runs, retain_release } from './releases.ts';
import { readdir } from 'node:fs/promises';
import { local_command, machine_configuration } from '../../drivers/core/machine_configuration.ts';
import { is_record } from '../../core/records.ts';
import {
  FIRST_INSTALL,
  RELEASE_COPY,
  install_bundled,
  is_release_copy,
  managed_root,
  original_installation,
} from './bundled.ts';
import { private_npm, remove_dead_npm_runs } from './npm_tool.ts';
import { spawnSync } from 'node:child_process';
import type { AccountInstall } from '../../drivers/core/account_install.ts';
import { BackendCommands } from './commands.ts';
import { version_is_newer } from './logic/versions.ts';
import { cli_search_folders } from './cli_locations.ts';
import { driver_environment } from '../../drivers/core/environment.ts';
import { home_path } from '../../drivers/core/paths.ts';
import type { OwnedOneShotChildren } from '../../lifecycle/contracts.ts';
import { accessSync, constants, mkdirSync, realpathSync, statSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, resolve, delimiter } from 'node:path';
import type { BackendProbeEnvironment, CommandOutcome, ProbeCommandOptions } from './contracts.ts';
import { testModeFromEnvironment } from '../../core/config.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
export function backend_io_is_test(): boolean {
  return (
    testModeFromEnvironment() ||
    process.env.VITEST === 'true' ||
    process.env.PYTEST_CURRENT_TEST !== undefined
  );
}
function require_production_io(): void {
  if (backend_io_is_test()) {
    throw new Error('Production backend I/O is unavailable in tests. Inject recording adapters.');
  }
}
export const expand = (value: string, environment: Readonly<NodeJS.ProcessEnv> = process.env) => {
  const home = environment.HOME ?? homedir();
  return value === '~' ? home : value.startsWith('~/') ? join(home, value.slice(2)) : value;
};
export function executable_override(
  executable: DriverManifest['executable'],
  environment: Readonly<NodeJS.ProcessEnv>,
  expand_path: (path: string) => string,
): string | undefined {
  if (executable.override_environment_name === undefined) return undefined;
  const override = environment[executable.override_environment_name];
  if (override === undefined) return undefined;
  const app_root = environment.REGULAR_STAFF_APP_ROOT;
  const ignored =
    app_root === undefined || executable.ignored_override_path === undefined
      ? null
      : (app_root === '' ? '' : app_root.replace(/\/$/, '') + '/') +
        executable.ignored_override_path;
  const expanded = expand_path(override);
  // The name alone means the program that a lookup finds.
  if (expanded === ignored || expanded === executable.name) return undefined;
  // Releases carried agents before. A setting that names a copy which left with its release means
  // the copy that the update kept in the account.
  return is_release_copy(expanded) && !file(expanded) ? undefined : expanded;
}
/** The built-in driver whose executable has that name. */
function built_in_of(name: string) {
  return BUILT_IN_MANIFESTS.find((driver) => driver.manifest.executable.name === name);
}
function file(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
function file_owner(path: string): number | null {
  try {
    return statSync(path).uid;
  } catch {
    return null;
  }
}
function executable_file(path: string): boolean {
  try {
    if (!file(path)) return false;
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}
/** The version in the package.json of the npm package that holds the file. */
function npm_version(real: string): string | null {
  const root = /^.*\/node_modules\/(?:@[^/]+\/)?[^/]+(?=\/)/.exec(real)?.[0];
  if (root === undefined) return null;
  try {
    const version = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8')).version;
    return typeof version === 'string' ? version : null;
  } catch {
    return null;
  }
}
// Follow the managed link only in place of its original package. A different native tool
// on PATH still wins, and so does the original after a person updates it past the copy.
// Return a release path so later link swaps cannot redirect a launch.
export function selected_executable(
  name: string,
  path: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): string {
  if (name.includes('/')) return path;
  const local = join(environment.HOME ?? homedir(), '.local');
  const current = join(managed_root(local, name), 'current');
  if (!executable_file(join(current, 'bin', name))) return path;
  try {
    const prefix = realpathSync(current);
    if (
      readFileSync(join(prefix, 'source'), 'utf8') !==
      original_installation(path, realpathSync(path))
    )
      return path;
    const copy = join(prefix, 'bin', name);
    const [own, copied] = [npm_version(realpathSync(path)), npm_version(realpathSync(copy))];
    if (own !== null && copied !== null && version_is_newer(own, copied)) return path;
    return copy;
  } catch {
    return path;
  }
}
/** Verdicts by executable file, so one file answers once until it changes. */
const right_programs = new Map<string, boolean>();
/**
 * Whether the file is the agent and not another program with its name (`program_check`). The
 * lookup is synchronous, so this waits for the answer. Only a driver with a check pays for it.
 */
function is_right_program(
  name: string,
  path: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): boolean {
  const check = built_in_of(name)?.manifest.program_check;
  if (check === undefined) return true;
  let key: string;
  try {
    const real = realpathSync(path);
    const file = statSync(real);
    key = JSON.stringify([real, file.ino, file.size, file.mtimeMs]);
  } catch {
    return false;
  }
  const known = right_programs.get(key);
  if (known !== undefined) return known;
  const answer = spawnSync(path, check.arguments, {
    cwd: '/',
    // Away from the person's settings, as a program we do not know yet can read or write them.
    env: { HOME: '/nonexistent', PATH: environment.PATH },
    stdio: ['ignore', 'pipe', 'ignore'],
    encoding: 'utf8',
    timeout: 5000,
    killSignal: 'SIGKILL',
  });
  // A program that did not answer in time can answer later. Keep only an answer.
  if (answer.error !== undefined) return false;
  const right = answer.status === 0 && check.pattern.test(answer.stdout);
  right_programs.set(key, right);
  return right;
}
/** The engine's copy, if it came from one of these origins. */
function account_copy(
  name: string,
  environment: Readonly<NodeJS.ProcessEnv>,
  origins: readonly string[],
): string | null {
  const current = join(
    managed_root(join(environment.HOME ?? homedir(), '.local'), name),
    'current',
  );
  try {
    const prefix = realpathSync(current);
    // A copy made in place of the person's own tool goes when that tool goes. One made in place
    // of a release's copy stays: the release can stop carrying it.
    if (!origins.includes(readFileSync(join(prefix, 'source'), 'utf8'))) return null;
    const path = join(prefix, 'bin', name);
    return executable_file(path) ? path : null;
  } catch {
    return null;
  }
}
/** Whether the account has a copy that a lookup finds without the tool that it replaced. */
export function has_account_copy(
  name: string,
  environment: Readonly<NodeJS.ProcessEnv>,
  origins: readonly string[] = [FIRST_INSTALL, RELEASE_COPY],
): boolean {
  return account_copy(name, environment, origins) !== null;
}
/**
 * The command on PATH. When PATH misses it, the copy kept from a release that carried the agent:
 * that release's folder was last on PATH. Then the owner's own Node tool folders (see
 * `cli_locations.ts`), then the one place the vendor's installer uses, and in both only a file
 * the running account owns. The engine's own install comes last, so it never wins over another.
 */
export function backend_executable_path(
  name: string,
  environment: Readonly<NodeJS.ProcessEnv>,
): string | null {
  const choices = name.includes('/')
    ? [expand(name, environment)]
    : (environment.PATH ?? '').split(delimiter).map((directory) => join(directory || '.', name));
  for (const path of choices) {
    if (!executable_file(path) || !is_right_program(name, path, environment)) continue;
    return selected_executable(name, isAbsolute(path) ? path : resolve(path), environment);
  }
  if (name.includes('/')) return null;
  const kept = account_copy(name, environment, [RELEASE_COPY]);
  if (kept !== null) return kept;
  const uid = process.geteuid?.();
  const home = environment.HOME ?? homedir();
  const vendor_path = built_in_of(name)?.manifest.account_install?.vendor_path;
  for (const path of [
    ...cli_search_folders(home).map((folder) => join(folder, name)),
    ...(vendor_path === undefined ? [] : [join(home, vendor_path)]),
  ])
    if (
      executable_file(path) &&
      file_owner(path) === uid &&
      is_right_program(name, path, environment)
    )
      return selected_executable(name, path, environment);
  return account_copy(name, environment, [FIRST_INSTALL]);
}
/** The program in use: the one that the person's own setting names, or else the one that is found. */
export function executable_in_use(
  executable: DriverManifest['executable'],
  environment: Readonly<NodeJS.ProcessEnv>,
): string | null {
  const override = executable_override(executable, environment, (path) =>
    expand(path, environment),
  );
  return override === undefined
    ? backend_executable_path(executable.name, environment)
    : selected_executable(executable.name, override, environment);
}
export class SubprocessBackendProbeEnvironment implements BackendProbeEnvironment {
  private readonly commands: BackendCommands;
  private readonly environment: Readonly<NodeJS.ProcessEnv>;
  private readonly on_path: (name: string) => string | null;
  async shutdown(): Promise<void> {
    await this.commands.shutdown();
  }
  async end(): Promise<void> {
    await this.commands.end();
  }
  constructor(
    children: OwnedOneShotChildren,
    environment: Readonly<NodeJS.ProcessEnv> = process.env,
    executable_path?: (name: string) => string | null,
  ) {
    require_production_io();
    this.commands = new BackendCommands(children);
    this.environment = { ...environment };
    this.on_path = executable_path ?? ((name) => backend_executable_path(name, this.environment));
  }
  executable_path(name: string): string | null {
    require_production_io();
    const override = this.override(name);
    if (override !== undefined)
      return this.override_is_right(name, override)
        ? selected_executable(name, override, this.environment)
        : null;
    return this.on_path(name);
  }
  private override(name: string): string | undefined {
    const executable = built_in_of(name)?.manifest.executable;
    return executable === undefined
      ? undefined
      : executable_override(executable, this.environment, (value) =>
          expand(value, this.environment),
        );
  }
  private override_is_right(name: string, path: string): boolean {
    return file(path) && is_right_program(name, path, this.environment);
  }
  broken_override(name: string): string | null {
    require_production_io();
    const override = this.override(name);
    return override === undefined || this.override_is_right(name, override)
      ? null
      : (built_in_of(name)?.manifest.executable.override_environment_name ?? null);
  }
  async npm_command(options: {
    readonly private: boolean;
    readonly signal?: AbortSignal;
  }): Promise<readonly string[]> {
    require_production_io();
    const npm = options.private ? null : this.on_path('npm');
    return npm === null ? private_npm(this.user_local_npm_prefix(), options.signal) : [npm];
  }
  /** What a killed install left, for every agent. Its next install would also remove it. */
  async remove_install_leftovers(): Promise<void> {
    require_production_io();
    const local = this.user_local_npm_prefix();
    const agents = managed_root(local, '');
    for (const name of await readdir(agents).catch(() => []))
      await remove_dead_runs(join(agents, name));
    await remove_dead_npm_runs(local);
  }
  real_path(path: string): string {
    require_production_io();
    try {
      return realpathSync(path);
    } catch {
      return resolve(path);
    }
  }
  modified_time_ms(path: string): number | null {
    require_production_io();
    try {
      return statSync(path).mtimeMs;
    } catch {
      return null;
    }
  }
  user_local_npm_prefix(): string {
    return join(this.environment.HOME ?? homedir(), '.local');
  }
  prefix_is_owned_and_writable(prefix: string): boolean {
    require_production_io();
    const uid = process.geteuid?.();
    if (uid === undefined) return false;
    try {
      for (const path of [prefix, join(prefix, 'lib'), join(prefix, 'lib', 'node_modules')]) {
        const info = statSync(path);
        if (!info.isDirectory() || info.uid !== uid) return false;
        accessSync(path, constants.W_OK | constants.X_OK);
      }
      return true;
    } catch {
      return false;
    }
  }
  site_updater(path: string) {
    try {
      const config = machine_configuration('backend-updates.json');
      if (is_record(config)) return local_command(config[path]);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn(
          'Check the owner, permissions and contents of /etc/regular-staff/backend-updates.json.',
        );
    }
    return undefined;
  }
  install_bundled(
    name: string,
    source: AccountInstall,
    previous: Pick<import('./contracts.ts').BackendSnapshot, 'executable_path' | 'version'> | null,
    options: ProbeCommandOptions,
  ) {
    const driver = built_in_of(name);
    // Codex does not start while the folder its home setting names is missing.
    const home = driver?.manifest.home;
    if (previous === null && home !== undefined)
      mkdirSync(
        home_path(home, this.environment, this.environment.HOME ?? homedir(), {
          unset: '||',
          expand_configured: true,
        }),
        { recursive: true, mode: 0o700 },
      );
    return install_bundled(this, name, source, previous, options, driver);
  }
  async run(argv: readonly string[], options: ProbeCommandOptions): Promise<CommandOutcome> {
    require_production_io();
    const release = retain_release(argv[0] ?? '');
    try {
      return await this.commands.run(
        argv,
        {
          timeout_seconds: options.timeout_seconds,
          signal: options.signal,
          environment_overrides: options.environment_overrides,
        },
        driver_environment(this.environment, options.home),
      );
    } finally {
      release();
    }
  }
  async latest_released_version(
    package_name: string,
    options: { timeout_seconds: number; signal?: AbortSignal },
  ): Promise<string | null> {
    require_production_io();
    try {
      const response = await fetch(`https://registry.npmjs.org/${package_name}/latest`, {
        redirect: 'manual',
        signal: options.signal
          ? AbortSignal.any([options.signal, AbortSignal.timeout(options.timeout_seconds * 1000)])
          : AbortSignal.timeout(options.timeout_seconds * 1000),
      });
      if (!response.ok) {
        console.warn(
          `backend snapshot: ${package_name} latest version answered HTTP ${response.status}`,
        );
        return null;
      }
      const value: unknown = await response.json();
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
      const version = (value as Record<string, unknown>).version;
      return typeof version === 'string' && version ? version : null;
    } catch (error) {
      options.signal?.throwIfAborted();
      console.warn(`backend snapshot: ${package_name} latest version could not be fetched`, error);
      return null;
    }
  }
}
