import type { FastifyPluginAsync } from 'fastify';
import type { AreaServices } from '../../../core/authority/register.ts';
import { PlannerError } from '../../../core/contracts.ts';
import { HttpError } from '../../../core/http/errors.ts';
import { Vault } from '../../vault.ts';
import { private_body, read_private_body } from '../routes.ts';
import * as actions from './actions.ts';
import { connection_key_requests } from './data.ts';
import type { CredentialRequestOperations } from './service.ts';

export function createCredentialRequestRoutes(
  operations: CredentialRequestOperations | null,
): FastifyPluginAsync<AreaServices> {
  return async (app, services) => {
    // Private parsing never reflects plaintext or malformed secret input in an error.
    app.removeAllContentTypeParsers();
    app.addContentTypeParser('*', { parseAs: 'buffer' }, (_request, raw, done) => {
      done(null, raw);
    });
    const vault = new Vault(services.database, services.config.db_path, () =>
      services.clock.nowUnix(),
    );
    const active = (): CredentialRequestOperations => {
      if (operations === null) throw new HttpError(503, 'the conversation system is unavailable');
      return operations;
    };
    app.post('/credentials/requests', async (request) => {
      const current = active();
      const ctx = services.identity(request);
      const raw = read_private_body(request.body);
      const origin = ctx.conversationId;
      if (origin === null)
        throw new PlannerError(
          'agent_forbidden',
          'credential requests require the employee conversation identity',
        );
      const { database, core } = current.runtime;
      database.read((sql) => actions.origin_conversation(sql, ctx));
      return await current.shield_operation(async () => {
        const [body, attempt] = await core.record_events_transaction(origin, (tx) =>
          actions.create(tx, raw, { ctx, now: current.runtime.now(), vault }),
        );
        return await current.dispatch(body.request_id, attempt);
      });
    });
    app.get<{ Params: { request_id: string } }>(
      '/credentials/requests/:request_id',
      async (request) =>
        services.database.read((sql) =>
          connection_key_requests.read(sql, request.params.request_id),
        ),
    );
    app.post<{ Params: { request_id: string } }>(
      '/credentials/requests/:request_id/save',
      async (request) => {
        const current = active();
        const { principal } = services.identity(request);
        const { name, value, expected_revision } = private_body(request.body, [
          'name',
          'value',
          'expected_revision',
        ]);
        const given = { principal, name, value, expected_revision };
        return await current.save(request.params.request_id, given, vault);
      },
    );
    for (const [action, run] of [
      ['reject', 'reject'],
      ['review', 'review'],
      ['retry-delivery', 'retry'],
    ] as const)
      app.post<{ Params: { request_id: string } }>(
        `/credentials/requests/:request_id/${action}`,
        async (request) =>
          active()[run](request.params.request_id, services.identity(request).principal),
      );
  };
}
