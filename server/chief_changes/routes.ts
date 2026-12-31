import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { list_chief_changes } from './data.ts';

const QUERY = {
  type: 'object',
  properties: { limit: { type: 'integer', minimum: 1, maximum: 500, default: 50 } },
} as const;

/** What The Boss changed for the User, newest first. */
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get<{ Querystring: { limit: number } }>(
    '/chief-changes',
    { schema: { querystring: QUERY } },
    (request) => {
      require_user_rights(services, request, 'Only the User or The Boss can read this.');
      return {
        // Short read: at most 500 rows by the primary key.
        changes: services.database.read((sql) => list_chief_changes(sql, request.query.limit)),
      };
    },
  );
};
