import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { finish_home_setup, read_home_setup } from './data.ts';
import { choose_agent } from './service.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { db_path } = services.config;
  app.get('/home-setup', () => read_home_setup(db_path));
  app.put<{ Body: { backend_key: string } }>(
    '/home-setup/agent',
    {
      schema: {
        body: {
          type: 'object',
          required: ['backend_key'],
          additionalProperties: false,
          properties: { backend_key: { type: 'string' } },
        },
      },
    },
    (request) => {
      // A page that stayed open on another device must not undo a later choice.
      if (read_home_setup(db_path).unfinished_step !== null)
        choose_agent(services, request.body.backend_key);
      return read_home_setup(db_path);
    },
  );
  /** The release checks send this request too (environments/release/testing/finish_home_setup.ts). */
  app.post('/home-setup/finish', () => {
    finish_home_setup(db_path);
    return read_home_setup(db_path);
  });
};
