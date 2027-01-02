import type { FastifyPluginAsync, FastifyRequest } from 'fastify';
import type { AreaServices } from '../core/authority/register.ts';
import { require_user_rights } from '../core/authority/user_rights.ts';
import { PlannerError } from '../core/contracts.ts';
import { KNOWN_BACKEND_INSTANCE_IDS } from '../drivers/built_in_manifests.ts';
import type { UsageHttpRuntime } from '../conversation/usage/contracts.ts';
import { fresh_account_list } from './account_list.ts';
import { dictionaryBody } from '../list_reads/http.ts';
import {
  add_account,
  change_account,
  list_accounts,
  list_removed_accounts,
  type AgentAccount,
} from './index.ts';
import { account_use, remove_account } from './removal.ts';
import { close_removal_notice, list_removal_notices } from './removal_notices.ts';

const account_json = ({ account_id, program, name, is_default }: AgentAccount) => ({
  account_id,
  program,
  name,
  is_default,
});

export const routes: FastifyPluginAsync<AreaServices> = async (app, services) => {
  const { database, clock } = services;
  type OneAccount = { Params: { account_id: string } };
  const require_user = (request: FastifyRequest) =>
    require_user_rights(services, request, 'Only the User or The Boss can change an account');
  const text = (body: Record<string, unknown>, key: string) => {
    const value = body[key];
    if (typeof value !== 'string') throw new PlannerError('validation', `${key} must be text`);
    return value;
  };

  app.get('/agent-accounts', () =>
    database.read((sql) => ({
      accounts: KNOWN_BACKEND_INSTANCE_IDS.flatMap((program) =>
        list_accounts(sql, program).map(account_json),
      ),
      removed_accounts: KNOWN_BACKEND_INSTANCE_IDS.flatMap((program) =>
        list_removed_accounts(sql, program).map(({ account_id, name }) => ({
          account_id,
          program,
          name,
        })),
      ),
      removal_notices: list_removal_notices(sql),
    })),
  );
  app.post('/agent-accounts', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    require_user(request);
    const program = text(request.body, 'program');
    const name = text(request.body, 'name');
    const present = request.body.present_name;
    return database.write((tx) => {
      const accounts = list_accounts(tx, program);
      if (accounts.length === 1) {
        if (typeof present !== 'string' || !present.trim())
          throw new PlannerError(
            'validation',
            'Name the existing account too. In the command, use --present-name <NAME>.',
          );
        change_account(tx, accounts[0]!.account_id, { name: present });
      } else if (present != null) {
        throw new PlannerError(
          'validation',
          'The accounts changed. Check the list before adding another account.',
        );
      }
      return account_json(add_account(tx, { program, name, now: clock.nowUnix() }));
    });
  });
  app.patch<OneAccount>('/agent-accounts/:account_id', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    require_user(request);
    const { name, is_default, ...more } = request.body;
    if (Object.keys(more).length > 0 || (name === undefined) === (is_default !== true))
      throw new PlannerError('validation', 'Send a new name, or is_default true.');
    const change =
      name === undefined ? { is_default: true as const } : { name: text(request.body, 'name') };
    return database.write((tx) =>
      account_json(change_account(tx, request.params.account_id, change)),
    );
  });
  app.get<OneAccount>('/agent-accounts/:account_id/use', (request) =>
    database.read((sql) => account_use(sql, request.params.account_id)),
  );
  app.post<OneAccount>('/agent-accounts/:account_id/remove', (request, reply) => {
    if (!dictionaryBody(request.body, reply)) return;
    require_user(request);
    const { new_default, ...more } = request.body;
    if (Object.keys(more).length > 0)
      throw new PlannerError('validation', 'Send only new_default.');
    remove_account(
      { database, conversations: services.conversationSystem },
      {
        account_id: request.params.account_id,
        new_default: new_default == null ? null : text(request.body, 'new_default'),
        principal: services.identity(request).principal,
        now: clock.nowUnix(),
      },
    );
    return {};
  });
  app.post<{ Params: { notice_id: string } }>(
    '/agent-accounts/removal-notices/:notice_id/close',
    (request) => {
      require_user(request);
      database.write((tx) => close_removal_notice(tx, request.params.notice_id, clock.nowUnix()));
      return {};
    },
  );
};

/** The one refresh that an agent can start. It answers with the accounts and their figures. */
export const refresh_route =
  (runtime: UsageHttpRuntime): FastifyPluginAsync<AreaServices> =>
  async (app, { database, clock }) => {
    app.post('/agent-accounts/refresh', (request) =>
      fresh_account_list(runtime, database, request, () => clock.now().getTime()),
    );
  };
