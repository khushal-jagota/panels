import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { cloud_is_on, turn_cloud } from './switch.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database } = services;
  app.get('/cloud-computers', () => ({ on: database.read(cloud_is_on), computers: [] }));
  app.put<{ Body: { on: boolean } }>(
    '/cloud-computers/switch',
    {
      schema: {
        body: {
          type: 'object',
          required: ['on'],
          additionalProperties: false,
          properties: { on: { type: 'boolean' } },
        },
      },
    },
    (request) => {
      const { on } = request.body;
      database.write((tx) => turn_cloud(tx, on));
      return { on };
    },
  );
};
