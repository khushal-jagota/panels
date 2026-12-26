import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { HttpError } from '../core/http/errors.ts';
import { sendFile } from '../core/http/static.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { draft_for_ticket } from './filing.ts';
import type { DraftProposals, Press, SendPress } from './index.ts';

interface Named {
  Params: { ticket_id: string; card_id: string };
}
const PRESS = {
  type: 'object',
  required: ['card_id', 'proposal_id'],
  additionalProperties: false,
  properties: {
    card_id: { type: 'string' },
    proposal_id: { type: 'integer' },
    message: { type: ['string', 'null'] },
  },
} as const;
const press_of = <P extends Press>(press: P): P => ({
  ...press,
  message: press.message?.trim() || null,
});

export function draft_proposal_routes(
  parts: { proposals: DraftProposals; drafts: ConnectionOperations['drafts'] } | null,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const active = () => {
      if (!parts) throw new HttpError(503, 'the connection system is unavailable');
      return parts;
    };
    const base = '/tickets/:ticket_id/drafts';
    app.get<Named>(`${base}/:card_id`, async ({ params }) =>
      active().proposals.show(params.ticket_id, params.card_id),
    );
    app.get<Named>(`${base}/:card_id/earlier`, async (request) => {
      // An agent reads mail only with a tool that its account allows.
      if (services.identity(request).principal.kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can read this here.');
      const { ticket_id, card_id } = request.params;
      return { message: await active().proposals.earlier(ticket_id, card_id) };
    });
    app.get<{ Params: Named['Params'] & { index: string } }>(
      `${base}/:card_id/files/:index`,
      async (request, reply) => {
        const { ticket_id, card_id, index } = request.params;
        const draft = services.database.read((sql) => draft_for_ticket(sql, ticket_id, card_id));
        const ctx = services.identity(request);
        const { path, name } = active().drafts.file(ctx, draft.card_id, Number(index));
        reply
          .header('cache-control', 'private, no-store')
          .header(
            'content-disposition',
            `attachment; filename*=UTF-8''${encodeURIComponent(name)}`,
          );
        await sendFile(request, reply, path, { mime: 'application/octet-stream' });
        return reply;
      },
    );
    app.post<{ Params: { ticket_id: string }; Body: SendPress }>(
      `${base}/send`,
      {
        schema: {
          body: {
            ...PRESS,
            required: [...PRESS.required, 'state'],
            properties: { ...PRESS.properties, state: { enum: ['waits', 'failed'] } },
          },
        },
      },
      async (request) => {
        const ctx = services.identity(request);
        await active().proposals.send(ctx, request.params.ticket_id, press_of(request.body));
        return { state: 'sending' };
      },
    );
    app.post<{ Params: { ticket_id: string }; Body: Press & { went_out: boolean } }>(
      `${base}/result`,
      {
        schema: {
          body: {
            ...PRESS,
            required: [...PRESS.required, 'went_out'],
            properties: { ...PRESS.properties, went_out: { type: 'boolean' } },
          },
        },
      },
      async (request) => {
        const { went_out, ...press } = request.body;
        const ctx = services.identity(request);
        active().proposals.say_what_happened(ctx, request.params.ticket_id, {
          ...press_of(press),
          went_out,
        });
        return { went_out };
      },
    );
  };
}
