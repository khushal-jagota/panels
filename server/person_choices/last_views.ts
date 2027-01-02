import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { Person } from '../shared/identity.ts';
import { read_choice, write_choice } from './index.ts';

/** Each place where a list stands remembers the view that each person used last. */
const QUERY = {
  type: 'object',
  required: ['place'],
  properties: { place: { type: 'string', minLength: 1, maxLength: 200 } },
} as const;
const BODY = {
  type: 'object',
  additionalProperties: false,
  required: ['view_id'],
  properties: { view_id: { type: 'string', maxLength: 100 } },
} as const;
interface At {
  Querystring: { place: string };
}
const name_of = (place: string): string => `last_view:${place}`;

export const last_view_routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  /** An agent uses no screen, so only a person has a last view. */
  function person_of(request: FastifyRequest): Person {
    const { who } = services.identity(request);
    if (who.kind !== 'person')
      throw new PlannerError('agent_forbidden', 'Only a screen remembers the last view');
    return who;
  }
  app.get<At>('/last-views', { schema: { querystring: QUERY } }, (request) => {
    const person = person_of(request);
    const view_id = services.database.read((sql) =>
      read_choice(sql, person, name_of(request.query.place)),
    );
    return { view_id };
  });
  app.put<At & { Body: { view_id: string } }>(
    '/last-views',
    { schema: { querystring: QUERY, body: BODY } },
    (request) => {
      const person = person_of(request);
      const { view_id } = request.body;
      services.database.write((tx) =>
        write_choice(tx, person, name_of(request.query.place), view_id),
      );
      return { view_id };
    },
  );
};
