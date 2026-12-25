import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import type { AgentAccessResponse, ProgramAccess } from './contracts.ts';
import { choose_program_access, has_a_choice, read_agent_access } from './index.ts';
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
      try {
        await services.conversationSystem?.settle_permission_asks_for_full_access?.();
      } catch (error) {
        console.error('full access settle failed', error);
      }
      return read();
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
