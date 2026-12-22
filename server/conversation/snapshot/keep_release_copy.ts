/**
 * Older releases carried agents. Before a release without them takes over, each one that is in use
 * moves to the machine account as a copy of its own, from the files that are on the disk already.
 */
import {
  constants,
  copyFile,
  link,
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  statfs,
  symlink,
} from 'node:fs/promises';
import { accessSync, existsSync } from 'node:fs';
import { delimiter, dirname, join, relative } from 'node:path';
import { RELEASE_AGENTS } from '../../environments/release/agents.ts';
import { is_record } from '../../core/records.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';
import type { DriverManifest } from '../../drivers/core/manifest.ts';
import { add_copy, done, is_release_copy } from './bundled.ts';
import { AccountInstallStopped, DISK_FULL } from './checked_download.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS } from './configuration.ts';
import type { BackendProbeEnvironment, ProbeCommandOptions } from './contracts.ts';
import {
  backend_executable_path,
  executable_override,
  expand,
  has_account_copy,
  selected_executable,
} from './environment.ts';
import { parse_version } from './logic/versions.ts';

/** Free space that stays when the files cannot be linked and are copied. */
const COPY_RESERVE_BYTES = 256 * 1024 * 1024;

async function exists(path: string): Promise<boolean> {
  return lstat(path).then(
    () => true,
    () => false,
  );
}
/** The package and every installed package that it needs, by name. */
async function needed_packages(modules: string, name: string): Promise<string[]> {
  const found = [name];
  for (const next of found) {
    const declared: unknown = JSON.parse(
      await readFile(join(modules, next, 'package.json'), 'utf8'),
    );
    if (!is_record(declared)) continue;
    for (const group of [declared.dependencies, declared.optionalDependencies])
      for (const needed of is_record(group) ? Object.keys(group) : [])
        // npm leaves out the packages of other systems.
        if (!found.includes(needed) && (await exists(join(modules, needed)))) found.push(needed);
  }
  return found;
}
type AddFile = (from: string, to: string) => Promise<void>;
async function add_tree(from: string, to: string, add_file: AddFile, signal?: AbortSignal) {
  signal?.throwIfAborted();
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const [source, target] = [join(from, entry.name), join(to, entry.name)];
    if (entry.isDirectory()) await add_tree(source, target, add_file, signal);
    else if (entry.isSymbolicLink()) await symlink(await readlink(source), target);
    else await add_file(source, target);
  }
}
async function tree_bytes(folder: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(folder, { withFileTypes: true })) {
    const path = join(folder, entry.name);
    if (entry.isDirectory()) bytes += await tree_bytes(path);
    else if (entry.isFile()) bytes += (await lstat(path)).size;
  }
  return bytes;
}
/** Another disk, a file of another account, or a file system without links. */
async function can_link(file: string, prefix: string): Promise<boolean> {
  const trial = join(prefix, '.link');
  try {
    await link(file, trial);
  } catch {
    return false;
  }
  await rm(trial);
  return true;
}

/** Makes the release's agent at `path` the account's current copy. No download. */
export async function keep_release_copy(
  environment: BackendProbeEnvironment,
  name: string,
  path: string,
  options: ProbeCommandOptions,
): Promise<void> {
  const end = path.lastIndexOf(`/${RELEASE_AGENTS}/`) + 1 + RELEASE_AGENTS.length;
  const modules = await realpath(path.slice(0, end));
  const program = relative(modules, await realpath(path));
  const package_name = program
    .split('/')
    .slice(0, program.startsWith('@') ? 2 : 1)
    .join('/');
  await add_copy(
    environment,
    name,
    async (prefix, { signal }) => {
      const packages = await needed_packages(modules, package_name);
      const linked = await can_link(join(modules, package_name, 'package.json'), prefix);
      if (!linked) {
        let bytes = COPY_RESERVE_BYTES;
        for (const each of packages) bytes += await tree_bytes(join(modules, each));
        const disk = await statfs(prefix);
        if (disk.bavail * disk.bsize < bytes) throw new AccountInstallStopped(DISK_FULL);
      }
      const add_file: AddFile = linked
        ? link
        : (from, to) => copyFile(from, to, constants.COPYFILE_FICLONE);
      const kept = join(prefix, 'lib/node_modules');
      for (const each of packages) {
        await mkdir(dirname(join(kept, each)), { recursive: true });
        await add_tree(join(modules, each), join(kept, each), add_file, signal);
      }
      await mkdir(join(prefix, 'bin'));
      await symlink(join('../lib/node_modules', program), join(prefix, 'bin', name));
      return done;
    },
    { executable_path: path, version: null },
    options,
  );
}

function in_use(
  { executable }: DriverManifest,
  environment: Readonly<NodeJS.ProcessEnv>,
): string | null {
  const override = executable_override(executable, environment, (path) =>
    expand(path, environment),
  );
  return override === undefined
    ? backend_executable_path(executable.name, environment)
    : selected_executable(executable.name, override, environment);
}
/** Only an answer proves it. A program that does not answer in time can work later. */
async function does_not_start(
  environment: BackendProbeEnvironment,
  path: string,
  signal: AbortSignal,
): Promise<boolean> {
  const answer = await environment.run([path, '--version'], {
    timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
    signal,
  });
  if (answer.exit_code === -1) return false;
  return answer.exit_code !== 0 || !parse_version(answer.standard_output + answer.standard_error);
}
function is_program(path: string): boolean {
  try {
    accessSync(path, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const path_folders = (environment: Readonly<NodeJS.ProcessEnv>) =>
  (environment.PATH ?? '').split(delimiter).filter((folder) => folder !== '');
export function carried_agent_folders(environment: Readonly<NodeJS.ProcessEnv>): string[] {
  return path_folders(environment).filter((folder) => folder.endsWith(`/${RELEASE_AGENTS}/.bin`));
}
/**
 * Keeps each agent that the previous version runs from its own release. An error means that one
 * could not be kept, so the previous version must continue. A later update finds nothing to do,
 * because the release before it carries no agent.
 */
export async function keep_release_agents(options: {
  /** How the previous version looks up an agent. */
  readonly previous_environment: Readonly<NodeJS.ProcessEnv>;
  /** Runs commands with that environment. */
  readonly commands: BackendProbeEnvironment;
  readonly signal: AbortSignal;
}): Promise<void> {
  const { previous_environment: previous, commands, signal } = options;
  const carried = carried_agent_folders(previous);
  for (const { manifest } of BUILT_IN_MANIFESTS) {
    const { name } = manifest.executable;
    if (!carried.some((folder) => existsSync(join(folder, name)))) continue;
    if (has_account_copy(name, previous)) continue;
    for (const folder of path_folders(previous)) {
      const path = join(folder, name);
      if ((await exists(path)) && !is_program(path))
        console.warn(`${path} does not lead to a program. It stays as it is and is not used.`);
    }
    const path = in_use(manifest, previous);
    if (path === null || !is_release_copy(path)) continue;
    try {
      await keep_release_copy(commands, name, path, {
        timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS * 3,
        signal,
      });
      console.info(`Kept ${name} from the previous version in this account.`);
    } catch (cause) {
      if (!signal.aborted && (await does_not_start(commands, path, signal))) {
        console.warn(`${name} of the previous version does not start, so it is not kept.`);
        continue;
      }
      throw new Error(
        `Could not keep ${name} in this account, so the previous version continues. ` +
          (cause instanceof Error ? cause.message : String(cause)),
        { cause },
      );
    }
  }
}
