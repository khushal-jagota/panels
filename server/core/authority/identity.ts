import { script_agent, SCRIPT_HOME } from '../../agent_identity/scripts.ts';
import { current_conversation } from '../../request_cards/origin.ts';
import type { FastifyRequest } from 'fastify';
import { OWNER } from '../contracts.ts';
import type { Asker, RequestContext, RequestIdentity } from '../contracts.ts';
import type { Database, ReadSql } from '../database/contracts.ts';
import { authenticate_launch_token } from '../../agent_identity/data.ts';
import { declared_client } from '../../client_versions/identity.ts';
import type { ClientIdentity } from '../../client_versions/contracts.ts';
import { user_wrote_in_turn } from '../../conversation/record/data/sender.ts';
import { FIRST_PERSON, person_at } from './person.ts';

export const IN_PROCESS_REQUEST_CONTEXT = Symbol('verified in-process request context');
export const REQUEST_IDENTITY_READER = Symbol('request identity reader');
export const TRUSTED_INGRESS_CONFIGURED = Symbol('trusted ingress configured');
type IdentityRequest = FastifyRequest & {
  [SCRIPT_HOME]?: Database;
  [TRUSTED_INGRESS_CONFIGURED]?: boolean;
  authenticatedOwner?: boolean;
  [REQUEST_IDENTITY_READER]?: () => RequestContext;
};
export function requestContext(request: FastifyRequest, sql?: ReadSql): RequestContext {
  const identityRequest = request as IdentityRequest;
  const internal = (
    request.raw as typeof request.raw & {
      [IN_PROCESS_REQUEST_CONTEXT]?: RequestContext;
    }
  )[IN_PROCESS_REQUEST_CONTEXT];
  if (internal) return internal;
  if (!sql && identityRequest[REQUEST_IDENTITY_READER])
    return identityRequest[REQUEST_IDENTITY_READER]();
  const unidentified: RequestContext = {
    principal: { kind: 'unidentified', id: 'unidentified' },
    conversationId: null,
  };
  const authorizations: string[] = [];
  for (let index = 0; index < request.raw.rawHeaders.length; index += 2) {
    if (request.raw.rawHeaders[index]?.toLowerCase() === 'authorization')
      authorizations.push(request.raw.rawHeaders[index + 1]!);
  }
  if (authorizations.length > 1) return unidentified;
  const authorization = authorizations[0] ?? request.headers.authorization;
  if (authorization !== undefined) {
    const parts = authorization.trim().split(/\s+/);
    if (parts.length !== 2 || parts[0]!.toLowerCase() !== 'bearer' || !sql) return unidentified;
    const principal = script_agent(identityRequest[SCRIPT_HOME], parts[1]!);
    if (principal) return { principal, conversationId: current_conversation(sql, principal) };
    const identity = authenticate_launch_token(sql, parts[1]!);
    return identity
      ? { principal: identity.principal, conversationId: identity.conversation_id }
      : unidentified;
  }
  if (identityRequest.authenticatedOwner === true)
    return { principal: OWNER, conversationId: null };
  const not_the_owner = request.headers['x-regular-staff-actor'] !== undefined;
  return !not_the_owner && !identityRequest[TRUSTED_INGRESS_CONFIGURED]
    ? { principal: OWNER, conversationId: null }
    : unidentified;
}

/** The one place that says who sent a request, for the rights and for the record of changes. */
export function request_identity(request: FastifyRequest, sql: ReadSql): RequestIdentity {
  const context = requestContext(request, sql);
  const { principal, conversationId } = context;
  if (principal.kind === 'unidentified')
    return { ...context, who: { kind: 'not_known' }, for_whom: null };
  if (principal.kind === 'owner') {
    const signed_in = (request as IdentityRequest).authenticatedOwner === true;
    const client = declared_client(request.headers['x-regular-staff-client']);
    return {
      ...context,
      who: person_at(signed_in, client) ?? { kind: 'not_known' },
      for_whom: null,
    };
  }
  const token = request.headers.authorization?.trim().split(/\s+/)[1] ?? '';
  // A script runs on a timer, so no message of the newest turn asked for what it does.
  const is_script = script_agent((request as IdentityRequest)[SCRIPT_HOME], token) !== undefined;
  const for_whom =
    !is_script && conversationId !== null && user_wrote_in_turn(sql, conversationId)
      ? FIRST_PERSON
      : null;
  return {
    ...context,
    who: { kind: 'agent', agent: principal, conversation_id: conversationId },
    for_whom,
  };
}
/** The same answer for a live connection, which is no request of Fastify. */
export function live_connection_asker(
  names_an_agent: boolean,
  signed_in: boolean,
  client: ClientIdentity,
): Asker {
  return (names_an_agent ? null : person_at(signed_in, client)) ?? { kind: 'not_known' };
}
