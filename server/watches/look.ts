/** One look: runs the script and does what its helpers ask. It changes nothing in the home. */
import type { OwnedAreaContext } from '../core/authority/register.ts';
import { read_answer } from '../database_readers/index.ts';
import { is_record } from '../core/records.ts';
import { PlannerError, type RequestContext } from '../core/contracts.ts';
import { SIGNED_OUT } from '../connections/contracts.ts';
import { SmallAgentFailed, type AskSmallAgent } from '../small_agent/index.ts';
import type { SmallAgentQuestion } from '../small_agent/index.ts';
import { script_fault, type ScriptAnswer, type ScriptRunner } from '../script_runner/index.ts';
import type { ConnectionOperations } from '../connections/service.ts';
import {
  FAULT_CHARACTERS,
  LONGEST_PAUSE_SECONDS,
  LOOK_LIMITS,
  PAUSE_SECONDS,
} from './configuration.ts';
import type { GoodLook, Look, LookContext, WatchFaultCode, WatchReads } from './contracts.ts';
import { HELPER_FAULTS, look_fault, OUR_FAULT } from './logic/faults.ts';

export type WatchConnections = Pick<ConnectionOperations, 'run'> & {
  readonly accounts: Pick<ConnectionOperations['accounts'], 'find'>;
};
export interface LookRequest {
  /** The key for `cancel`. */
  run_id: string;
  script: {
    legacy_account_id?: string | null;
    script_id: string;
    name: string;
    sha256: string;
    text: string;
  };
  /** On the timer there is no conversation, so no card can appear. */
  caller: RequestContext;
  context: LookContext;
  bindings?: import('./hired.ts').Hired['bindings'];
}
function pause_seconds(retry_after: string | undefined, now: number): number {
  const date = retry_after === undefined ? NaN : Date.parse(retry_after) / 1000 - now;
  const seconds = /^\d+$/.test(retry_after ?? '') ? Number(retry_after) : Math.ceil(date);
  return Math.min(
    LONGEST_PAUSE_SECONDS,
    Number.isFinite(seconds) && seconds > 0 ? seconds : PAUSE_SECONDS,
  );
}
export class Looks {
  private readonly services: Pick<OwnedAreaContext, 'database' | 'readers'>;
  private readonly runner: ScriptRunner;
  private readonly connections: WatchConnections | undefined;
  private readonly small_agent: AskSmallAgent | undefined;
  private readonly now: () => number;
  /** All scripts on an account wait when its service asks for a pause. */
  private readonly pauses = new Map<string, number>();
  constructor(parts: {
    services: Pick<OwnedAreaContext, 'database' | 'readers'>;
    runner: ScriptRunner;
    connections: WatchConnections | undefined;
    small_agent: AskSmallAgent | undefined;
    now: () => number;
  }) {
    this.services = parts.services;
    this.runner = parts.runner;
    this.connections = parts.connections;
    this.small_agent = parts.small_agent;
    this.now = parts.now;
  }
  cancel(run_id: string): void {
    this.runner.cancel(run_id);
  }
  /** The end of the longest pause among these accounts, or null. */
  paused_until(accounts: readonly string[]): number | null {
    const until = Math.max(0, ...accounts.map((account) => this.pauses.get(account) ?? 0));
    return until > this.now() ? until : null;
  }
  async look({ run_id, script, caller, context, bindings }: LookRequest): Promise<Look> {
    const reads: WatchReads = {};
    // These end the look, also when the script catches them. Its memory would skip news.
    let ended: Look | null = null;
    // Scripts can recover from ordinary helper errors. A final stop requires a clean look.
    let first_refusal: Look | null = null;
    const refuse = (code: WatchFaultCode, message: string, http_status: number | null = null) => {
      const fault = script_fault(code, {
        response_body: message.slice(0, FAULT_CHARACTERS),
        http_status,
      });
      first_refusal ??= { state: 'failed', fault: look_fault(fault), reads };
      return { fault };
    };
    const end = (
      code: 'signed_out' | 'needs_answer',
      message: string,
      next_step: string,
    ): ScriptAnswer => {
      ended ??= { state: 'failed', fault: { code, message, next_step }, reads };
      return refuse(code, message);
    };
    const pause = (until: number, service: string): ScriptAnswer => {
      const reason = `${service} asked for a pause.`;
      if (ended?.state !== 'failed') ended = { state: 'paused', until, reason, reads };
      return refuse('slow_down', reason, 429);
    };
    const failed_here = (code: 'service_failed' | 'small_agent_failed', error: unknown) => {
      console.error('a helper of a watching script failed', script.script_id, error);
      return refuse(code, OUR_FAULT);
    };
    const refused = (error: unknown): ScriptAnswer => {
      if (!(error instanceof PlannerError)) return failed_here('service_failed', error);
      if (error.code === 'update_in_progress') {
        ended ??= { state: 'interrupted', reads };
        return refuse('interrupted', error.message);
      }
      return refuse(
        error.code === 'agent_forbidden' ? 'not_allowed' : 'invalid_use',
        error.message,
      );
    };
    const read = async (values: Record<string, unknown>): Promise<ScriptAnswer> => {
      const { account, tool, input } = values;
      if (typeof account !== 'string' || typeof tool !== 'string' || !is_record(input))
        return refuse('invalid_use', 'Call read(account, tool, input).');
      const { connections } = this;
      if (!connections) return refuse('not_allowed', 'Connected services are not available here.');
      try {
        const { account_id, service, service_name } = connections.accounts.find(
          bindings && Object.hasOwn(bindings, account) ? bindings[account]!.account : account,
        );
        const until = this.paused_until([account_id]);
        if (until !== null) return pause(until, service_name);
        const seen = (reads[account_id] ??= { service, name: service_name, count: 0 });
        seen.count++;
        const answer = await connections.run(caller, {
          account: account_id,
          tool,
          input,
          only_reads: true,
          script: { script_id: script.script_id, name: script.name, sha256: script.sha256 },
        });
        if (answer.state === 'done') return { value: answer.result, counted: true };
        if (answer.state === 'waiting')
          return end(
            'needs_answer',
            `The User must allow ${tool} for this script.`,
            'The card waits in your chat. Test again after the answer.',
          );
        if (answer.code === SIGNED_OUT)
          return end(
            'signed_out',
            `${service_name} is signed out.`,
            `Ask the User to sign in with \`staff service request ${service}\`.`,
          );
        if (answer.status === 429) {
          const wait = this.now() + pause_seconds(answer.headers['retry-after'], this.now());
          this.pauses.set(account_id, wait);
          return pause(wait, service_name);
        }
        return refuse(
          'service_failed',
          `${service_name} refused ${tool}: ${answer.message}`,
          answer.status,
        );
      } catch (error) {
        return refused(error);
      }
    };
    const idle = async ({ minutes }: Record<string, unknown>): Promise<ScriptAnswer> => {
      if (typeof minutes !== 'number' || !Number.isSafeInteger(minutes) || minutes < 1)
        return refuse('invalid_use', 'Give idle_agents() a positive whole number of minutes.');
      try {
        const body = await read_answer(
          this.services,
          'idle_agents',
          { actor: caller.principal, minutes, now: this.now() },
          'long',
          stopped.signal,
        );
        return { value: JSON.parse(body.toString()), counted: true };
      } catch (error) {
        return refused(error);
      }
    };
    const stopped = new AbortController();
    const models = new Set<string>();
    const costs: (number | null)[] = [];
    const accounts = new Set<string>();
    const meter = (model: string, source: string) => {
      accounts.add(source);
      models.add(model);
      const index = costs.push(null) - 1;
      return (price: number) => {
        if (Number.isFinite(price) && price >= 0) costs[index] = price;
      };
    };
    const ask_agent = async (values: Record<string, unknown>): Promise<ScriptAnswer> => {
      if (!this.small_agent)
        return refuse('small_agent_failed', 'No small agent is available here.');
      try {
        return {
          value: await this.small_agent(
            {
              ...values,
              account_id: script.legacy_account_id ?? values.account_id,
            } as unknown as SmallAgentQuestion,
            stopped.signal,
            meter,
          ),
        };
      } catch (error) {
        if (error instanceof SmallAgentFailed) return refuse('small_agent_failed', error.message);
        return failed_here('small_agent_failed', error);
      }
    };
    try {
      const outcome = await this.runner.run({
        id: run_id,
        agent: { home: this.services.database, principal: caller.principal },
        text: script.text,
        context,
        limits: LOOK_LIMITS,
        deadline_monotonic: performance.now() / 1000 + LOOK_LIMITS.wall_seconds,
        helpers: new URL('./helpers.ts', import.meta.url),
        operations: { read, ask_agent, idle_agents: idle },
        fault_codes: HELPER_FAULTS,
        excerpt_characters: FAULT_CHARACTERS,
      });
      if (outcome.fault?.code === 'interrupted') return { state: 'interrupted', reads };
      const usage = {
        account: [...accounts].join(', ') || undefined,
        calls: costs.length,
        models: [...models],
        cost_usd: costs.reduce<number | null>(
          (sum, price) => (price === null || sum === null ? null : sum + price),
          0,
        ),
      };
      const result: Look =
        ended ??
        (!outcome.fault && (outcome.value as GoodLook).finished ? first_refusal : null) ??
        (outcome.fault
          ? { state: 'failed', fault: look_fault(outcome.fault), reads }
          : { state: 'good', good: outcome.value as GoodLook, reads });
      return { ...result, usage };
    } finally {
      // A script that ran out of time leaves no small agent behind.
      stopped.abort(new SmallAgentFailed('The look ended.'));
    }
  }
}
