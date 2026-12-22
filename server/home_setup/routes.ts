import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { HOME_SETUP_STEPS, type HomeSetupStep } from './contracts.ts';
import { finish_home_setup, read_home_setup, save_setup_step } from './data.ts';
import { FirstTaskSender } from './first_task.ts';
import { choose_agent } from './service.ts';

const body = (properties: Record<string, object>) => ({
  type: 'object',
  required: Object.keys(properties),
  additionalProperties: false,
  properties,
});

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { db_path } = services.config;
  const first_task = new FirstTaskSender(services);
  const stop = services.changes?.subscribe(() => first_task.wake());
  app.addHook('onClose', async () => stop?.());
  app.get('/home-setup', () => read_home_setup(db_path));
  app.put<{ Body: { step: HomeSetupStep } }>(
    '/home-setup/step',
    { schema: { body: body({ step: { enum: HOME_SETUP_STEPS } }) } },
    (request) => {
      save_setup_step(db_path, request.body.step);
      return read_home_setup(db_path);
    },
  );
  app.put<{ Body: { backend_key: string; model: string } }>(
    '/home-setup/agent',
    { schema: { body: body({ backend_key: { type: 'string' }, model: { type: 'string' } }) } },
    (request) => {
      // A page that stayed open on another device must not undo a later choice.
      if (read_home_setup(db_path).unfinished_step !== null)
        choose_agent(services, request.body.backend_key, request.body.model);
      return read_home_setup(db_path);
    },
  );
  /** The release checks send this request too (environments/release/testing/finish_home_setup.ts). */
  app.post<{ Body: { first_task?: string } }>(
    '/home-setup/finish',
    { schema: { body: { ...body({ first_task: { type: 'string' } }), required: [] } } },
    (request) => {
      finish_home_setup(db_path, request.body.first_task?.trim() || null);
      first_task.begin();
      return read_home_setup(db_path);
    },
  );
  app.get('/home-setup/first-task', () => ({ first_task: first_task.read() }));
};
