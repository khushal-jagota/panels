/**
 * Test-only network isolation for local adapter checks.
 *
 * A local adapter check must reach nothing beyond loopback. An environment variable cannot ensure
 * that: Regular Staff strips it from the agent environment, and an agent can route to its hosted provider
 * from its saved login. So this helper denies the network itself. It runs the private fixture, the
 * agent and every descendant inside one bubblewrap sandbox: user, network, pid, ipc and uts
 * namespaces, a loopback-only network, a filesystem whitelist, a minimal explicit environment, and
 * every capability dropped. Bubblewrap is the sandbox the demo already uses (`ops/panels-demo`).
 *
 * The gate in `network_isolation_boundary.ts` verifies the boundary before the fixture or the
 * agent starts and refuses when it does not hold. The pid namespace and `--die-with-parent` reap
 * every descendant when the sandbox ends, so a bounded wait that kills the sandbox leaves nothing
 * behind. This module is test-only. It does not change a production launch path or user traffic.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ChildProcesses, signal_child } from '../../lifecycle/owned_processes.ts';
import {
  type IsolationOutcome,
  type IsolationRequest,
  NetworkBoundaryNotIsolated,
  SUPERVISION_ROOT,
} from './network_isolation_boundary.ts';

const TESTING_DIR = dirname(fileURLToPath(import.meta.url));
const BOOTSTRAP_PATH = `${TESTING_DIR}/network_isolation_bootstrap.ts`;
const BOUNDARY_PATH = `${TESTING_DIR}/network_isolation_boundary.ts`;
/** Where the synthetic agent lives; callers pass it as the payload. */
export const PROBE_PATH = `${TESTING_DIR}/network_isolation_probe.ts`;

/** The exact source files the sandbox runs. Only these are visible, not the rest of this folder. */
const SANDBOX_FILES = [BOOTSTRAP_PATH, BOUNDARY_PATH, PROBE_PATH] as const;

/** Read-only system paths the sandbox needs to run Node and `ip`. Everything else is absent. */
const SYSTEM_PATHS = ['/usr', '/lib', '/lib64', '/bin', '/sbin'] as const;

/**
 * The individual `/etc` files the dynamic loader and `ip` need. The rest of `/etc` — host
 * configuration, credentials, and anything an agent might read — stays absent. Each is bound only
 * where it exists.
 */
const ETC_RUNTIME_FILES = [
  '/etc/ld.so.cache',
  '/etc/ld.so.conf',
  '/etc/ld.so.conf.d',
  '/etc/alternatives',
  '/etc/nsswitch.conf',
  '/etc/passwd',
  '/etc/group',
  '/etc/localtime',
  '/etc/iproute2',
] as const;

/** A disposable home, created fresh inside the tmpfs. The supervision root comes from the gate. */
const SANDBOX_HOME = '/home/agent';

/**
 * Trusted tool paths for the outer spawns. `--clearenv` only cleans the environment inside the
 * sandbox, so the bubblewrap launcher itself runs with this minimal explicit environment, and
 * `bwrap` is resolved from a trusted absolute path, never from the host PATH.
 */
const TRUSTED_PATH = '/usr/bin:/bin';
const OUTER_ENV: Readonly<Record<string, string>> = { PATH: TRUSTED_PATH };
const BWRAP_CANDIDATES = ['/usr/bin/bwrap', '/bin/bwrap'] as const;

function trusted_bwrap(): string {
  for (const candidate of BWRAP_CANDIDATES) if (existsSync(candidate)) return candidate;
  return BWRAP_CANDIDATES[0];
}

/**
 * The bubblewrap command that confines the sandbox and runs the bootstrap.
 *
 * The confinement is the network namespace (`--unshare-net`): the only interface is loopback with
 * no route off it. `read_boundary` verifies this by reading exactly `lo` and empty route tables,
 * and by failing the synthetic IPv4 and IPv6 connects with no-route errors. That is not an
 * explicit per-socket-family filter, and route and interface reads do not exercise every family,
 * so this helper runs synthetic payloads only and is not certified for a real adapter — see
 * `REAL_ADAPTER_ISOLATION_READY`.
 */
