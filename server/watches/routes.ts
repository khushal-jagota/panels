import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { list_viewer } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import { ask_for_test, list, remove, save, show, switch_script } from './data.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  function actor(request: FastifyRequest) {
    const who = services.identity(request).principal;
    if (who.kind === 'reviewer')
      throw new PlannerError('agent_forbidden', 'An agent that reviews has no scripts.');
    if (who.kind === 'subagent')
      throw new PlannerError('agent_forbidden', 'A sub-agent has no scripts.');
    return who;
  }
  /** The User sees each script and can turn it on or off or delete it. The rest belongs to its agent. */
  function agent(request: FastifyRequest) {
    const who = actor(request);
    if (who.kind === 'owner')
      throw new PlannerError('agent_forbidden', 'A script belongs to a Manager or a Worker.');
    return who;
  }
  type Item = { Params: { script: string } };
  const path = '/watches/:script';
  app.get('/watches', async (request) => {
    const who = list_viewer(actor(request), request.query);
    return database.read((sql) => list(sql, who));
  });
  app.get<Item>(path, async (request) => {
    const who = actor(request);
    return database.read((sql) => show(sql, who, request.params.script));
  });
  app.post<Item>(path, async (request, reply) => {
    const who = agent(request);
    const { body } = request;
    if (!dictionaryBody(body, reply)) return;
    return database.write((tx) => save(tx, who, request.params.script, body, clock.nowUnix()));
  });
  app.post<Item>(path + '/test', async (request, reply) => {
    const who = agent(request);
    const { body } = request;
    if (!dictionaryBody(body, reply)) return;
    if (body.memory != null && !is_record(body.memory))
      throw new PlannerError('validation', 'The memory for a test must be a JSON object.');
    const memory = body.memory == null ? null : JSON.stringify(body.memory);
    return database.write((tx) =>
      ask_for_test(tx, who, request.params.script, memory, clock.nowUnix()),
    );
  });
  app.post<Item>(path + '/switch', async (request, reply) => {
    const who = actor(request);
    const { body } = request;
    if (!dictionaryBody(body, reply)) return;
    const { on } = body;
    if (typeof on !== 'boolean') throw new PlannerError('validation', 'Say if the script is on.');
    return database.write((tx) =>
      switch_script(tx, who, request.params.script, on, clock.nowUnix()),
    );
  });
  app.delete<Item>(path, async (request) => {
    const who = actor(request);
    return database.write((tx) => remove(tx, who, request.params.script));
  });
};
