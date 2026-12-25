/**
 * The one way from an agent of a machine to its connections. The home answers while it is near. The
 * copy answers if the home is away or did not take the request, and the agent does not see which.
 */
import { PlannerError } from '../../core/contracts.ts';
import { NO_ANSWER } from '../contracts.ts';
import type { ActionRequest, ActionResult } from '../contracts.ts';
import type { MachineConnections } from './machine.ts';
import { WAITS_FOR_HOME } from './machine.ts';

/** What the home tells about a request that it did not finish. */
export type HomeFault =
  /** It did nothing, or the request did not reach it. */
  | 'not_taken'
  /** It answered with a refusal. */
  | 'refused'
  /** The request went out and no answer came back. */
  | 'no_answer';
export interface DoneAlone {
  at: number;
  conversation_id: string;
  account_id: string;
  tool: string | null;
}
export interface MachineDoorOptions {
  readonly near: () => Promise<boolean>;
  readonly copy: Pick<MachineConnections, 'run' | 'list' | 'tools' | 'has_copy' | 'account_id'>;
  readonly fault: (error: unknown) => HomeFault;
  /** Tells the agent when the home is back. More than one call for the same thing tells it once. */
  readonly wake: (conversation_id: string, account_id: string) => Promise<void>;
  /** For the log of the home. */
  readonly note: (done: DoneAlone) => void;
  readonly now?: () => number;
}
type AtHome<T> = () => Promise<T>;

export class MachineDoor {
  private readonly options: MachineDoorOptions;
  constructor(options: MachineDoorOptions) {
    this.options = options;
  }
  async run<T>(
    conversation_id: string,
    request: ActionRequest,
    at_home: AtHome<T>,
  ): Promise<T | ActionResult> {
    const { copy, near, fault } = this.options;
    if (await near()) {
      try {
        return await at_home();
      } catch (error) {
        const kind = fault(error);
        if (kind === 'refused' || !copy.has_copy()) throw error;
        if (kind === 'no_answer') {
          // A change can have happened, and nothing does it a second time.
          const read = await copy.run(request, true).catch(() => null);
          if (read === null) throw error;
          return read;
        }
      }
    }
    if (!copy.has_copy()) return await at_home();
    const answer = (await copy.run(request))!;
    const account_id = copy.account_id(request.account);
    if (answer.state === 'failed' && answer.code === WAITS_FOR_HOME)
      await this.options.wake(conversation_id, account_id);
    else if (answer.state === 'done' || answer.code === NO_ANSWER)
      this.options.note({
        at: (this.options.now ?? Date.now)(),
        conversation_id,
        account_id,
        tool: request.tool,
      });
    return answer;
  }
  /** The list of accounts, or the tools of one account. */
  async look<T>(
    from_copy: (copy: MachineDoorOptions['copy']) => unknown,
    at_home: AtHome<T>,
  ): Promise<unknown> {
    const { copy, near, fault } = this.options;
    if (!copy.has_copy()) return await at_home();
    if (await near()) {
      try {
        return await at_home();
      } catch (error) {
        if (fault(error) === 'refused') throw error;
      }
    }
    return await from_copy(copy);
  }
}
/** For a command that only the home can do, such as a file or a sign-in. */
export const only_at_home = (): PlannerError =>
  new PlannerError(
    'validation',
    'Nothing was sent. The home of Regular Staff is away, and only the home can do this. Do your other work, and try it again later.',
  );
