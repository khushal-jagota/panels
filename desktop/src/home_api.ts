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
 * down. `update_needed`: a home that answers only a newer app. `problem` tells the person.
 * `away`: nothing answered.
 */
export type ServerIdentity =
  | { kind: 'known'; id: string }
  | { kind: 'unknown' | 'update_needed'; problem: string }
  | { kind: 'none' | 'away' };

export async function serverIdentity(address: string): Promise<ServerIdentity> {
  let response: Response;
  try { response = await homeRequest(`${address}/api/server-link`, {}, IDENTITY_TIMEOUT_MS); }
  catch { return { kind: 'away' }; }
  if (response.status === 404) return { kind: 'none' };
  const body = await response.json().catch(() => null) as { server_id?: unknown; error?: { message?: unknown } } | null;
  if (response.ok && typeof body?.server_id === 'string' && body.server_id) return { kind: 'known', id: body.server_id };
  // A home that needs a newer app says so itself.
  if (response.status === 426 && typeof body?.error?.message === 'string') return { kind: 'update_needed', problem: body.error.message };
  return { kind: 'unknown', problem: 'The server did not say which one it is. Try again.' };
}

/** Whether the same server answers at both addresses: one identity, or two homes from before identities. */
export async function sameServerAt(one: string, other: string): Promise<boolean> {
  const [first, second] = await Promise.all([serverIdentity(one), serverIdentity(other)]);
  return first.kind === 'known' ? second.kind === 'known' && first.id === second.id
    : first.kind === 'none' && second.kind === 'none';
}
