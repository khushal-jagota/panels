import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { bodyString } from '../projects/logic/index.ts';
import { TicketCodeService } from './ticket_code.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const code = new TicketCodeService(
    services.database,
    services.clock,
    app.executor_registry ?? null,
    services.github ?? null,
  );
  app.addHook('onClose', async () => code.close());
  app.get<{ Params: { ticket_id: string } }>('/tickets/:ticket_id/code', async (request) =>
    code.read(request.params.ticket_id),
  );
  app.post<{ Params: { ticket_id: string } }>(
    '/tickets/:ticket_id/repositories',
    async (request, reply) => {
      if (!dictionaryBody(request.body, reply)) return;
      const { ticket_id } = request.params;
      const { principal } = services.identity(request);
      return code.add(
        ticket_id,
        bodyString(request.body, 'name'),
        !(principal.kind === 'ticket' && principal.id === ticket_id),
      );
    },
  );
  app.delete<{ Params: { ticket_id: string; name: string } }>(
    '/tickets/:ticket_id/repositories/:name',
    async (request) => code.remove(request.params.ticket_id, request.params.name),
  );
};
