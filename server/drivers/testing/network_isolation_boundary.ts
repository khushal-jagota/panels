/**
 * The boundary model and the launch gate for isolated local adapter checks (test-only).
 *
 * This module depends on Node built-ins only, so it runs inside the confined sandbox, where only
 * this directory is on the filesystem. It reads the boundary from inside the namespace, decides
 * whether the boundary is loopback-only, and holds the one gate that every launch goes through.
 * The gate starts the agent only after the isolation, the route, the fixture and the
 * reserved-destination checks all pass, so the real bootstrap and the proof share one guard.
 *
 * Inspection that cannot gather evidence is a violation, never a silent pass. The boundary needs
 * positive evidence: exactly the loopback interface, a successful IPv4 and IPv6 route read with no
 * route off loopback, dropped network-administration capability, a clean payload environment, and
 * no reachable sentinel socket.
 */
import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import net from 'node:net';

/** CAP_NET_ADMIN. A process that keeps it can add a route or an interface and leave the namespace. */
const CAP_NET_ADMIN_BIT = 12n;

/** Proxy variables that could route a request off loopback through a proxy. */
export const PROXY_VARIABLE_NAMES = [
  'HTTP_PROXY',
  'HTTPS_PROXY',
  'ALL_PROXY',
  'NO_PROXY',
  'FTP_PROXY',
  'http_proxy',
  'https_proxy',
  'all_proxy',
  'no_proxy',
  'ftp_proxy',
] as const;

/** The only base names the payload environment may carry, besides a listed synthetic input. */
export const ALLOWED_PAYLOAD_ENVIRONMENT = ['PATH', 'HOME', 'TMPDIR', 'PWD', 'LANG'] as const;

/** The private, disposable supervision root created inside the sandbox tmpfs. */
export const SUPERVISION_ROOT = '/run/panels';

/**
 * The payload's process-supervision root. The helper sets it to the private {@link SUPERVISION_ROOT}
 * inside the sandbox; a caller cannot override it, because it is not a listed synthetic input.
 */
export const WORKER_PROCESS_ROOT_VARIABLE = 'REGULAR_STAFF_WORKER_PROCESS_ROOT';

/**
 * Whether this helper is certified to run a real adapter, not only a synthetic payload. It is
 * `false`: the network namespace confines every socket family to loopback, but this proof verifies
 * that through route, interface, capability and synthetic-connect checks, which do not exercise an
 * explicit per-family filter. Running a real adapter needs an enforced address-family restriction
 * through a supported mechanism, or verified equivalent host confinement, neither of which is in
 * place here. Until then only synthetic payloads run, and this proof is not a readiness claim.
 */
export const REAL_ADAPTER_ISOLATION_READY = false;

/**
 * The specific synthetic payload inputs a caller may pass. These are the knobs the test agent
 * reads; no other name survives, not even another `REGULAR_STAFF_`-prefixed one. The fixture address is
 * set by the helper itself, never by a caller, so it is not listed here.
 */
export const ALLOWED_SYNTHETIC_INPUTS = [
  'REGULAR_STAFF_PROBE_SENTINEL',
  'REGULAR_STAFF_PROBE_HANG',
  'REGULAR_STAFF_PROBE_MARKER',
] as const;

/** Reserved documentation addresses: an isolated synthetic destination that has no route here. */
export const RESERVED_DESTINATIONS = [
  { host: '192.0.2.1', port: 9 }, // RFC 5737 TEST-NET-1
  { host: '2001:db8::1', port: 9 }, // RFC 3849 documentation range
] as const;

/**
 * The connection errors that prove a destination has no route. A reserved destination must fail
 * with one of these before the payload starts. Any other result — a connection, a refusal, a
 * timeout or an unexpected error — is ambiguous and keeps the launch closed.
 */
export const NO_ROUTE_CODES = ['ENETUNREACH', 'EHOSTUNREACH'] as const;

export interface RouteEntry {
  readonly destination: string;
  readonly device: string;
}

export interface BoundaryReport {
  readonly interfaces_inspected: boolean;
  readonly interfaces: readonly string[];
  readonly loopback_ready: boolean;
  readonly routes_v4_inspected: boolean;
  readonly routes_v4: readonly RouteEntry[];
  readonly routes_v6_inspected: boolean;
  readonly routes_v6: readonly RouteEntry[];
  readonly network_admin_dropped: boolean;
  readonly payload_environment_names: readonly string[];
  readonly forbidden_environment: readonly string[];
  /** Sentinels not proven absent: present, or inconclusive (a timeout or an unexpected error). */
  readonly sentinels_not_absent: readonly string[];
}

export interface IsolationRequest {
  /**
   * A guard field only; the executed argv is built internally for the bundled synthetic probe.
   * A caller must omit this or set it to exactly the bundled probe. Any other command or argument
   * is refused at the launch point before anything runs, because this is a synthetic-only tool.
   */
  readonly payload?: readonly string[];
  /** Synthetic inputs for the probe. Only the specific listed names survive. */
  readonly payload_env?: Readonly<Record<string, string>>;
  /** Sentinel socket paths that must be proven absent, to prove the filesystem confinement. */
  readonly sentinel_sockets?: readonly string[];
  /** Start the private loopback fixture and pass its address to the probe. Default true. */
  readonly start_loopback_fixture?: boolean;
}

