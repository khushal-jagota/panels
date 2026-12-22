// This Mac's own Tailscale: who is signed in, and which devices they have.
// The answer comes from the Mac, so a server cannot influence it.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { promisify } from 'node:util';

export interface MacTailscale {
  readonly login: string;
  /** The name that all devices of this tailnet end with. */
  readonly tailnet: string;
  /** The names of the same person's other devices. */
  readonly devices: readonly string[];
}

const PROGRAMS = [
  '/Applications/Tailscale.app/Contents/MacOS/Tailscale',
  '/usr/local/bin/tailscale',
  '/opt/homebrew/bin/tailscale',
];

interface Device {
  readonly DNSName: string;
  readonly UserID: number;
}

/** Undefined if Tailscale is absent, stopped or signed out on this Mac. */
export async function readMacTailscale(
  command: readonly string[] | undefined,
  signal?: AbortSignal,
): Promise<MacTailscale | undefined> {
  const [program, ...options] = command ?? PROGRAMS.filter((path) => existsSync(path)).slice(0, 1);
  if (!program) return undefined;
  try {
    const { stdout } = await promisify(execFile)(program, [...options, 'status', '--json'], {
      // The app's program opens a window instead, unless it knows that it runs as a command.
      env: { ...process.env, TAILSCALE_BE_CLI: '1' },
      timeout: 10_000,
      killSignal: 'SIGKILL',
      maxBuffer: 32 * 1024 * 1024,
      signal,
    });
    const status = JSON.parse(stdout) as {
      readonly BackendState: string;
      readonly Self: Device;
      readonly Peer?: Record<string, Device> | null;
      readonly User: Record<string, { readonly LoginName: string }>;
      readonly CurrentTailnet: { readonly MagicDNSSuffix: string };
    };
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
  } catch {
    return undefined;
  }
}

function trimDot(name: string): string {
  return name.replace(/\.$/, '').toLowerCase();
}
