// The one server address the app holds, and the check that a Regular Staff server answers there.
import { words } from './this_computer/system';
import { net } from 'electron';
import { randomUUID } from 'node:crypto';
import { desktopIdentityHeaders } from './client_identity';
import { noteAddress } from './first_start';
import { readJson, removeJson, writeJson } from './stored_json';
import { DEVICE_REMOVED_CODE } from './removal_check';

/** A Regular Staff server on this Mac listens here unless its owner chose another port. */
const DEFAULT_LOCAL_SERVER_ADDRESS = 'http://127.0.0.1:8767';
const CHECK_TIMEOUT_MS = 5_000;

/** `scope`: the name of what the app keeps for this server, if that is not its address. */
type StoredServer = { address: string; scope?: string };

let current: string | null = null;
let scope: string | null = null;

/** The address that the forward sends requests to, or null before the first one. */
export function serverAddress(): string | null {
  return current;
}

export function loadStoredServerAddress(): string | null {
  const stored = readJson<StoredServer>('server.json');
  current = stored?.address ?? null;
  scope = stored?.scope ?? current;
  return current;
}

/**
 * The name under which the screens and the failure log keep what belongs to this server. It is the
 * server's first address here, and stays when the server moves, so nothing has to be renamed. Another
 * server can later come to that address, and then it gets a name that no server had.
 */
export function serverScope(): string | null {
  return scope;
}

/** `sameServer`: the server only got a new address. One file holds both, so no quit can split them. */
export function storeServerAddress(address: string, sameServer = false): void {
  const next = scope === null || (!sameServer && address !== scope) ? address
    : sameServer ? scope : `${address}#${randomUUID()}`;
  noteAddress();
  writeJson('server.json', { address, ...(next !== address && { scope: next }) } satisfies StoredServer);
  current = address;
  scope = next;
}

/** After Remove: the app returns to setup. */
export function forgetServerAddress(): void {
  removeJson('server.json');
  current = null;
  scope = null;
}

/** The default address setup offers after the person selects this Mac. */
export function localServerAddress(): string {
  return process.env.REGULAR_STAFF_LOCAL_SERVER_ADDRESS ?? DEFAULT_LOCAL_SERVER_ADDRESS;
}

const LOOPBACK_HOSTS = ['127.0.0.1', 'localhost', '[::1]'];

/** Whether a stored address is this Mac's own loopback, where a home on this Mac listens. */
export function isLoopbackAddress(address: string | null): boolean {
  if (!address) return false;
  try {
    const url = new URL(address);
    return url.protocol === 'http:' && LOOPBACK_HOSTS.includes(url.hostname);
  } catch {
    return false;
  }
}

/** Normalize what a person typed to a scheme and host. A bare host means HTTPS, as a Tailscale address is. */
function normalize(typed: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    const loopback = LOOPBACK_HOSTS.includes(url.hostname);
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) return null;
    if (url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

/**
 * `removed`: the owner removed this Mac there, and the server refuses its identity for good.
 * `moved`: the checked address, whose server says that it moved.
 */
export type CheckedAddress = { ok: true; address: string } | { ok: false; problem: string; removed?: true; moved?: string };

/** Ask the address for `/api/meta`. A Regular Staff server answers with its release in `app_sha`. */
async function checkServer(address: string): Promise<CheckedAddress> {
  try {
    const response = await net.fetch(`${address}/api/meta`, {
      // Chromium can keep a 410, so after Remove a stored answer refuses this Mac's new identity too.
      cache: 'no-store',
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
      headers: desktopIdentityHeaders(),
    });
    const body: unknown = await response.json().catch(() => null);
    if (response.status === 410 && (body as { error?: { code?: unknown } } | null)?.error?.code === DEVICE_REMOVED_CODE)
      return { ok: false, removed: true, problem: `This ${words.computer} was removed from this Regular Staff. Connect again to add it as a new device.` };
    if (response.status === 503 && (body as { state?: unknown } | null)?.state === 'moved')
      return { ok: false, moved: address, problem: 'This Regular Staff moved to another address.' };
    if (!response.ok) return { ok: false, problem: `The address answered ${response.status}.` };
    if (typeof body !== 'object' || body === null || !('app_sha' in body))
      return { ok: false, problem: 'The address answered, but not as a Regular Staff server.' };
    return { ok: true, address };
  } catch (error) {
    return { ok: false, problem: `No Regular Staff server answered: ${(error as Error).message}` };
  }
}

/** Check that a Regular Staff server answers at a typed address. The caller stores it. */
export async function checkServerAddress(typed: string): Promise<CheckedAddress> {
  const address = normalize(typed);
  if (!address) return { ok: false, problem: 'Enter an address such as https://staff.example.ts.net.' };
  return checkServer(address);
}

/** Whether setup offers the Regular Staff at an address. One that removed this Mac counts: Connect says so. */
export async function offersServer(address: string): Promise<boolean> {
  const checked = await checkServerAddress(address);
  return checked.ok || checked.removed === true;
}