export interface IsolationOutcome {
  readonly refused: boolean;
  readonly violations: readonly string[];
  readonly boundary: BoundaryReport | null;
  readonly fixture_port: number | null;
  readonly payload_exit: number | null;
  readonly probe: unknown;
  readonly timed_out: boolean;
}

/** The complete set of names a clean payload environment may carry. */
const ALLOWED_ENVIRONMENT_NAMES = new Set<string>([
  ...ALLOWED_PAYLOAD_ENVIRONMENT,
  'REGULAR_STAFF_FIXTURE_HOST',
  'REGULAR_STAFF_FIXTURE_PORT',
  WORKER_PROCESS_ROOT_VARIABLE,
  ...ALLOWED_SYNTHETIC_INPUTS,
]);

/** Keep only the names a payload may carry: the minimal base, and specific synthetic inputs. */
export function allowed_payload_environment(
  base: Readonly<Record<string, string | undefined>>,
  requested: Readonly<Record<string, string>> = {},
  fixture?: { host: string; port: number },
): Record<string, string> {
  const result: Record<string, string> = {};
  for (const name of ALLOWED_PAYLOAD_ENVIRONMENT) {
    const value = base[name];
    if (typeof value === 'string') result[name] = value;
  }
  if (fixture) {
    result.REGULAR_STAFF_FIXTURE_HOST = fixture.host;
    result.REGULAR_STAFF_FIXTURE_PORT = String(fixture.port);
  }
  const synthetic = new Set<string>(ALLOWED_SYNTHETIC_INPUTS);
  for (const [name, value] of Object.entries(requested))
    if (synthetic.has(name)) result[name] = value;
  // Set the supervision root internally, last, so a caller can never override it.
  result[WORKER_PROCESS_ROOT_VARIABLE] = SUPERVISION_ROOT;
  return result;
}

/** Names in a payload environment that are not allowed: proxies, overrides, or anything unlisted. */
export function forbidden_environment_names(env: Readonly<Record<string, string>>): string[] {
  return Object.keys(env).filter((name) => !ALLOWED_ENVIRONMENT_NAMES.has(name));
}

/** Every reason the boundary is not loopback-only. An empty list means the boundary holds. */
export function boundary_violations(report: BoundaryReport): string[] {
  const problems: string[] = [];
  if (!report.interfaces_inspected) {
    problems.push('could not inspect network interfaces');
  } else if (report.interfaces.length === 0 || !report.interfaces.includes('lo')) {
    problems.push('the loopback interface is missing');
  } else {
    for (const name of report.interfaces)
      if (name !== 'lo') problems.push(`non-loopback interface present: ${name}`);
  }
  if (!report.loopback_ready) problems.push('loopback is not ready (127.0.0.1 or ::1 missing)');
  const off_loopback = (routes: readonly RouteEntry[]): readonly RouteEntry[] =>
    routes.filter((route) => route.device !== 'lo' || route.destination === 'default');
  if (!report.routes_v4_inspected) problems.push('could not inspect IPv4 routes');
  else
    for (const route of off_loopback(report.routes_v4))
      problems.push(`non-loopback IPv4 route: ${route.destination} dev ${route.device}`);
  if (!report.routes_v6_inspected) problems.push('could not inspect IPv6 routes');
  else
    for (const route of off_loopback(report.routes_v6))
      problems.push(`non-loopback IPv6 route: ${route.destination} dev ${route.device}`);
  if (!report.network_admin_dropped) problems.push('CAP_NET_ADMIN is still held');
  for (const name of report.forbidden_environment)
    problems.push(`forbidden environment variable present: ${name}`);
  for (const sentinel of report.sentinels_not_absent)
    problems.push(`sentinel not provably absent: ${sentinel}`);
  return problems;
}

/** Thrown when the boundary is not loopback-only. The helper never falls back to the host network. */
export class NetworkBoundaryNotIsolated extends Error {
  readonly violations: readonly string[];
  constructor(violations: readonly string[]) {
    super(
      `Refusing to launch: the network boundary is not loopback-only (${violations.join('; ')})`,
    );
    this.name = 'NetworkBoundaryNotIsolated';
    this.violations = violations;
  }
}

export function assert_loopback_only(report: BoundaryReport): void {
  const violations = boundary_violations(report);
  if (violations.length) throw new NetworkBoundaryNotIsolated(violations);
}

/** The hooks the gate drives in order. Each runs only after the earlier checks have passed. */
export interface LaunchGate {
  confirm_fixture_ready(): Promise<boolean>;
  /**
   * One problem string per reserved destination that is not proven to have no route. An empty
   * list means every reserved destination failed closed with positive no-route evidence.
   */
  reserved_destinations_unverified(): Promise<string[]>;
  start_payload(): Promise<void>;
}

