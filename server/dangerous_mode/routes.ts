import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { read_dangerous_mode, write_dangerous_mode } from './data.ts';

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  app.get('/dangerous-mode', () => services.database.read(read_dangerous_mode));
  app.put(
    '/dangerous-mode',
    {
      schema: {
        body: {
          type: 'object',
          required: ['enabled'],
          additionalProperties: false,
          properties: { enabled: { type: 'boolean' } },
        },
      },
    },
    async (request) => {
      const caller = services.identity(request).principal;
      if (caller.kind !== 'owner')
        throw new PlannerError('agent_forbidden', 'Only the User can change Dangerous mode', {
          principal_kind: caller.kind,
        });
      const { enabled } = request.body as { enabled: boolean };
      const saved = services.database.write((tx) =>
        write_dangerous_mode(tx, enabled, services.clock.nowUnix()),
      );
      try {
        await services.conversationSystem?.settle_permission_asks_for_dangerous_mode?.();
      } catch (error) {
        console.error('dangerous mode settle failed', error);
      }
      return saved;
    },
  );
};
