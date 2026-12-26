import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { AgentAccessResponse, ProgramAccess } from './contracts.ts';
import { has_a_choice } from '../shared/agentAccess.ts';
import { choose_program_access, read_agent_access } from './index.ts';
import { a_program_asks_first, page_access_version } from './pages.ts';
import { read_program_settings } from './settings.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  const read = (): AgentAccessResponse => ({ programs: database.read(read_program_settings) });
  function only_the_user(request: FastifyRequest): void {
    const { kind } = services.identity(request).principal;
    if (kind !== 'owner')
      throw new PlannerError(
        'agent_forbidden',
        'Only the User can change the access of an agent program',
        { principal_kind: kind },
      );
  }
  app.get('/agent-access', read);
  // Each window asks this: while a program asks first, a text shows an outside picture as a link.
  // It also forgets the HTML that it holds when the version changes.
  app.get('/agent-access/asks-first', () =>
    database.read((sql) => ({
      asks_first: a_program_asks_first(sql),
      version: page_access_version(sql),
    })),
  );
  app.put(
    '/agent-access',
    {
      schema: {
        body: {
          type: 'object',
          required: ['programs'],
          additionalProperties: false,
          properties: {
            programs: {
              type: 'object',
              minProperties: 1,
              additionalProperties: { enum: ['full', 'ask_first'] },
            },
          },
        },
      },
    },
    async (request) => {
      only_the_user(request);
      const { programs } = request.body as { programs: Record<string, ProgramAccess> };
      database.write((tx) => choose_program_access(tx, programs, clock.nowUnix()));
      let waits_for_next_message: AgentAccessResponse['waits_for_next_message'] = {};
      try {
        waits_for_next_message =
          (await services.conversationSystem?.apply_program_access?.()) ?? {};
      } catch (error) {
        console.error('full access settle failed', error);
      }
      return { ...read(), waits_for_next_message };
    },
  );

  // An iPhone app from before the list of programs has one switch for all of them.
  app.get('/dangerous-mode', () => ({
    enabled: database
      .read(read_agent_access)
      .filter(has_a_choice)
      .every(({ access }) => access === 'full'),
    changed_at: null,
  }));
  app.put('/dangerous-mode', (request) => {
    only_the_user(request);
    throw new PlannerError(
      'validation',
      'Update the app to change this. Each agent program now has its own choice.',
    );
  });
};
