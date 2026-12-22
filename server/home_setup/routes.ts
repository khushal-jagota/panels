import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { HOME_SETUP_STEPS, type HomeSetupStep } from './contracts.ts';
import { finish_home_setup, read_home_setup, write_home_setup } from './data.ts';
import { choose_agent } from './service.ts';

const body = (properties: Record<string, object>) => ({
  type: 'object',
  required: Object.keys(properties),
  additionalProperties: false,
  properties,
});

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { db_path } = services.config;
  app.get('/home-setup', () => read_home_setup(db_path));
  // A page that stayed open on another device must not undo a later choice.
  const unfinished = () => read_home_setup(db_path).unfinished_step !== null;
  app.put<{ Body: { step: HomeSetupStep } }>(
    '/home-setup/step',
    { schema: { body: body({ step: { enum: HOME_SETUP_STEPS } }) } },
    (request) => {
      if (unfinished()) write_home_setup(db_path, request.body.step);
      return read_home_setup(db_path);
    },
  );
  app.put<{ Body: { backend_key: string; model: string } }>(
    '/home-setup/agent',
    { schema: { body: body({ backend_key: { type: 'string' }, model: { type: 'string' } }) } },
    (request) => {
      if (unfinished()) choose_agent(services, request.body.backend_key, request.body.model);
      return read_home_setup(db_path);
    },
  );
  /** The release checks send this request too (environments/release/testing/finish_home_setup.ts). */
  app.post('/home-setup/finish', () => {
    finish_home_setup(db_path);
    return read_home_setup(db_path);
  });
};
