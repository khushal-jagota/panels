import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  unlink,
  writeFile,
} from 'node:fs/promises';
import { basename, dirname, join, relative } from 'node:path';
import { randomUUID } from 'node:crypto';
import type {
  AppBuildOptions,
  AppManifest,
  ReleaseBuildDependencies,
  ReleaseExecution,
} from './contracts.ts';
import { AppValidationError } from './contracts.ts';
import {
  APP_FORMAT,
  BUNDLED_NODE_PATH,
  NEVER_LOADED_PACKAGE_FILE,
  PRODUCTION_PACKAGE_EXCLUDED_PATHS,
  unused_in_packages,
} from './configuration.ts';
import {
  digest_app_artifact,
  app_tree_paths,
  digest_app_source,
  validate_app_manifest,
  validate_app_sha,
  validate_app_tree,
} from './identity.ts';
import { complete_node_runtime } from './native_inventory.ts';
import { complete_mac_home_runtime } from './mac_home_native.ts';
import { add_mac_start_program } from './mac_start_program.ts';
import { validate_public_cli_entrypoint, write_app_entrypoints } from './entrypoints.ts';
import {
  assert_release_execution,
  ReleaseCommandTimedOut,
  run_release_command,
} from './process.ts';
import { PROBE_HOME_DIRECTORIES, probe_environment } from './admission_process.ts';
import { extract_git_export, remove_owned_tree } from './archive.ts';
import { require_generated_schema_frontier } from './migrations.ts';
import { resolved_path, expand_path } from '../paths.ts';
import { exists, is_symlink } from '../backup/evidence.ts';
import { timed_step } from './step_times.ts';
import { BUILT_IN_MANIFESTS } from '../../drivers/built_in_manifests.ts';

