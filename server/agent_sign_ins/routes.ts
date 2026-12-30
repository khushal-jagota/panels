import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { AgentSignIns } from './index.ts';

export function create_agent_sign_in_routes(
  sign_ins: AgentSignIns,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    const require_person = (request: FastifyRequest): void => {
      if (!['owner', 'chief'].includes(services.identity(request).principal.kind))
        throw new PlannerError(
          'agent_forbidden',
          'Only the User or The Boss can change the sign-ins of the home.',
        );
    };
    const field = (request: FastifyRequest, name: string): unknown =>
      is_record(request.body) ? request.body[name] : undefined;
    app.get('/agent-sign-ins', async () => ({ sign_ins: sign_ins.list() }));
    app.post<{ Params: { backend_key: string } }>(
      '/agent-sign-ins/:backend_key/start',
      async (request) => {
        require_person(request);
        const another_account = field(request, 'another_account') === true;
        return { address: await sign_ins.start(request.params.backend_key, { another_account }) };
      },
    );
    app.post<{ Params: { backend_key: string } }>(
      '/agent-sign-ins/:backend_key/finish',
      async (request) => {
        require_person(request);
        const return_address = field(request, 'return_address');
        if (typeof return_address !== 'string')
          throw new PlannerError('validation', 'return_address is required.');
        return sign_ins.finish(request.params.backend_key, return_address.trim());
      },
    );
    app.post<{ Params: { backend_key: string } }>(
      '/agent-sign-ins/:backend_key/key',
      async (request) => {
        require_person(request);
        const key = field(request, 'key');
        if (typeof key !== 'string') throw new PlannerError('validation', 'key is required.');
        return sign_ins.save_key(request.params.backend_key, key);
      },
    );
    app.delete<{ Params: { backend_key: string } }>(
      '/agent-sign-ins/:backend_key',
      async (request, reply) => {
        require_person(request);
        await sign_ins.sign_out(request.params.backend_key);
        return reply.code(204).send();
      },
    );
  };
}
