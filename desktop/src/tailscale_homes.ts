/**
 * Find the Regular Staff homes on this Mac's Tailscale account.
 *
 * Tailscale's status lists this Mac's account and every device on it. Setup asks each other
 * online device of the same account for `/api/meta` at its Tailscale HTTPS address. A device
 * that answers as Regular Staff is a home. A home behind Tailscale Serve refuses a different
 * Tailscale login before it answers, so an answer also means that the home trusts this Mac.
 */
import type { TailscaleHome, TailscaleHomeSearch } from './bridge';

type StatusDevice = { DNSName?: unknown; Online?: unknown; UserID?: unknown; Tags?: unknown };
type Status = {
  BackendState?: unknown;
  Self?: StatusDevice;
  User?: Record<string, { LoginName?: unknown } | undefined>;
  Peer?: Record<string, StatusDevice | undefined>;
};

/** This Mac's account and the other online devices of that account. */
export interface TailscaleAccountDevices {
  account: string;
  devices: TailscaleHome[];
}

/**
 * Read `tailscale status --json`. Null when the status is missing, Tailscale is not running,
 * or the status does not name this Mac's account: then setup cannot look.
 * Tagged devices belong to the tailnet, not to a person, and Serve sends no login for them.
 * So a tagged Mac cannot look, and a tagged device is never offered as a home.
 */
export function accountDevices(status: unknown): TailscaleAccountDevices | null {
  if (typeof status !== 'object' || status === null) return null;
  const { BackendState, Self, User, Peer } = status as Status;
  if (BackendState !== 'Running' || typeof Self?.UserID !== 'number' || isTagged(Self)) return null;
  const account = User?.[String(Self.UserID)]?.LoginName;
  if (typeof account !== 'string' || !account) return null;
  const devices: TailscaleHome[] = [];
  for (const peer of Object.values(Peer ?? {})) {
    if (peer?.Online !== true || peer.UserID !== Self.UserID || isTagged(peer) || typeof peer.DNSName !== 'string') continue;
    // The DNS name ends with a dot, for example "mira-server.tail3f9c2.ts.net.".
    const host = peer.DNSName.replace(/\.$/, '');
    if (!host) continue;
    devices.push({ name: host.split('.')[0]!, address: `https://${host}` });
  }
  devices.sort((left, right) => left.name.localeCompare(right.name));
  return { account, devices };
}

function isTagged(device: StatusDevice): boolean {
  return Array.isArray(device.Tags) && device.Tags.length > 0;
}

/** Ask each device of the account whether it is a home. `answers` checks one address. */
export async function findTailscaleHomes(
  status: unknown,
  answers: (address: string) => Promise<boolean>,
): Promise<TailscaleHomeSearch> {
  const found = accountDevices(status);
  if (!found) return { kind: 'unavailable' };
  const answered = await Promise.all(found.devices.map((device) => answers(device.address)));
  return { kind: 'searched', account: found.account, homes: found.devices.filter((_, index) => answered[index]) };
}
