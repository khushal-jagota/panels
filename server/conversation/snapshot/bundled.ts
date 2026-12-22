/** A release is immutable. Each upgrade gets its own npm prefix in the machine account. */
import { prune_releases } from './releases.ts';
import { join, basename } from 'node:path';
import { mkdir, mkdtemp, rename, rm, symlink, writeFile, readFile } from 'node:fs/promises';
import { local_action, type BackendUpdateAdvisory } from './contracts.ts';
import type {
  BackendProbeEnvironment,
  CommandOutcome,
  ProbeCommandOptions,
  BackendSnapshot,
} from './contracts.ts';
import { parse_version } from './logic/versions.ts';
import { VERSION_PROBE_TIMEOUT_SECONDS } from './configuration.ts';

export function original_installation(path: string, real: string) {
  // A sealed release moves with each Panels upgrade. Other installations are path-specific.
  return path.includes('/agent_backends/node_modules/') ? 'bundled' : JSON.stringify([path, real]);
}
export function managed_root(local: string, name: string) {
  return join(local, 'share/panels/backends', name);
}
export function managed_advisory(pkg: string): BackendUpdateAdvisory {
  return {
    [local_action]: { pkg },
    install_method: 'npm_global',
    update_command: ['npm', 'install', '--global', '--prefix', '<new release>', pkg + '@latest'],
    latest_version: null,
    update_available: false,
    detail: 'Update a separate copy in this machine’s account.',
  };
}

export async function install_bundled(
  environment: BackendProbeEnvironment,
  name: string,
  pkg: string,
  previous: Pick<BackendSnapshot, 'executable_path' | 'version'>,
  options: ProbeCommandOptions,
): Promise<CommandOutcome> {
  const root = managed_root(environment.user_local_npm_prefix(), name);
  const path = previous.executable_path;
  if (!path) throw new Error('The previous installation disappeared.');
  const managed = path.startsWith(root + '/');
  const origin = managed
    ? await readFile(join(path, '../../source'), 'utf8')
    : original_installation(path, environment.real_path(path));
  await mkdir(root, { recursive: true, mode: 0o700 });
  const prefix = await mkdtemp(join(root, 'release-'));
  const link = join(root, '.' + basename(prefix));
  let published = false;
  try {
    const result = await environment.run(
      [
        environment.executable_path('npm') ?? 'npm',
        'install',
        '--global',
        '--prefix',
        prefix,
        pkg + '@latest',
      ],
      options,
    );
    if (result.exit_code !== 0) return result;
    const verified = await environment.run([join(prefix, 'bin', name), '--version'], {
      ...options,
      timeout_seconds: VERSION_PROBE_TIMEOUT_SECONDS,
    });
    const version = parse_version(verified.standard_output + verified.standard_error);
    if (verified.exit_code !== 0 || !version)
      return {
        exit_code: -1,
        standard_output: '',
        standard_error: 'The new installation did not report its version.',
      };
    if (managed && previous.version === version) return result;
    await writeFile(join(prefix, 'source'), origin);
    options.signal?.throwIfAborted();
    await symlink(basename(prefix), link);
    await rename(link, join(root, 'current'));
    published = true;
    return result;
  } finally {
    if (!published) {
      await rm(link, { force: true });
      await rm(prefix, { recursive: true, force: true });
    }
    if (published || managed)
      await prune_releases(root).catch(() =>
        console.warn('Could not check previous backend releases.'),
      );
  }
}
