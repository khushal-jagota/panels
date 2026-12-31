/**
 * Copies of agents in the machine account: a first install, and an upgrade of a tool whose own
 * files must stay as they are. Each copy gets its own folder, and a link names the current one.
 */
import { RELEASE_AGENTS } from '../../environments/release/agents.ts';
import { validate_cli_version } from '../backends/cli_compatibility.ts';
import type { AccountInstall, ScriptAccountInstall } from '../../drivers/core/account_install.ts';
import type { BuiltInDriverFacts } from '../../drivers/built_in_manifests.ts';
import {
  AccountInstallStopped,
  SCRIPT_LIMIT_BYTES,
  download_file,
  install_archive,
} from './checked_download.ts';
import { follow_install } from './install_progress.ts';
import { begin_run, prune_releases, remove_dead_runs } from './releases.ts';
import { join, basename } from 'node:path';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { local_action, type BackendUpdateAdvisory } from './contracts.ts';
import type {
  BackendProbeEnvironment,
  CommandOutcome,
  ProbeCommandOptions,
  BackendSnapshot,
} from './contracts.ts';
import { account_folder } from './account_folder.ts';
import { parse_version } from './logic/versions.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS } from './configuration.ts';

export function is_release_copy(path: string): boolean {
  return path.includes(`/${RELEASE_AGENTS}/`);
}
/** The origin of a copy that replaces the one a release carried. */
export const RELEASE_COPY = 'bundled';
export function original_installation(path: string, real: string) {
  // A sealed release moves with each Regular Staff upgrade. Other installations are path-specific.
  return is_release_copy(path) ? RELEASE_COPY : JSON.stringify([path, real]);
}
/** The origin of a copy that replaces nothing: the machine had no such agent. */
export const FIRST_INSTALL = 'first install';
/** The program that a person starts in a terminal while agents use this copy of it. */
export async function person_program(copy: string): Promise<string | null> {
  try {
    const [path] = JSON.parse(await readFile(join(copy, '../../source'), 'utf8'));
    return typeof path === 'string' && !is_release_copy(path) ? path : null;
  } catch {
    return null;
  }
}
export function managed_root(local: string, name: string) {
  return join(account_folder(local, 'backends'), name);
}
export function managed_advisory(source: AccountInstall): BackendUpdateAdvisory {
  return {
    [local_action]: { source },
    install_method: source.kind === 'npm' ? 'npm_global' : 'native',
    update_command:
      source.kind === 'npm'
        ? ['npm', 'install', '--global', '--prefix', '<new release>', source.package + '@latest']
        : ['Install the current version from', new URL(source_address(source)).host],
    latest_version: null,
    update_available: false,
    detail: 'Update a separate copy in this machine’s account.',
  };
}