const BUILD_PATH = dirname(process.execPath) + ':/usr/local/bin:/usr/bin:/bin';
function git_environment(object_directory?: string, home?: string): NodeJS.ProcessEnv {
  return {
    PATH: BUILD_PATH,
    LANG: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_NO_REPLACE_OBJECTS: '1',
    ...(home ? { HOME: home, XDG_CONFIG_HOME: join(home, 'config') } : {}),
    ...(object_directory ? { GIT_OBJECT_DIRECTORY: object_directory } : {}),
  };
}
async function git_output(
  source: string,
  execution: ReleaseExecution,
  ...args: string[]
): Promise<string> {
  try {
    return (
      await run_release_command(
        ['git', '-c', 'core.attributesFile=/dev/null', '-C', source, ...args],
        { timeout_seconds: null, environment: git_environment() },
        execution,
      )
    ).stdout.trim();
  } catch (error) {
    assert_release_execution(execution);
    if (error instanceof AppValidationError || (error instanceof Error && 'code' in error))
      throw new AppValidationError('source checkout is not a usable Git checkout');
    throw error;
  }
}
const PRUNED_PATHS = BUILT_IN_MANIFESTS.flatMap(
  ({ manifest }) => manifest.install?.pruned_paths ?? [],
);
/** npm skips an optional package that is for another system. */
async function without_pruned_packages<T>(root: string, install: () => Promise<T>): Promise<T> {
  const path = join(root, 'server/package-lock.json'),
    committed = await readFile(path),
    lock = JSON.parse(committed.toString('utf8')) as {
      packages: Record<string, { os?: string[] }>;
    };
  for (const pruned of PRUNED_PATHS) {
    const locked = lock.packages[relative('server', pruned)];
    if (locked) locked.os = ['none'];
  }
  await writeFile(path, JSON.stringify(lock));
  try {
    return await install();
  } finally {
    await writeFile(path, committed);
  }
}
async function install_app_dependencies(
  root: string,
  home: string,
  execution: ReleaseExecution,
): Promise<void> {
  for (const name of [
    '',
    'config',
    'cache',
    ...PROBE_HOME_DIRECTORIES,
    'data',
    'logs',
    'backups',
    'app',
    'workspace',
    'scratch',
  ]) {
    assert_release_execution(execution);
    await mkdir(join(home, name), { recursive: true });
  }
  assert_release_execution(execution);
  await writeFile(join(home, 'config.yaml'), '{}\n');
  await writeFile(join(home, '.npmrc'), '', { flag: 'wx', mode: 0o600 });
  const environment = {
    ...probe_environment(home),
    PATH: BUILD_PATH,
    NPM_CONFIG_USERCONFIG: join(home, '.npmrc'),
    NPM_CONFIG_CACHE: join(home, 'cache/npm'),
  };
  const run = async (package_name: string, argv: readonly string[]) => {
    assert_release_execution(execution);
    const directory = join(root, package_name, 'etc'),
      globalconfig = join(directory, 'npmrc');
    const created = await mkdir(directory, { recursive: true, mode: 0o700 });
    let owned = false;
    try {
      await writeFile(globalconfig, '', { flag: 'wx', mode: 0o600 });
      owned = true;
      return await run_release_command(
        [argv[0]!, '--ignore-scripts=false', ...argv.slice(1)],
        {
          timeout_seconds: null,
          environment: { ...environment, NPM_CONFIG_GLOBALCONFIG: globalconfig },
          cwd: root,
        },
        execution,
      );
    } catch (error) {
      if (error instanceof AppValidationError && !(error instanceof ReleaseCommandTimedOut))
        throw new AppValidationError(`${package_name}: ${error.message}`, { cause: error });
      throw error;
    } finally {
      if (owned) await unlink(globalconfig);
      if (created !== undefined) await rmdir(directory);
    }
  };
  // Both end before an error goes on, because the cleanup must not delete a folder that npm still fills.
  const failures: unknown[] = [];
  const keep_failure = (error: unknown) => void failures.push(error);
  await Promise.all([
    timed_step('server packages', () =>
      without_pruned_packages(root, () =>
        run('server', ['npm', 'ci', '--omit=dev', '--prefix', join(root, 'server')]),
      ),
    ).catch(keep_failure),
    timed_step('web packages', async () => {
      if (await exists(join(root, 'web/package-lock.json')))
        await run('web', ['npm', 'ci', '--prefix', join(root, 'web')]);
    }).catch(keep_failure),
  ]);
  if (failures.length) throw failures[0];
  // The web app uses code of the server, so its build waits for the server packages.
  await timed_step('web app', async () => {
    if (await exists(join(root, 'web/package.json')))
      await run('web', ['npm', 'run', 'build', '--prefix', join(root, 'web')]);
  });
  for (const name of PRODUCTION_PACKAGE_EXCLUDED_PATHS) {
    assert_release_execution(execution);
    await rm(join(root, 'server/node_modules', name), { recursive: true, force: true });
  }
  await timed_step('remove unused files', () =>
    remove_never_loaded_files(join(root, 'server/node_modules'), execution),
  );
  for (const name of ['web/node_modules', ...PRUNED_PATHS]) {
    const unused_dependency = join(root, name);
    if (await exists(unused_dependency)) {
      let removed_bytes = 0;
      for (const path of await app_tree_paths(unused_dependency)) {
        assert_release_execution(execution);
        const info = await lstat(path);
        if (info.isFile()) removed_bytes += info.size;
      }
      await remove_owned_tree(unused_dependency);
      console.error(`Unused dependency removed before sealing: ${name}: ${removed_bytes} bytes`);
    }
  }
}
/** Each file of a package is copied, hashed and flushed many times in a build and an update. */
async function remove_never_loaded_files(root: string, execution: ReleaseExecution): Promise<void> {
  for (const path of (await app_tree_paths(root)).reverse()) {
    assert_release_execution(execution);
    const info = await lstat(path);
    if (info.isDirectory()) {
      if (!(await readdir(path)).length) await rmdir(path);
    } else if (info.isFile() && NEVER_LOADED_PACKAGE_FILE.test(path)) await unlink(path);
  }
}
async function remove_unused_source(root: string): Promise<void> {
  for (const path of await app_tree_paths(root))
    if (unused_in_packages(relative(root, path))) await rm(path, { recursive: true, force: true });
}
async function fail_after_cleanup(failure: unknown, paths: readonly string[]): Promise<never> {
  const errors: unknown[] = [];
  for (const path of paths) {
    try {
      await remove_owned_tree(path);
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length)
    throw new AggregateError(
      [failure, ...errors],
      `app build cleanup failed; owned paths: ${paths.join(', ')}`,
      { cause: failure },
    );
  throw failure;
}
interface CheckedSource {
  readonly source: string;
  readonly requested: string;
}
export async function checked_source(
  source_root: string,
  requested_sha: string,
  execution: ReleaseExecution,
): Promise<CheckedSource> {
  const source = await resolved_path(expand_path(source_root));
  const requested = validate_app_sha(requested_sha, 'requested SHA');
  const actual = validate_app_sha(
    await git_output(source, execution, 'rev-parse', 'HEAD'),
    'checkout HEAD',
  );
  if (actual !== requested)
    throw new AppValidationError('checkout HEAD does not match requested SHA');
  return { source, requested };
}
/** The one source of files for every package, on Linux and on the Mac. Returns the source digest. */
export async function export_app(
  { source, requested }: CheckedSource,
  payload: string,
  install_dependencies: boolean,
  execution: ReleaseExecution,
): Promise<string> {
  assert_release_execution(execution);
  const workspace = await mkdtemp(payload + '-work-');
  const archive = join(workspace, 'source.tar'),
    git_directory = join(workspace, 'git');
  let own_payload = false,
    source_digest: string;
  try {
    const object_directory = await git_output(
      source,
      execution,
      'rev-parse',
      '--path-format=absolute',
      '--git-path',
      'objects',
    );
    await run_release_command(
      ['git', 'init', '--bare', '--template=', git_directory],
      { timeout_seconds: null, environment: git_environment(undefined, workspace) },
      execution,
    );
    await run_release_command(
      [
        'git',
        '-c',
        'core.attributesFile=/dev/null',
        '--git-dir=' + git_directory,
        'archive',
        '--format=tar',
        `--output=${archive}`,
        requested,
      ],
      { timeout_seconds: null, environment: git_environment(object_directory, workspace) },
      execution,
    );
    await timed_step('unpack', () => extract_git_export(archive, payload, execution));
    own_payload = true;
    await validate_app_tree(payload);
    source_digest = await digest_app_source(payload);
    if (install_dependencies) {
      await require_generated_schema_frontier(payload);
      await remove_unused_source(payload);
      await install_app_dependencies(payload, join(workspace, 'npm-home'), execution);
    }
    assert_release_execution(execution);
  } catch (error) {
    return fail_after_cleanup(error, own_payload ? [workspace, payload] : [workspace]);
  }
  try {
    await remove_owned_tree(workspace);
  } catch (error) {
    return fail_after_cleanup(error, [payload]);
  }
  return source_digest;
}
// Only new packages need the pin. An older installation must still pass admission on rollback.
export async function check_packaged_node(root: string, execution: ReleaseExecution) {
  const expected = (
    await readFile(new URL('../../../.node-version', import.meta.url), 'utf8')
  ).trim();
  const result = await run_release_command(
    [join(root, BUNDLED_NODE_PATH), '--version'],
    { timeout_seconds: 30, environment: {} },
    execution,
  );
  const actual = result.stdout.trim();
  if (actual !== 'v' + expected)
    throw new AppValidationError(`The package needs Node v${expected} but contains ${actual}`);
}

export async function build_exported_app(
  source_root: string,
  options: AppBuildOptions,
  dependencies: ReleaseBuildDependencies,
  execution: ReleaseExecution,
): Promise<AppManifest> {
  assert_release_execution(execution);
  const checked = await checked_source(source_root, options.requested_sha, execution),
    { requested } = checked;
  const candidate_input = expand_path(options.candidate_app);
  const symlink_input =
    candidate_input.replace(/\/+$/, '') ||
    (candidate_input.startsWith('/') ? '/' : candidate_input);
  if (await is_symlink(symlink_input))
    throw new AppValidationError('candidate app must not be a symlink');
  const destination = await resolved_path(candidate_input);
  if (await exists(destination)) {
    const manifest = await validate_app_manifest(join(destination, 'manifest.json'), {
      expected_sha: requested,
      require_runtime: options.install_dependencies,
    });
    await validate_public_cli_entrypoint(destination, dependencies.public_cli_entrypoint);
    if (options.install_dependencies) await check_packaged_node(destination, execution);
    assert_release_execution(execution);
    return manifest;
  }
  assert_release_execution(execution);
  await mkdir(dirname(destination), { recursive: true });
  assert_release_execution(execution);
  const payload = join(dirname(destination), `.${basename(destination)}-payload-${randomUUID()}`);
  const source_digest = await export_app(checked, payload, options.install_dependencies, execution);
  let manifest: AppManifest;
  try {
    let runtime_contract: AppManifest['runtime_contract'] = null;
    if (options.install_dependencies) {
      if (options.target.system === 'darwin') await add_mac_start_program(payload, execution);
      runtime_contract = await timed_step('native files', () =>
        options.target.system === 'darwin'
          ? complete_mac_home_runtime(payload, execution)
          : complete_node_runtime(payload, execution, options.target),
      );
      await check_packaged_node(payload, execution);
    }
    assert_release_execution(execution);
    await write_app_entrypoints(payload, requested, dependencies, execution);
    manifest = {
      app_sha: requested,
      source_digest,
      artifact_digest: await digest_app_artifact(payload),
      runtime_contract,
    };
    assert_release_execution(execution);
    await writeFile(
      join(payload, 'manifest.json'),
      JSON.stringify({ format: APP_FORMAT, ...manifest }, null, 2) + '\n',
    );
    assert_release_execution(execution);
    await chmod(payload, 0o755);
    // Validate before publication. The final path is never a partially built application.
    await validate_app_manifest(join(payload, 'manifest.json'), {
      expected_sha: requested,
      require_runtime: options.install_dependencies,
    });
  } catch (error) {
    return fail_after_cleanup(error, [payload]);
  }
  try {
    assert_release_execution(execution);
    await rename(payload, destination);
  } catch (error) {
    return fail_after_cleanup(error, [payload]);
  }
  return manifest;
}
