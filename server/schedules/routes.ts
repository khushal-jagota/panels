import { control } from './control.ts';
import { read_answer } from '../database_readers/index.ts';
import type { FastifyPluginAsync, FastifyRequest, FastifyReply } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { list_viewer } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { discover_ticket_model } from '../tickets/routes.ts';
import { reuses_saved_model, ticket_input } from './tickets.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { details } from './rows.ts';
import { save, schedule, stop } from './data.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  function schedule_actor(request: FastifyRequest) {
    const who = services.identity(request).principal;
    if (who.kind === 'reviewer' || who.kind === 'subagent')
      throw new PlannerError('agent_forbidden', 'Reviewers and sub-agents have no schedules.');
    return who;
  }
  function actor(request: FastifyRequest) {
    const who = schedule_actor(request);
    if (who.kind !== 'manager' && who.kind !== 'chief')
      throw new PlannerError(
        'agent_forbidden',
        'Only a Manager or The Boss can use its schedules.',
      );
    return who;
  }
  async function list(request: FastifyRequest, reply: FastifyReply, charts_only: boolean) {
    const actor = list_viewer(schedule_actor(request), request.query);
    const gone = new AbortController();
    reply.raw.once('close', () => gone.abort());
    const body = await read_answer(
      services,
      'schedules',
      { actor, charts_only },
      'long',
      gone.signal,
    );
    return reply.type('application/json; charset=utf-8').send(body);
  }
  app.get('/schedules/list/charts', (request, reply) => list(request, reply, true));
  app.post('/schedules/edit/control', async (request, reply) => {
    const who = schedule_actor(request);
    const body = request.body;
    if (!dictionaryBody(body, reply)) return;
    database.write((tx) => control(tx, who, body, clock.nowUnix()));
    return { ok: true };
  });
  app.get('/schedules', (request, reply) => list(request, reply, false));
  type Item = { Params: { name: string } };
  const path = '/schedules/:name';
  app.get<Item>(path, async (request) => {
    const caller = actor(request);
    return database.read((sql) => details(schedule(sql, caller, request.params.name)));
  });
  for (const method of ['POST', 'PATCH'] as const)
    app.route<Item>({
      method,
      url: path,
      handler: async (request, reply) => {
        const caller = actor(request);
        const body = request.body;
        if (!dictionaryBody(body, reply)) return;
        const edit = method === 'PATCH';
        const name = request.params.name;
        if (is_record(body.ticket)) {
          const prior = edit
            ? database.read((sql) => details(schedule(sql, caller, name)).ticket)
            : null;
          const input = ticket_input(body.ticket, prior);
          const discovered = reuses_saved_model(input, prior)
            ? input
            : await discover_ticket_model(database, input);
          if (discovered !== input)
            body.ticket = {
              ...body.ticket,
              employee_launch_model: discovered.employee_launch_model,
            };
        }
        return database.write((tx) => save(tx, caller, name, body, clock.nowUnix(), edit));
      },
    });
  app.delete<Item>(path, async (request) => {
    const caller = actor(request);
    return database.write((tx) => stop(tx, caller, request.params.name));
  });
};
