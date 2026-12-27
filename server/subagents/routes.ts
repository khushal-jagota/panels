import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { Subagents } from './index.ts';

function text(body: unknown, name: string): string {
  const value = is_record(body) ? body[name] : undefined;
  if (typeof value !== 'string') throw new PlannerError('validation', `${name} must be text.`);
  return value;
}
function optional_text(body: unknown, name: string): string | null {
  return is_record(body) && body[name] != null ? text(body, name) : null;
}

export function create_subagent_routes(subagents: Subagents): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    type Item = { Params: { subagent_id: string } };
    app.get('/subagents', (request) => subagents.list(services.identity(request)));
    app.post('/subagents', async (request, reply) => {
      const { body } = request;
      const { subagent_id, name } = await subagents.start(services.identity(request), {
        program: text(body, 'program'),
        model: optional_text(body, 'model') ?? '',
        reasoning_effort: optional_text(body, 'reasoning_effort'),
        account_id: optional_text(body, 'account_id'),
        title: text(body, 'title'),
        task: text(body, 'task'),
      });
      return reply.code(201).send({ subagent_id, name });
    });
    app.post<Item>('/subagents/:subagent_id/message', async (request) => {
      const { subagent_id } = request.params;
      await subagents.message(services.identity(request), subagent_id, text(request.body, 'text'));
      return { subagent_id };
    });
    app.post<Item>('/subagents/:subagent_id/stop', async (request) => {
      const { subagent_id } = request.params;
      await subagents.stop_one(services.identity(request), subagent_id);
      return { subagent_id };
    });
  };
}
