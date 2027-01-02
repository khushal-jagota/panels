/** The way of our own reading to one account. It needs the approval of the account, and no agent. */
import { PlannerError } from '../../core/contracts.ts';
import type { BuiltInScript } from '../../connections/contracts.ts';
import type { ConnectionOperations } from '../../connections/service.ts';
import type { AccountRow } from '../data/accounts.ts';
import type { Speak } from '../services/contracts.ts';

/** The name that Connections approves, and that a person reads at the account. */
export const CALENDAR: BuiltInScript = { built_in: 'calendar', name: 'Calendar' };
export type CalendarConnections = Pick<ConnectionOperations, 'run' | 'accounts' | 'permissions'>;

export function speak_for(
  connections: CalendarConnections,
  { account_id, outside_person }: Pick<AccountRow, 'account_id' | 'outside_person'>,
): Speak {
  const failed = (message: string) =>
    ({ state: 'failed', code: 'not_allowed', message, status: null, headers: {} }) as const;
  const name = connections.accounts.read(account_id).name;
  return {
    own_address: [outside_person, name].find((one) => one?.includes('@')) ?? null,
    async request({ tool, input }) {
      try {
        const answer = await connections.run(CALENDAR, { account: account_id, tool, input });
        return answer.state === 'waiting' ? failed('This needs a yes of the User.') : answer;
      } catch (error) {
        if (error instanceof PlannerError) return failed(error.message);
        throw error;
      }
    },
  };
}
