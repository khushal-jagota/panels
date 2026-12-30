/** The ways of a service whose own program needs the login too: a short code, or one key. */
import { randomUUID } from 'node:crypto';
import { PlannerError } from '../../../core/contracts.ts';
import type { ServiceProgram } from '../../contracts.ts';
import type { ConnectorClient } from '../../connector/client.ts';
import type { Permissions } from '../../permissions/index.ts';
import type { AccountRow } from '../data.ts';
import type { Logins } from '../logins.ts';
import type { NewLogin, StartedSignIn, WaysToSignIn } from './contracts.ts';

const SHORT_CODE = 'short_code';

export interface ProgramWaysRuntime {
  readonly client: ConnectorClient;
  readonly permissions: Pick<Permissions, 'for_regular_staff'>;
  readonly logins: Pick<Logins, 'open_own' | 'own_login'>;
  now(): number;
}
export function program_ways(
  { client, permissions, logins, now }: ProgramWaysRuntime,
  program: ServiceProgram,
): WaysToSignIn {
  const home_only = program.for_the_home_only;
  /** The connector gets a copy, so that the tools of the list work too. */
  const adopt = async (
    service: string,
    auth_type: string,
    login: string,
    person?: string,
  ): Promise<NewLogin> => ({
    ...{ connector_service: service, mcp_address: null, setup: null },
    login_id: home_only ? null : (await client.connect_with_key(service, { apiKey: login })).id,
    ...{ person, auth_type, own_login: login },
  });
  const end = async (
    row: Pick<AccountRow, 'auth_type' | 'sealed_login'>,
  ): Promise<boolean | null> => {
    const login = row.auth_type === SHORT_CODE ? logins.own_login(row) : null;
    return login === null ? null : await program.sign_in.end(login);
  };
  return {
    // The program cannot use a login that the connector makes in its own way.
    offered: (ways) => ways.filter(({ type }) => type === 'api_key'),
    async start({ service, setup }): Promise<StartedSignIn> {
      const attempt = await program.sign_in.start(setup);
      const { user_code, sign_in_url, expires_at } = attempt;
      return {
        started: { attempt_id: randomUUID(), sign_in_url, user_code, expires_at },
        oauth_state: null,
        home_follows: true,
        async poll() {
          const answer = await attempt.poll();
          if (answer.state === 'approved')
            return {
              state: 'approved',
              login: await adopt(service, SHORT_CODE, answer.login, answer.person),
            };
          if (answer.state === 'waiting') return answer;
          return answer.state === 'failed' && expires_at <= now()
            ? { ...answer, state: 'timed_out' }
            : answer;
        },
      };
    },
    async connect({ service, auth_type, fields }) {
      if (auth_type !== 'api_key')
        throw new PlannerError('validation', 'This service takes a key.');
      return await adopt(service, auth_type, fields.apiKey ?? '');
    },
    async works(row) {
      const read = program.tools.find(({ effect }) => effect === 'read')!;
      const { login } = logins.open_own(
        await permissions.for_regular_staff(row.account_id, [read.tool], {}, row),
      );
      return await program.login_works(login);
    },
    end,
    can_end: ({ auth_type }) => auth_type === SHORT_CODE,
    async end_replaced(row) {
      if (!program.sign_in.end_can_end_others) await end(row);
    },
    ...(home_only && { renew: (login: string) => home_only.renew(login) }),
  };
}
