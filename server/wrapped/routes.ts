import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { WrappedMonths } from './service.ts';

const MONTH = { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } as const;
const ZONE = { type: 'string', minLength: 1, maxLength: 64 } as const;
const PARAMS = { type: 'object', properties: { month: MONTH } } as const;
const VIEW = {
  type: 'object',
  required: ['zone'],
  properties: { zone: ZONE, shelf: { type: 'boolean', default: false } },
} as const;
const START = {
  type: 'object',
  additionalProperties: false,
  required: ['zone', 'agent'],
  properties: { zone: ZONE, agent: { type: 'string', minLength: 1, maxLength: 64 } },
} as const;

/** The days of a month begin and end where the person is. */
function known_zone(zone: string): string {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: zone }).resolvedOptions().timeZone;
  } catch {
    throw new PlannerError('validation', 'Give a time zone such as Europe/London', { zone });
  }
}

export function create_wrapped_routes(wrapped: WrappedMonths): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    // The page holds the words of the User, and to make it spends their tokens.
    const only_the_user = (request: FastifyRequest) => {
      const { kind } = services.identity(request).principal;
      if (kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can open this', {
          principal_kind: kind,
        });
    };
    app.addHook('preHandler', async (request) => only_the_user(request));
    app.get<{ Querystring: { zone: string; shelf: boolean } }>(
      '/wrapped',
      { schema: { querystring: VIEW } },
      ({ query }) => wrapped.view(known_zone(query.zone), query.shelf),
    );
    app.get<{ Params: { month: string } }>(
      '/wrapped/:month',
      { schema: { params: PARAMS } },
      async ({ params }) => wrapped.page(params.month),
    );
    app.post<{ Params: { month: string }; Body: { zone: string; agent: string } }>(
      '/wrapped/:month',
      { schema: { params: PARAMS, body: START } },
      async ({ params, body }) => {
        wrapped.start(params.month, known_zone(body.zone), body.agent);
        return { ok: true };
      },
    );
  };
}
