import { createReadStream } from 'node:fs';
import { dirname, join } from 'node:path';
import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { sendFile } from '../core/http/static.ts';
import { send_sealed_page } from '../files/sealed_page.ts';
import { openedStory, takeStory } from './rotation.ts';
import { stories } from './stories.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.addHook('preHandler', async (request) => {
    require_user_rights(services, request, 'Only the User or The Boss can open this');
  });
  const path = join(dirname(services.config.db_path), 'sidebar-stories.json');
  app.post<{ Body: { eligible: string[]; hasOffer: boolean } }>(
    '/api/sidebar/turn',
    {
      schema: {
        body: {
          type: 'object',
          required: ['eligible', 'hasOffer'],
          properties: {
            eligible: { type: 'array', items: { type: 'string' } },
            hasOffer: { type: 'boolean' },
          },
        },
      },
    },
    async ({ body }) => {
      const eligible = stories.map((s) => s.id).filter((id) => body.eligible.includes(id));
      return { story: takeStory(path, eligible, body.hasOffer, services.clock.nowUnix()) };
    },
  );
  for (const { id } of stories) {
    app.post(`/api/sidebar/stories/${id}/opened`, async () => {
      openedStory(path, id);
      return { ok: true };
    });
    const folder = join(import.meta.dirname, id);
    app.route({
      method: ['GET', 'HEAD'],
      url: `/files/stories/${id}/index.html`,
      handler: (request, reply) =>
        send_sealed_page(
          reply,
          request.method === 'HEAD'
            ? []
            : createReadStream(join(folder, 'index.html'), { encoding: 'utf8' }),
          true,
        ),
    });
    app.get(`/files/stories/${id}/picture.webp`, (request, reply) =>
      sendFile(request, reply, join(folder, 'picture.webp'), {
        cache: 'private, no-cache',
        conditional: true,
      }),
    );
  }
};
