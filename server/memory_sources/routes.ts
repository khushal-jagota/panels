import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_or_chief } from '../core/contracts.ts';
import type { MemorySourcesChange } from './contracts.ts';
import type { MemorySources } from './index.ts';

const id = { type: 'string', minLength: 1 } as const;
const one = (properties: Record<string, object>) => ({
  type: 'object',
  additionalProperties: false,
  required: Object.keys(properties),
  properties,
});
const CHANGE_SCHEMA = {
  oneOf: [
    one({ account_id: id, learns: { type: 'boolean' } }),
    one({ account_id: id, channels: { type: 'array', maxItems: 1000, items: id } }),
    one({
      account_id: id,
      calendars: { anyOf: [{ const: 'all' }, { type: 'array', minItems: 1, items: id }] },
    }),
    one({ add_link: { type: 'string', minLength: 1, maxLength: 2000 } }),
    one({ remove_link: id }),
  ],
} as const;

export function create_memory_source_routes(
  sources: MemorySources,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const user_or_chief = (request: FastifyRequest) =>
      require_user_or_chief(services.identity(request).principal);
    app.get('/memory/sources', async () => sources.view());
    app.get<{ Params: { account_id: string } }>(
      '/memory/sources/:account_id/channels',
      async (request) => {
        // The names of private channels.
        user_or_chief(request);
        return { channels: await sources.channels(request.params.account_id) };
      },
    );
    app.get<{ Params: { account_id: string } }>(
      '/memory/sources/:account_id/calendars',
      async (request) => {
        user_or_chief(request);
        return sources.calendars(request.params.account_id);
      },
    );
    app.get<{ Params: { key: string } }>('/memory/sources/:key/archive', async (request) => {
      user_or_chief(request);
      return sources.archive(request.params.key);
    });
    app.post<{ Params: { key: string }; Body: { action: 'archive' | 'restore' } }>(
      '/memory/sources/:key/archive',
      { schema: { body: one({ action: { enum: ['archive', 'restore'] } }) } },
      async (request) => {
        user_or_chief(request);
        return sources.archive(request.params.key, request.body.action);
      },
    );
    app.patch('/memory/sources', { schema: { body: CHANGE_SCHEMA } }, async (request) => {
      user_or_chief(request);
      await sources.change(request.body as MemorySourcesChange);
      return sources.view();
    });
  };
}