/**
 * The one gate every launch goes through. It returns the violations that stopped the launch, or
 * an empty list once the payload has started. The payload starts only after the boundary, the
 * fixture-readiness and the reserved-destination checks all pass, so a failure never starts it.
 * Every reserved destination must fail closed with positive no-route evidence; an ambiguous
 * result keeps the launch closed.
 */
export async function guarded_launch(report: BoundaryReport, gate: LaunchGate): Promise<string[]> {
  const violations = boundary_violations(report);
  if (violations.length) return violations;
  if (!(await gate.confirm_fixture_ready())) return ['the loopback fixture is not ready'];
  const unverified = await gate.reserved_destinations_unverified();
  if (unverified.length) return unverified;
  await gate.start_payload();
  return [];
}

function capability_dropped(bit: bigint): boolean {
  let status: string;
  try {
    status = readFileSync('/proc/self/status', 'utf8');
  } catch {
    return false;
  }
  const field = (name: string): bigint => {
    const match = new RegExp(`^${name}:\\s*([0-9a-fA-F]+)`, 'm').exec(status);
    return match ? BigInt(`0x${match[1]}`) : -1n;
  };
  const mask = 1n << bit;
  return (field('CapEff') & mask) === 0n && (field('CapBnd') & mask) === 0n;
}

// Read interfaces and routes through `ip`, which answers for the current network namespace. A
// read of /sys/class/net would answer for the host, because sysfs is not re-scoped to a namespace.
function inspect_interfaces(): { inspected: boolean; names: string[] } {
  try {
    const output = execFileSync('ip', ['-o', 'link', 'show'], { encoding: 'utf8' });
    const names = output
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => /^\d+:\s*([^:@\s]+)/.exec(line)?.[1] ?? '')
      .filter(Boolean)
      .sort();
    return { inspected: names.length > 0, names };
  } catch {
    return { inspected: false, names: [] };
  }
}

function inspect_routes(family: '-4' | '-6'): { inspected: boolean; routes: RouteEntry[] } {
  try {
    const output = execFileSync('ip', ['-o', family, 'route', 'show'], { encoding: 'utf8' });
    const routes = output
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean)
      .map((line) => {
        const tokens = line.split(/\s+/);
        const device_index = tokens.indexOf('dev');
        return {
          destination: tokens[0] ?? '',
          device: device_index >= 0 ? (tokens[device_index + 1] ?? '') : '',
        };
      });
    return { inspected: true, routes };
  } catch {
    return { inspected: false, routes: [] };
  }
}

function loopback_ready(): boolean {
  try {
    const output = execFileSync('ip', ['-o', 'addr', 'show', 'dev', 'lo'], { encoding: 'utf8' });
    return output.includes('127.0.0.1') && output.includes('::1');
  } catch {
    return false;
  }
}

/**
 * Classify a sentinel path by positive filesystem evidence, without contacting any service. A
 * Unix socket needs its pathname present to be reachable, so a missing pathname (`ENOENT`) is
 * positive evidence of absence. A present pathname is a leak. Any other result — a permission
 * error or an unexpected failure — is inconclusive and fails closed.
 */
function sentinel_status(path: string): 'absent' | 'present' | 'inconclusive' {
  try {
    lstatSync(path);
    return 'present';
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'absent' : 'inconclusive';
  }
}

/** Read the boundary from inside the namespace, with the payload environment the gate will use. */
export async function read_boundary(options: {
  payload_env: Readonly<Record<string, string>>;
  sentinel_sockets?: readonly string[];
}): Promise<BoundaryReport> {
  const interfaces = inspect_interfaces();
  const routes_v4 = inspect_routes('-4');
  const routes_v6 = inspect_routes('-6');
  const sentinels_not_absent: string[] = [];
  for (const path of options.sentinel_sockets ?? []) {
    const status = sentinel_status(path);
    if (status !== 'absent') sentinels_not_absent.push(`${path} (${status})`);
  }
  return {
    interfaces_inspected: interfaces.inspected,
    interfaces: interfaces.names,
    loopback_ready: loopback_ready(),
    routes_v4_inspected: routes_v4.inspected,
    routes_v4: routes_v4.routes,
    routes_v6_inspected: routes_v6.inspected,
    routes_v6: routes_v6.routes,
    network_admin_dropped: capability_dropped(CAP_NET_ADMIN_BIT),
    payload_environment_names: Object.keys(options.payload_env).sort(),
    forbidden_environment: forbidden_environment_names(options.payload_env),
    sentinels_not_absent,
  };
}

/** Try to connect once, resolving to a short outcome string. Used for fixture and reserved checks. */
export function connect_outcome(options: net.NetConnectOpts, timeout_ms = 1500): Promise<string> {
  return new Promise((resolve) => {
    const socket = net.connect(options);
    const finish = (value: string): void => {
      socket.destroy();
      resolve(value);
    };
    socket.on('error', (error: NodeJS.ErrnoException) => resolve(error.code ?? 'error'));
    socket.setTimeout(timeout_ms, () => finish('ETIMEDOUT'));
    socket.on('connect', () => finish('connected'));
  });
}
