/** The cloud computers of the home, and what a person can do about one that stopped. */
import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { cloud_computers, cloud_destination } from './bound.ts';
import type { KeptCloudWork } from '../shared/cloud.ts';
import { cloud_is_on, turn_cloud } from './switch.ts';
import { cloud_computer_rows } from './view.ts';

function kept_work(body: unknown): KeptCloudWork {
  if (!is_record(body) || !Array.isArray(body.kept) || !Number.isInteger(body.count))
    throw new PlannerError('validation', 'Send the list of the work that the person saw.');
  return body as unknown as KeptCloudWork;
}
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database } = services;
  /** Work can be lost here. */
  const with_user_rights = (request: FastifyRequest) => {
    require_user_rights(services, request, 'Only the User or The Boss can decide this.');
    return cloud_computers(database);
  };
  type Params = { Params: { machine_id: string } };
  app.get('/cloud-computers', () =>
    database.read((sql) => ({ on: cloud_is_on(sql), computers: cloud_computer_rows(sql) })),
  );
  /** For `panels machine list`. The boxes themselves are not in that list. */
  app.get('/cloud-computers/destination', async () => ({
    destination: await cloud_destination(database),
  }));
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
  app.post<Params>('/cloud-computers/:machine_id/try-again', (request, reply) => {
    with_user_rights(request).try_again(request.params.machine_id);
    return reply.code(202).send({ accepted: true });
  });
  app.post<Params>('/cloud-computers/:machine_id/start-new', async (request, reply) => {
    await with_user_rights(request).start_new(request.params.machine_id);
    return reply.code(202).send({ accepted: true });
  });
  app.post<Params>('/cloud-computers/:machine_id/delete-with-work', async (request) => {
    await with_user_rights(request).delete_with_work(
      request.params.machine_id,
      kept_work(request.body),
    );
    return { deleted: true };
  });
};