export function sandbox_argv(request_base64: string): { command: string; args: string[] } {
  const args: string[] = [
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--unshare-ipc',
    '--unshare-uts',
    '--cap-drop',
    'ALL',
    '--die-with-parent',
    '--clearenv',
    '--setenv',
    'PATH',
    TRUSTED_PATH,
    '--setenv',
    'HOME',
    SANDBOX_HOME,
    '--setenv',
    'TMPDIR',
    '/tmp',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--tmpfs',
    '/tmp',
    '--tmpfs',
    '/run',
    '--tmpfs',
    '/home',
    '--tmpfs',
    '/var',
    // The advertised disposable home and private supervision root, created inside the tmpfs.
    '--dir',
    SANDBOX_HOME,
    '--dir',
    SUPERVISION_ROOT,
    '--chdir',
    SANDBOX_HOME,
  ];
  for (const path of SYSTEM_PATHS) if (existsSync(path)) args.push('--ro-bind', path, path);
  for (const file of ETC_RUNTIME_FILES) if (existsSync(file)) args.push('--ro-bind', file, file);
  // Bind only the exact source files the sandbox runs, each at its real path, so imports resolve
  // while the rest of this folder and every host home stay hidden under the tmpfs.
  for (const file of SANDBOX_FILES) args.push('--ro-bind', file, file);
  args.push(process.execPath, BOOTSTRAP_PATH, request_base64);
  return { command: trusted_bwrap(), args };
}

/** Whether this host can build the sandbox, using the same binds the real run uses. */
export function sandbox_available(): boolean {
  if (process.platform !== 'linux') return false;
  const probe = [
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--proc',
    '/proc',
    '--dev',
    '/dev',
    '--clearenv',
    '--setenv',
    'PATH',
    TRUSTED_PATH,
  ];
  for (const path of SYSTEM_PATHS) if (existsSync(path)) probe.push('--ro-bind', path, path);
  for (const file of ETC_RUNTIME_FILES) if (existsSync(file)) probe.push('--ro-bind', file, file);
  probe.push(process.execPath, '-e', 'process.exit(0)');
  return (
    spawnSync(trusted_bwrap(), probe, { timeout: 8000, stdio: 'ignore', env: OUTER_ENV }).status ===
    0
  );
}

/** Read the bootstrap's single outcome line out of its standard output. */
export function interpret_outcome(exit: number | null, stdout: string): IsolationOutcome {
  for (const line of stdout
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
    .reverse()) {
    try {
      const parsed = JSON.parse(line) as IsolationOutcome;
      if (parsed && typeof parsed === 'object' && 'refused' in parsed) return parsed;
    } catch {
      // Not the outcome line.
    }
  }
  throw new Error(`The isolation bootstrap produced no outcome (exit ${exit}).`);
}

const TIMED_OUT: IsolationOutcome = {
  refused: false,
  violations: [],
  boundary: null,
  fixture_port: null,
  payload_exit: null,
  probe: null,
  timed_out: true,
};

/**
 * Run the payload inside one verified loopback-only sandbox. Throws `NetworkBoundaryNotIsolated`
 * before the payload starts when the boundary does not hold, and a plain error when the sandbox
 * cannot be established. The wait is bounded: on a timeout it kills the sandbox, which reaps every
 * descendant, and returns a timed-out outcome. There is no non-isolated path.
 */
export async function run_in_loopback_namespace(
  request: IsolationRequest,
  options: { timeout_ms?: number } = {},
): Promise<IsolationOutcome> {
  const timeout_ms = options.timeout_ms ?? 30000;
  const encoded = Buffer.from(JSON.stringify(request), 'utf8').toString('base64');
  const { command, args } = sandbox_argv(encoded);
  const owner = new ChildProcesses();
  let closed = false;
  const child = owner.spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'], env: OUTER_ENV });
  const timer = AbortSignal.timeout(timeout_ms);
  try {
    let stdout = '';
    let stderr = '';
    child.stdout?.on('data', (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr?.on('data', (chunk: Buffer) => (stderr += chunk.toString()));
    const exit = await new Promise<number | null | 'timeout'>((resolve, reject) => {
      child.on('error', reject);
      child.on('close', (code) => {
        closed = true;
        resolve(code);
      });
      timer.addEventListener('abort', () => resolve('timeout'), { once: true });
    });
    if (exit === 'timeout') {
      signal_child(child, 'SIGKILL');
      await new Promise<void>((resolve) => child.on('close', () => resolve()));
      closed = true;
      return TIMED_OUT;
    }
    if (exit !== 0 && !stdout.trim())
      throw new Error(
        `Could not establish network isolation (exit ${exit}): ${stderr.trim() || 'no diagnostics'}`,
      );
    const outcome = interpret_outcome(exit, stdout);
    if (outcome.refused) throw new NetworkBoundaryNotIsolated(outcome.violations);
    return outcome;
  } finally {
    if (!closed) signal_child(child, 'SIGKILL');
  }
}
