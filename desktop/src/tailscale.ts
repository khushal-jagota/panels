/**
 * Whether Tailscale is on for this Mac: installed, signed in and connected.
 *
 * Setup asks this before it shows the "Get Tailscale" screen, and asks again while that
 * screen waits. Either of two signs counts as on, so one that fails cannot hold setup back:
 * - The Tailscale app's own command-line tool reports `BackendState` "Running".
 * - A network interface of this Mac holds a Tailscale address.
 */
import { execFile } from 'node:child_process';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

/** The Tailscale app. Setup opens it so that the person can switch accounts. */
export const TAILSCALE_APP = '/Applications/Tailscale.app';

/** The command-line tool inside the Tailscale app. With `TAILSCALE_BE_CLI=1` it acts as the CLI. */
export const TAILSCALE_CLI = `${TAILSCALE_APP}/Contents/MacOS/Tailscale`;

/** How long one status read may take before it counts as "not on". */
const STATUS_TIMEOUT_MS = 3000;

/** Whether the output of `tailscale status --json` says that Tailscale is signed in and connected. */
export function statusSaysRunning(output: string): boolean {
  try {
    return (JSON.parse(output) as { BackendState?: unknown }).BackendState === 'Running';
  } catch {
    return false;
  }
}

/** Whether the address is in Tailscale's ranges: 100.64.0.0/10 or fd7a:115c:a1e0::/48. */
export function isTailscaleAddress(address: string): boolean {
  const ipv4 = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(address);
  if (ipv4) return Number(ipv4[1]) === 100 && (Number(ipv4[2]) & 0xc0) === 64;
  return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
}

/** Whether any network interface holds a Tailscale address. */
export function hasTailscaleAddress(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = networkInterfaces(),
): boolean {
  return Object.values(interfaces).some((entries) => entries?.some((entry) => isTailscaleAddress(entry.address)));
}

/**
 * The text that `tailscale status --json` prints, or '' when it prints nothing.
 * `PANELS_TAILSCALE_CLI` names a stand-in tool, so that tests never read this Mac's real account.
 */
function statusOutput(): Promise<string> {
  return new Promise((resolve) => {
    execFile(
      process.env.PANELS_TAILSCALE_CLI ?? TAILSCALE_CLI,
      ['status', '--json'],
      { env: { ...process.env, TAILSCALE_BE_CLI: '1' }, timeout: STATUS_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 },
      // `status` exits non-zero when it is not running, but still prints the state.
      (_error, stdout) => resolve(String(stdout ?? '')),
    );
  });
}

/** What one Tailscale command answered and whether it succeeded. A tool that cannot run fails. */
export interface TailscaleCommandResult {
  ok: boolean;
  /** Standard output alone. Tailscale prints warnings on the error output, also when it succeeds. */
  output: string;
  /** What to tell the person when it fails. */
  reason: string;
}

/** Run the Tailscale command-line tool, with the same stand-in rule as the status read. */
export function runTailscale(args: string[], timeout: number): Promise<TailscaleCommandResult> {
  return new Promise((resolve) => {
    execFile(
      process.env.PANELS_TAILSCALE_CLI ?? TAILSCALE_CLI,
      args,
      { env: { ...process.env, TAILSCALE_BE_CLI: '1' }, timeout, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = String(stdout ?? '').trim();
        resolve({ ok: !error, output, reason: String(stderr ?? '').trim() || output || 'Tailscale gave no reason.' });
      },
    );
  });
}

async function statusRunning(): Promise<boolean> {
  return statusSaysRunning(await statusOutput());
}

/** The parsed output of `tailscale status --json`, or null when the tool cannot be run or read. */
export async function readTailscaleStatus(): Promise<unknown> {
  try {
    return JSON.parse(await statusOutput()) as unknown;
  } catch {
    return null;
  }
}

/** Whether Tailscale is on. A missing app, a failed read or a timeout all count as not on. */
export async function tailscaleIsOn(): Promise<boolean> {
  return hasTailscaleAddress() || statusRunning();
}
