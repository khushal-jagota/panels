import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { HOME_SETUP_STEPS, type HomeSetupStep } from './contracts.ts';
import { finish_home_setup, read_home_setup, save_setup_step } from './data.ts';
import { FirstTaskSender } from './first_task.ts';
import { add_packages, choose_agent } from './service.ts';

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
  app.put<{
    Body: { backend_key: string; model: string; account_id?: string; after_setup?: boolean };
  }>(
    '/home-setup/agent',
    {
      schema: {
        body: {
          ...body({
            backend_key: { type: 'string' },
            model: { type: 'string' },
            account_id: { type: 'string' },
            after_setup: { type: 'boolean' },
          }),
          required: ['backend_key', 'model'],
        },
      },
    },
    (request) => {
      const { backend_key, model, after_setup } = request.body;
      // A setup page that stayed open on another device must not undo a later choice. The page of
      // The Boss changes the agent on purpose, until his first conversation.
      if (after_setup ? first_task.read() : read_home_setup(db_path).unfinished_step) {
        choose_agent(services, backend_key, model, request.body.account_id);
        first_task.agent_changed();
      }
      return read_home_setup(db_path);
    },
  );
  app.post<{ Body: { package_ids: string[] } }>(
    '/home-setup/packages',
    { schema: { body: body({ package_ids: { type: 'array', items: { type: 'string' } } }) } },
    async (request) => {
      if (read_home_setup(db_path).unfinished_step !== null)
        await add_packages(
          services,
          request.body.package_ids,
          services.identity(request).principal,
        );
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
