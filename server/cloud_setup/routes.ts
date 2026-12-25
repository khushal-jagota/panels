import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { CloudSetup } from './index.ts';

export function create_cloud_setup_routes(setup: CloudSetup): FastifyPluginAsync<AreaServices> {
  return async (app, { database }) => {
    app.get<{ Params: { ticket_id: string } }>(
      '/cloud-setup/tickets/:ticket_id',
      async (request) => ({
        card: database.read((sql) => setup.waiting_card(sql, request.params.ticket_id)),
      }),
    );
  };
}
