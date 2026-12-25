/** The Fly account of a person, joined to Connections. Only here does a Fly login reach a box. */
import { fly_boxes } from '../cloud/host/fly/index.ts';
import { BoxRefusal } from '../cloud/host/contracts.ts';
import type { BoxSeller } from '../cloud/host/contracts.ts';
import type { ForTheHomeOnly, ServiceProgram } from '../connections/contracts.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import { PlannerError } from '../core/contracts.ts';
import { boxes_key, FlySignIn } from './sign_in.ts';

const SCRIPT = { built_in: 'cloud_computers', name: 'Cloud computers for Tickets' };
const LOOK = 'look_at_cloud_computers';
const CHANGE = 'change_cloud_computers';
const SIGN_IN_ENDED = 'The sign-in to Fly.io ended. The User must sign in again.';

export interface FlyAccountsOptions {
  readonly task_count: ForTheHomeOnly['task_count'];
  /** False while the cloud is off and no account is connected. */
  readonly can_sign_in: () => boolean;
  /** A stand-in for Fly in a test. */
  readonly sign_in?: FlySignIn;
}
export function fly_program({
  task_count,
  can_sign_in,
  sign_in = new FlySignIn(),
}: FlyAccountsOptions): ServiceProgram {
  return {
    tools: [
      {
        ...{ tool: LOOK, effect: 'read', input_schema: { type: 'object' } },
        description: 'See the cloud computers of Regular Staff.',
      },
      {
        ...{ tool: CHANGE, effect: 'change', input_schema: { type: 'object' } },
        description: 'Make, use and delete cloud computers.',
      },
    ],
    use_instead: 'Only Regular Staff itself uses this account.',
    send: async () => {
      throw new Error('No agent can ask for an action at Fly.');
    },
    async login_works(login) {
      const works = await sign_in.login_works(login);
      if (works === null) throw new Error('Fly.io did not answer.');
      return works;
    },
    sign_in: {
      async start(entered) {
        if (!can_sign_in())
          throw new PlannerError('validation', 'Cloud computers are off in this home.');
        const email = entered?.email?.trim().toLowerCase();
        if (!email) throw new PlannerError('validation', 'Enter an email address.');
        const attempt = await sign_in.start(email);
        return {
          ...attempt,
          async poll() {
            const answer = await attempt.poll();
            return answer.state === 'approved' ? { ...answer, person: email } : answer;
          },
        };
      },
      end: (login) => sign_in.end_login(login),
    },
    for_the_home_only: {
      service_name: 'Fly.io cloud computers',
      script: SCRIPT,
      // Half the life of a login, so that a day without an answer of Fly still leaves time.
      renew_after_seconds: 12 * 60 * 60,
      renew: (login) => sign_in.renew(login),
      task_count,
      billing_address: 'https://fly.io/dashboard/personal/billing',
    },
  };
}
/** The boxes of one connected account. Each request asks Connections for the login again. */
export function boxes_of_accounts(
  connections: Pick<ConnectionOperations, 'use'>,
  address?: string,
): (account_id: string) => BoxSeller {
  return (account_id) =>
    fly_boxes({
      address,
      async use(request) {
        const used = await connections.use(
          SCRIPT,
          {
            ...{ account_id, tools: [CHANGE], input: {} },
            ...{ after_allow: 'agent_repeats_it', sign_in_reason: 'For cloud computers' },
          },
          async (login) => {
            try {
              return { signed_in: true, value: await request(boxes_key(login)) };
            } catch (error) {
              if (!(error instanceof BoxRefusal && error.kind === 'login_ended')) throw error;
              return {
                signed_in: false,
                pass_on() {
                  throw error;
                },
              };
            }
          },
        );
        if (used.state === 'done') return used.value;
        throw new BoxRefusal('login_ended', SIGN_IN_ENDED);
      },
    });
}
