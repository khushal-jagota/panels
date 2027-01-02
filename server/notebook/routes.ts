import type { FastifyPluginAsync, FastifyReply, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { is_record } from '../core/records.ts';
import { read_answer } from '../database_readers/index.ts';
import { bring_in, type Planned } from './bring_in.ts';
import { is_long, NOTEBOOK_READS, read_question } from './questions.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const send = async (
    request: FastifyRequest,
    reply: FastifyReply,
    read: string,
    question: unknown,
  ) => {
    const asked = { read, question, viewer: services.identity(request).who };
    const lane = is_long(read) ? 'long' : 'short';
    const body = await read_answer(services, 'notebook', asked, lane);
    return reply.type('application/json; charset=utf-8').send(body);
  };
  for (const read of Object.keys(NOTEBOOK_READS)) {
    app.get(`/notebook/${read}`, (request, reply) =>
      send(
        request,
        reply,
        read,
        read_question(is_record(request.query) ? request.query.question : null),
      ),
    );
    // A long question stands in the body. `core/http/body_reads.ts` says that it changes nothing.
    app.post(`/notebook/${read}`, (request, reply) => send(request, reply, read, request.body));
  }
  app.post('/notebook/bring-in', async (request) => {
    const { who, for_whom } = services.identity(request);
    const asked = { read: 'plan_bring_in', question: request.body, viewer: who };
    const plan = await read_answer(services, 'notebook', asked, 'long');
    return bring_in(services.things!, { who, for_whom }, JSON.parse(plan.toString()) as Planned);
  });
};
