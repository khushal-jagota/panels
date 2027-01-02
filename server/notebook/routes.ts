import type { FastifyPluginAsync, FastifyReply } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { is_record } from '../core/records.ts';
import { read_answer } from '../database_readers/index.ts';
import { NOTEBOOK_READS, read_question, type AskedNotebook } from './questions.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const send = async (reply: FastifyReply, asked: AskedNotebook) => {
    const body = await read_answer(services, 'notebook', asked, 'short');
    return reply.type('application/json; charset=utf-8').send(body);
  };
  for (const read of Object.keys(NOTEBOOK_READS)) {
    app.get(`/notebook/${read}`, ({ query }, reply) =>
      send(reply, { read, question: read_question(is_record(query) ? query.question : null) }),
    );
    // A long question stands in the body. `core/http/body_reads.ts` says that it changes nothing.
    app.post(`/notebook/${read}`, ({ body }, reply) => send(reply, { read, question: body }));
  }
};
