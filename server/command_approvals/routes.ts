import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import type { CommandApprovals } from './index.ts';

export function create_command_approval_routes(
  approvals: CommandApprovals,
): FastifyPluginAsync<AreaServices> {
  return async (app, { database }) => {
    app.get<{ Params: { ticket_id: string } }>(
      '/command-approvals/tickets/:ticket_id',
      async (request) => ({
        card: database.read((sql) => approvals.waiting_card(sql, request.params.ticket_id)),
      }),
    );
  };
}
