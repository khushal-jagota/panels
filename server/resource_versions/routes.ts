import { TicketListResources } from '../tickets/list_resources.ts';
import { read_answer } from '../database_readers/index.ts';
import { resource_epoch } from './epoch.ts';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { requiredQuery, scalarQueries } from '../list_reads/http.ts';
import type { ResourceProvider } from './contracts.ts';
import { checkedKey, parseKeys, revisionFor } from './logic/index.ts';
import { capture, providers } from './registry.ts';
import { stringify_numeric_response } from '../core/http/numeric_intake.ts';
export function createRoutes(
  providers: readonly ResourceProvider[],
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    app.setReplySerializer((payload, statusCode) =>
      stringify_numeric_response(payload, statusCode >= 200 && statusCode < 300),
    );
    const thread =
      services.config.read_threads_versions &&
      services.readers &&
      providers.some((provider) => provider instanceof TicketListResources);
    const epoch = resource_epoch(app);
    app.get<{ Querystring: { keys?: string } }>('/resource-versions', async (request, reply) => {
      const query = scalarQueries(request.query);
      if (!requiredQuery(query.keys, 'keys', reply)) return;
      const keys = parseKeys(query.keys);
      const resources = services.database.read((sql) =>
        keys.map((key) => {
          if (services.allowsResourceKey?.(key) === false) return { key, revision: null };
          if (thread && key.startsWith('/api/tickets?')) return key;
          return {
            key,
            revision: revisionFor(key, (checked) => capture(providers, sql, request, checked)),
          };
        }),
      );
      if (resources.some((item) => typeof item === 'string')) {
        const gone = new AbortController();
        reply.raw.once('close', () => gone.abort());
        return reply
          .type('application/json; charset=utf-8')
          .send(
            await read_answer(
              services,
              'resource_versions',
              { epoch, resources },
              'long',
              gone.signal,
            ),
          );
      }
      return { epoch, resources };
    });
    app.get<{ Querystring: { key?: string; held?: string } }>(
      '/resource-body',
      async (request, reply) => {
        const query = scalarQueries(request.query);
        if (!requiredQuery(query.key, 'key', reply)) return;
        const key = checkedKey(query.key);
        return services.database.read((sql) => {
          const snapshot =
            services.allowsResourceKey?.(key) === false
              ? null
              : capture(providers, sql, request, key);
          if (snapshot === null)
            throw new PlannerError('not_found', 'unregistered resource', { key });
          return { epoch, key, revision: snapshot.revision, body: snapshot.read(query.held) };
        });
      },
    );
  };
}
export const routes = createRoutes(providers);
