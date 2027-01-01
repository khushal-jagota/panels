// What the app itself asks a home: who this Mac is to it, the address it shares, and which
// server it is. A page's requests never come through here, only through the forward.
import { net } from 'electron';
import { desktopIdentityHeaders } from './client_identity';

const REQUEST_TIMEOUT_MS = 10_000;
const IDENTITY_TIMEOUT_MS = 5_000;

export function homeRequest(url: string, init: RequestInit = {}, timeout = REQUEST_TIMEOUT_MS): Promise<Response> {
  return net.fetch(url, {
    ...init,
    cache: 'no-store',
    signal: AbortSignal.timeout(timeout),
    headers: { ...desktopIdentityHeaders(), ...(init.body ? { 'Content-Type': 'application/json' } : {}) },
  });
}

/**
 * Ask the home at `address` for a join command with an empty body. The empty body never makes a
 * machine. The owner gets a validation error for it. A caller that the home does not know as
 * the owner gets `agent_forbidden`. Reads cannot tell the two apart: anyone may read.
 * Null when it does not answer, or gives another answer.
 */
export async function ownerAnswer(address: string): Promise<'owner' | 'refused' | null> {
  try {
    const response = await homeRequest(`${address}/api/machines/join-command`, { method: 'POST', body: '{}' });
    const body = await response.json() as { error?: { code?: unknown } } | null;
    return body?.error?.code === 'validation' ? 'owner' : body?.error?.code === 'agent_forbidden' ? 'refused' : null;
  } catch {
    return null;
  }
}

/** The Tailscale address that the home gives other devices, or null without one. Throws when it does not answer. */
export async function sharedAddress(address: string): Promise<string | null> {
  const response = await homeRequest(`${address}/api/machines/home-address`);
  const body = await response.json().catch(() => null) as { home_address?: unknown } | null;
  return typeof body?.home_address === 'string' ? body.home_address : null;
}

/**
 * Which server answers at an address. `none`: a home from before servers had an identity.
 * `unknown`: something answered, but not with an identity, such as Tailscale for a home that is
 * down. `update_needed`: a home that answers only a newer app. It still names itself in a header. `problem` tells the person.
 * `away`: nothing answered. `moved`: the server left for another address, which `address` names.
 * `move` counts the moves of a server, and a moved one still gives its old number.
 */
export type ServerIdentity =
  | { kind: 'known'; id: string; move: number }
  | { kind: 'moved'; id: string; move: number; address: string }
  | { kind: 'unknown'; problem: string }
  | { kind: 'update_needed'; problem: string; id: string | null; move: number }
  | { kind: 'none' | 'away' };

/** The server that an answer names in its header, whatever its body says. */
export function namedServer(response: Response): { server_id?: unknown; move_number?: unknown; state?: unknown } | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(response.headers.get('x-regular-staff-server-location') ?? response.headers.get('x-panels-server-location') ?? '', 'base64url').toString('utf8'));
    return typeof value === 'object' ? value : null;
  } catch { return null; }
}

function isHttpsOrigin(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith('https://') && URL.canParse(value) && new URL(value).origin === value;
}

/** A redirect fails this question, because only the address itself can say who answers there. */
export async function serverIdentity(address: string): Promise<ServerIdentity> {
  let response: Response;
  try { response = await homeRequest(`${address}/api/server-link`, { redirect: 'error' }, IDENTITY_TIMEOUT_MS); }
  catch { return { kind: 'away' }; }
  if (response.status === 404) return { kind: 'none' };
  const body = await response.json().catch(() => null) as { server_id?: unknown; move_number?: unknown; state?: unknown; server_url?: unknown; error?: { message?: unknown } } | null;
  if (typeof body?.server_id === 'string' && body.server_id) {
    const id = body.server_id;
    const move = Number.isSafeInteger(body.move_number) ? body.move_number as number : 0;
    if (response.ok && body.state !== 'moved') return { kind: 'known', id, move };
    if (response.status === 503 && body.state === 'moved' && isHttpsOrigin(body.server_url))
      return { kind: 'moved', id, move, address: body.server_url };
  }
  // A home that needs a newer app says so itself.
  if (response.status === 426 && typeof body?.error?.message === 'string') {
    const named = namedServer(response);
    const known = named?.state === 'active' && typeof named.server_id === 'string';
    return { kind: 'update_needed', problem: body.error.message, id: known ? named.server_id as string : null,
      move: known && Number.isSafeInteger(named.move_number) ? named.move_number as number : 0 };
  }
  return { kind: 'unknown', problem: 'The server did not say which one it is. Try again.' };
}

/** Whether the same server answers at both addresses: one identity, or two homes from before identities. */
export async function sameServerAt(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all([serverIdentity(one), serverIdentity(other)]);
  return first.kind === 'known' ? second.kind === 'known' && first.id === second.id
    : first.kind === 'none' && second.kind === 'none';
}

type MovedServer = Extract<ServerIdentity, { kind: 'moved' }>;
/** `updateNeeded`: the server there answers only a newer app. */
export interface ServerPlace { address: string; id: string; move: number; updateNeeded: boolean }

/** A server can move more than once while this Mac is off. The machines stop after as many. */
const MOST_MOVES = 5;

/**
 * Where a moved server is now, or null while nothing proves it. The new address itself must give
 * the same identity and a higher move number. A copy of the server or an older one never does.
 */
export async function followMove(moved: MovedServer): Promise<ServerPlace | null> {
  for (let from = moved, hop = 0; hop < MOST_MOVES; hop++) {
    const next = await serverIdentity(from.address);
    if (!('move' in next) || next.id !== from.id || next.move <= from.move) return null;
    if (next.kind !== 'moved') return { address: from.address, id: from.id, move: next.move, updateNeeded: next.kind === 'update_needed' };
    from = next;
  }
  return null;
}

/** What setup says about an address whose server moved, or null if it did not move. */
export async function movedServer(address: string): Promise<{ problem: string; movedTo?: string } | null> {
  const answer = await serverIdentity(address);
  if (answer.kind !== 'moved') return null;
  const place = await followMove(answer);
  return place
    ? { problem: `This Regular Staff moved to ${place.address}.`, movedTo: place.address }
    : { problem: `This Regular Staff moved to ${answer.address}, but it does not answer there. Open Tailscale, sign in, then try again.` };
}
