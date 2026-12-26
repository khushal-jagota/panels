import type { FastifyPluginAsync } from 'fastify';
import { dirname, resolve } from 'node:path';
import type { AreaServices } from '../core/authority/register.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { read_stage_example } from './example.ts';
import {
  answer_proposal_message,
  read_message_stage,
  read_proposal_messages,
  remove_proposal_message,
} from './messages.ts';

type Message = { Params: { message_id: string } };
export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock, config } = services;
  app.get<{ Params: { worker_type: string } }>(
    '/worker-types/:worker_type/proposal-messages',
    (request) => ({ messages: read_proposal_messages(database, request.params.worker_type) }),
  );
  app.get<{ Params: { worker_type: string; stage: string } }>(
    '/worker-types/:worker_type/stages/:stage/example',
    (request) => database.read((sql) => read_stage_example(sql, request.params)),
  );
  app.get<Message>('/proposal-messages/:message_id', (request) =>
    database.read((sql) => read_message_stage(sql, request.params.message_id)),
  );
  app.post<Message>('/proposal-messages/:message_id/answer', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    return answer_proposal_message(database, request.params.message_id, request.body, {
      now: clock.nowUnix(),
      database_parent: dirname(resolve(config.db_path)),
      author: services.identity(request).principal,
    });
  });
  app.delete<Message>('/proposal-messages/:message_id', (request) => {
    remove_proposal_message(database, request.params.message_id);
    return { message_id: request.params.message_id, deleted: true };
  });
};
