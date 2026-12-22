// This Mac's own Tailscale: who is signed in, and which devices they have.
// The answer comes from the Mac, so a server cannot influence it.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tailscaleTools } from './tailscale';

export interface MacTailscale {
  readonly login: string;
  /** The name that all devices of this tailnet end with. */
  readonly tailnet: string;
  /** The names of the same person's other devices. */
  readonly devices: readonly string[];
}

interface Device {
  readonly DNSName: string;
  readonly UserID: number;
}

interface Status {
  readonly BackendState: string;
  readonly Self: Device;
  readonly Peer?: Record<string, Device> | null;
  readonly User: Record<string, { readonly LoginName: string }>;
  readonly CurrentTailnet: { readonly MagicDNSSuffix: string };
}

/** Undefined if Tailscale is absent, stopped or signed out on this Mac. `command` is for tests. */
export async function readMacTailscale(
  command?: readonly string[],
  signal?: AbortSignal,
): Promise<MacTailscale | undefined> {
  for (const candidate of command ? [command] : tailscaleTools().map((tool) => [tool])) {
    const found = await ask(candidate, signal).catch(() => undefined);
    if (found || signal?.aborted) return found;
  }
  return undefined;
}

async function ask([program, ...options]: readonly string[], signal?: AbortSignal): Promise<MacTailscale | undefined> {
  const { stdout } = await promisify(execFile)(program!, [...options, 'status', '--json'], {
    // The app's program opens a window instead, unless it knows that it runs as a command.
    env: { ...process.env, TAILSCALE_BE_CLI: '1' },
    timeout: 10_000,
    killSignal: 'SIGKILL',
    maxBuffer: 32 * 1024 * 1024,
    signal,
  });
  const status = JSON.parse(stdout) as Status;
  const login = status.User[String(status.Self.UserID)]?.LoginName;
  const tailnet = trimDot(status.CurrentTailnet.MagicDNSSuffix);
  if (status.BackendState !== 'Running' || !login || !tailnet) return undefined;
  return {
    login,
    tailnet,
    devices: Object.values(status.Peer ?? {})
      .filter((peer) => peer.UserID === status.Self.UserID)
      .map((peer) => trimDot(peer.DNSName)),
  };
}

function trimDot(name: string): string {
  return name.replace(/\.$/, '').toLowerCase();
}
