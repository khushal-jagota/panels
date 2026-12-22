import type { AuthStatusResponse } from '@agentclientprotocol/sdk/unstable';
import type { AcpClient } from './client.ts';

/** Discard account data and unknown states at the protocol boundary. */
export async function authentication_state(client: AcpClient, signal: AbortSignal) {
  const { state } = await client.request<AuthStatusResponse>('auth/status', {}, { signal });
  return state === 'authenticated' || state === 'unauthenticated' ? state : 'unknown';
}
