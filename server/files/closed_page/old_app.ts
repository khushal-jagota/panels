import type { FastifyRequest } from 'fastify';
import { declared_client } from '../../client_versions/identity.ts';
import type { Principal } from '../../core/contracts.ts';

/** An old tab takes the new app with a reload, and an old app on a Mac or an iPhone with an update. */
export const ABOUT_OLD_APP = 'Reload or update the app to see this page.';

const AGENTS = new Set<Principal['kind']>(['chief', 'manager', 'ticket', 'agent', 'reviewer']);
/**
 * Whether the caller puts a closed page in the frame that closes it. An app says so with
 * `closed_pages`. An agent and the command line read the HTML as a text and do not run it.
 */
export function shows_closed_pages(request: FastifyRequest, principal: Principal): boolean {
  const client = declared_client(request.headers['x-regular-staff-client']);
  return AGENTS.has(principal.kind) || client?.kind === 'cli' || !!client?.closed_pages;
}
