/**
 * Whether Tailscale is on for this Mac: installed, signed in and connected.
 *
 * Setup asks this before it shows the "Get Tailscale" screen, and asks again while that
 * screen waits. Tailscale's own command-line tool knows, so its answer decides: the one inside
 * the Tailscale app, or the one that Homebrew installs. Only when no tool gives an answer that
 * the app can read, a Tailscale address on a network interface counts as on, so one failed read
 * cannot hold setup back. Other VPNs use the same address range, so the address alone never
 * outranks the tool.
 */
import { execFile } from 'node:child_process';
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os';

/** The Tailscale app. Setup opens it so that the person can switch accounts. */
export const TAILSCALE_APP = '/Applications/Tailscale.app';

/** The command-line tool inside the Tailscale app. With `TAILSCALE_BE_CLI=1` it acts as the CLI. */
export const TAILSCALE_CLI = `${TAILSCALE_APP}/Contents/MacOS/Tailscale`;

/** Homebrew's `tailscale`, on Apple Silicon and on Intel. */
const HOMEBREW_CLIS = ['/opt/homebrew/bin/tailscale', '/usr/local/bin/tailscale'];

/** How long one status read may take before it counts as "not on". */
const STATUS_TIMEOUT_MS = 3000;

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
 * The tools to ask, in order. `PANELS_TAILSCALE_CLI` names a stand-in tool instead, so that
 * tests never read or change this Mac's real Tailscale.
 */
export function tailscaleTools(): string[] {
  return process.env.PANELS_TAILSCALE_CLI ? [process.env.PANELS_TAILSCALE_CLI] : [TAILSCALE_CLI, ...HOMEBREW_CLIS];
}

/** What one Tailscale command answered and whether it succeeded. A tool that cannot run fails. */
export interface TailscaleCommandResult {
  ok: boolean;
  /** Standard output alone. Tailscale prints warnings on the error output, also when it succeeds. */
  output: string;
  /** What to tell the person when it fails. */
  reason: string;
}

function run(tool: string, args: string[], timeout: number): Promise<TailscaleCommandResult> {
  return new Promise((resolve) => {
    execFile(
      tool,
      args,
      { env: { ...process.env, TAILSCALE_BE_CLI: '1' }, timeout, maxBuffer: 4 * 1024 * 1024 },
      (error, stdout, stderr) => {
        const output = String(stdout ?? '').trim();
        resolve({ ok: !error, output, reason: String(stderr ?? '').trim() || output || 'Tailscale gave no reason.' });
      },
    );
  });
}

type ToolStatus = { tool: string; status: { BackendState?: unknown } };

/**
 * The tool that speaks for this Mac, with its status: the first that says Tailscale runs, or else
 * the first that answers at all. Null when none gives an answer that the app can read.
 */
export async function askTools(candidates: string[] = tailscaleTools()): Promise<ToolStatus | null> {
  let answered: ToolStatus | null = null;
  for (const tool of candidates) {
    // `status` exits non-zero when Tailscale is not running, but still prints the state.
    const { output } = await run(tool, ['status', '--json'], STATUS_TIMEOUT_MS);
    let status: ToolStatus['status'] | null;
    try { status = JSON.parse(output) as ToolStatus['status'] | null; } catch { continue; }
    if (typeof status?.BackendState !== 'string') continue;
    if (status.BackendState === 'Running') return { tool, status };
    answered ??= { tool, status };
  }
  return answered;
}

/** Run a Tailscale command with the tool that speaks for this Mac. */
export async function runTailscale(args: string[], timeout: number): Promise<TailscaleCommandResult> {
  return run((await askTools())?.tool ?? tailscaleTools()[0]!, args, timeout);
}

/** The parsed output of `tailscale status --json`, or null when no tool can be run or read. */
export async function readTailscaleStatus(): Promise<unknown> {
  return (await askTools())?.status ?? null;
}

/** Whether Tailscale is on. Without an answer from any tool, a Tailscale address decides. */
export async function tailscaleIsOn(candidates?: string[], interfaces?: NodeJS.Dict<NetworkInterfaceInfo[]>): Promise<boolean> {
  const answered = await askTools(candidates);
  return answered ? answered.status.BackendState === 'Running' : hasTailscaleAddress(interfaces);
}
