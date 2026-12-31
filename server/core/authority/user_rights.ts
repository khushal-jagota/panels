import type { FastifyRequest } from 'fastify';
import { OWNER, PlannerError, type Principal } from '../contracts.ts';
import { is_record } from '../records.ts';
import type { AreaServices } from './register.ts';

/** The Boss does what the User does. Dangerous mode, the modes of the programs and each answer to an
 * approval stay with the User, so their routes do not use this. */
export const has_user_rights = ({ kind }: Principal): boolean =>
  kind === 'owner' || kind === 'chief';

/** Refuses each other agent in the words of the route. */
export function require_user_rights(
  services: Pick<AreaServices, 'identity'>,
  request: FastifyRequest,
  refusal: string,
): Principal {
  const { principal } = services.identity(request);
  if (!has_user_rights(principal))
    throw new PlannerError('agent_forbidden', refusal, { principal_kind: principal.kind });
  return principal;
}

/** The Boss reads its own things first. `?all=1` gives it the list of the User. */
export const list_viewer = (principal: Principal, query: unknown): Principal =>
  is_record(query) && query.all === '1' && has_user_rights(principal) ? OWNER : principal;