function source_address(source: Exclude<AccountInstall, { kind: 'npm' }>): string {
  return source.kind === 'archive' ? source.archive.replace(/\{.*/, '') : source.address;
}
const SCRIPT_RUN =
  '/bin/bash "$0" "$@" >"$0.log" 2>&1 </dev/null; echo $? >"$0.code"; kill -KILL 0';
/** Runs the vendor's script from a whole file, with the new folder as its home. */
async function run_script(
  environment: BackendProbeEnvironment,
  source: ScriptAccountInstall,
  prefix: string,
  options: ProbeCommandOptions,
): Promise<CommandOutcome> {
  const script = join(prefix, 'installer.sh');
  await download_file(source.address, script, 'sha256', SCRIPT_LIMIT_BYTES, options.signal);
  // The script's own curl keeps to HTTPS too.
  await writeFile(join(prefix, '.curlrc'), 'proto = "=https"\nproto-redir = "=https"\n');
  // The output goes to a file, and the shell ends its whole group after the script. So a process
  // that the script leaves cannot hold the install open, and does not stay.
  const outcome = await environment.run(
    ['/bin/sh', '-c', SCRIPT_RUN, script, ...(source.arguments ?? [])],
    {
      timeout_seconds: options.timeout_seconds,
      signal: options.signal,
      environment_overrides: {
        ...source.environment,
        HOME: prefix,
        // No shell of the person's, so no script looks for its settings file.
        SHELL: '/bin/sh',
        PATH: [join(prefix, '.local/bin'), '/usr/local/bin', '/usr/bin', '/bin'].join(':'),
      },
    },
  );
  const read = (name: string) => readFile(`${script}.${name}`, 'utf8').catch(() => '');
  const code = Number.parseInt(await read('code'), 10);
  return Number.isNaN(code)
    ? outcome
    : { exit_code: code, standard_output: await read('log'), standard_error: '' };
}
export const done: CommandOutcome = { exit_code: 0, standard_output: '', standard_error: '' };
/** Fills the new folder, and leaves the command at `bin/<name>`. */
async function fill(
  environment: BackendProbeEnvironment,
  name: string,
  source: AccountInstall,
  prefix: string,
  options: ProbeCommandOptions,
): Promise<CommandOutcome> {
  for (const command of source.needs ?? [])
    if (environment.executable_path(command) === null)
      throw new AccountInstallStopped(`Install ${command} on this machine, then try again.`);
  if (source.kind === 'npm') {
    const cache = join(prefix, '.npm-cache');
    // An older npm of the machine runs the scripts of every dependency. Only the engine's own npm
    // keeps to the one package that is named.
    const npm = (await environment.npm_command?.({
      private: source.runs_own_script === true,
      signal: options.signal,
    })) ?? [environment.executable_path('npm') ?? 'npm'];
    const ended = new AbortController();
    const signal = options.signal ? AbortSignal.any([options.signal, ended.signal]) : ended.signal;
    if (source.tells_progress && options.progress)
      void follow_install(source.package, join(prefix, 'lib'), options.progress, signal);
    const install = environment.run(
      [
        ...npm,
        'install',
        '--global',
        '--prefix',
        prefix,
        '--cache',
        cache,
        // The person's settings can turn every script off. That must not stop the one named here.
        ...(source.runs_own_script
          ? ['--ignore-scripts=false', `--allow-scripts=${source.package}`]
          : ['--ignore-scripts']),
        '--no-audit',
        '--no-fund',
        source.package + '@latest',
      ],
      options,
    );
    const result = await install.finally(() => ended.abort());
    await rm(cache, { recursive: true, force: true });
    return result;
  }
  let result = done;
  let program = source.program;
  if (source.kind === 'archive')
    program = await install_archive(
      source,
      prefix,
      async (path, inside) => {
        // The `tar` of macOS reads ZIP too.
        const unpacked = await environment.run(
          ['/usr/bin/tar', '-xf', path, '-C', prefix, inside],
          options,
        );
        if (unpacked.exit_code !== 0)
          throw new AccountInstallStopped('The download could not be unpacked. Try again.');
      },
      options.signal,
    );
  else result = await run_script(environment, source, prefix, options);
  if (result.exit_code !== 0) return result;
  await mkdir(join(prefix, 'bin'), { recursive: true });
  await symlink(join('..', program), join(prefix, 'bin', name));
  return result;
}

export function install_bundled(
  environment: BackendProbeEnvironment,
  name: string,
  source: AccountInstall,
  previous: Pick<BackendSnapshot, 'executable_path' | 'version'> | null,
  options: ProbeCommandOptions,
  driver?: Pick<BuiltInDriverFacts, 'driver_kind' | 'manifest'>,
): Promise<CommandOutcome> {
  return add_copy(
    environment,
    name,
    (prefix, limits) => fill(environment, name, source, prefix, limits),
    previous,
    options,
    driver,
  );
}
/** Fills a new folder, and makes it the current copy only after its command starts. */
export async function add_copy(
  environment: BackendProbeEnvironment,
  name: string,
  fill_folder: (prefix: string, options: ProbeCommandOptions) => Promise<CommandOutcome>,
  /** Null: the machine has no such agent. */
  previous: Pick<BackendSnapshot, 'executable_path' | 'version'> | null,
  { signal: asked_to_stop, ...limits }: ProbeCommandOptions,
  driver?: Pick<BuiltInDriverFacts, 'driver_kind' | 'manifest'>,
): Promise<CommandOutcome> {
  const root = managed_root(environment.user_local_npm_prefix(), name);
  const path = previous?.executable_path ?? null;
  if (previous !== null && !path) throw new Error('The previous installation disappeared.');
  const managed = path !== null && path.startsWith(root + '/');
  const origin = managed
    ? await readFile(join(path, '../../source'), 'utf8')
    : path === null
      ? FIRST_INSTALL
      : original_installation(path, environment.real_path(path));
  // One limit for the whole run, its downloads included.
  const time_is_up = AbortSignal.timeout(limits.timeout_seconds * 1000);
  const options: ProbeCommandOptions = {
    ...limits,
    signal: asked_to_stop ? AbortSignal.any([asked_to_stop, time_is_up]) : time_is_up,
  };
  await mkdir(root, { recursive: true, mode: 0o700 });
  await remove_dead_runs(root);
  const prefix = await mkdtemp(join(root, 'release-'));
  const end_run = await begin_run(prefix);
  const link = join(root, '.' + basename(prefix));
  let published = false;
  try {
    const result = await fill_folder(prefix, options);
    if (result.exit_code !== 0) return result;
    const verified = await environment.run([join(prefix, 'bin', name), '--version'], {
      ...options,
      timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
    });
    const version = parse_version(verified.standard_output + verified.standard_error);
    if (verified.exit_code !== 0 || !version)
      throw new AccountInstallStopped('The new copy does not start on this machine.');
    if (driver !== undefined) {
      validate_cli_version(
        driver.driver_kind,
        join(prefix, 'bin', name),
        verified.standard_output,
        verified.exit_code,
      );
      const check = driver.manifest.program_check;
      if (check !== undefined) {
        const answer = await environment.run([join(prefix, 'bin', name), ...check.arguments], {
          ...options,
          timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
        });
        if (answer.exit_code !== 0 || !check.pattern.test(answer.standard_output))
          throw new AccountInstallStopped('The new copy is another program with the same name.');
      }
    }
    // A copy that a release carried leaves with that release, so its own copy is always made.
    if (path !== null && !is_release_copy(path) && previous?.version === version) return result;
    await writeFile(join(prefix, 'source'), origin);
    options.signal?.throwIfAborted();
    await symlink(basename(prefix), link);
    await rename(link, join(root, 'current'));
    published = true;
    return result;
  } catch (error) {
    if (time_is_up.aborted && !asked_to_stop?.aborted)
      throw new AccountInstallStopped(
        `It did not finish in ${Math.round(limits.timeout_seconds / 60)} minutes. Check the connection of this machine, then try again.`,
        { cause: error },
      );
    throw error;
  } finally {
    await end_run().catch(() => {});
    if (!published) {
      await rm(link, { force: true });
      // An installer can leave a process that still writes here. The reason of the failure matters
      // more than its files, so the cleanup never replaces it.
      await rm(prefix, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 }).catch(() =>
        console.warn('Could not remove an unfinished agent install.'),
      );
    }
    if (published || managed)
      await prune_releases(root).catch(() =>
        console.warn('Could not check previous backend releases.'),
      );
  }
}
