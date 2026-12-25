/** Agents that wait for the checks of a pull request. One look at GitHub serves all of them. */
import type { Clock } from '../../core/clock.ts';
import { PlannerError } from '../../core/contracts.ts';
import type { RequestContext } from '../../core/contracts.ts';
import type { Database } from '../../core/database/contracts.ts';
import type { WriteAdmission } from '../../environments/write_admission.ts';
import type { SlotParticipant } from '../../measure_sources/participants.ts';
import type { ChecksLook, HomeGitHubAccess, SeenChecks } from '../access.ts';
import { pull_request_of, pull_request_url } from '../pull_request_checks.ts';
import {
  LONGEST_WAIT_SECONDS,
  PULL_REQUESTS_IN_ONE_QUESTION,
  SECONDS_BETWEEN_TWO_LOOKS,
} from './configuration.ts';
import {
  drop_waits_of_nobody,
  end_wait,
  read_wait,
  read_waits,
  save_look,
  start_wait,
  tell_agent,
} from './data.ts';
import type { CheckWait, SeenResult, WaitingAgent } from './data.ts';
import { checks_result, quoted } from './logic/result.ts';
import type { ChecksResult } from './logic/result.ts';

export interface CheckWaitsRuntime {
  readonly database: Database;
  readonly clock: Clock;
  readonly github: Pick<HomeGitHubAccess, 'account_for_checks' | 'look_at_checks'>;
  readonly write_admission: Pick<WriteAdmission, 'lease'>;
}
const AGAIN = 'To wait again, run `panels wait-for-checks` again.';
const key_of = (pull: { repository: string; number: number }) =>
  `${pull.repository}#${pull.number}`;

/** Without the rules of the branch, a missing check cannot be told from no check. */
function result_of({ checks, rules }: SeenChecks): ChecksResult {
  const result = checks_result({
    ...checks,
    required: [...checks.required, ...(rules?.required ?? [])],
  });
  return rules === null && result.state === 'done' && !result.sure
    ? { state: 'running', names: [] }
    : result;
}
const seen_at = (at: number, { checks }: SeenChecks, words: string): SeenResult => ({
  at,
  result: `${checks.commit} ${words}`,
});

export class CheckWaits implements SlotParticipant {
  private readonly runtime: CheckWaitsRuntime;
  private readonly stopping = new AbortController();
  private readonly limited_until = new Map<string, number>();
  private running: Promise<void> | null = null;
  constructor(runtime: CheckWaitsRuntime) {
    this.runtime = runtime;
  }
  /** Gives the result if it is there and sure. Null: the agent gets a message. */
  async wait(ctx: RequestContext, url: string): Promise<string | null> {
    const pull = pull_request_of(url);
    if (!pull)
      throw new PlannerError(
        'validation',
        'Give the address of a pull request, such as https://github.com/OWNER/NAME/pull/12.',
      );
    const { kind, id } = ctx.principal;
    if (kind !== 'ticket' && kind !== 'manager' && kind !== 'chief')
      throw new PlannerError(
        'agent_forbidden',
        'Only a Worker, a Manager or The Boss can wait for checks.',
      );
    const agent: WaitingAgent = { kind, id };
    const { github, database, clock } = this.runtime;
    // Else a look that runs now could still send the old result.
    database.write((tx) => end_wait(tx, agent, pull));
    const account_id = await github.account_for_checks(ctx, pull);
    const look = await github.look_at_checks(
      ctx,
      account_id,
      [{ ...pull, rules: null }],
      this.stopping.signal,
    );
    if (look.state === 'refused') throw new PlannerError('agent_forbidden', look.words);
    if (look.state === 'limited') this.limited_until.set(account_id, look.until);
    const seen = look.state === 'answered' ? look.pulls[0]! : null;
    if (look.state === 'answered' && !seen)
      throw new PlannerError(
        'not_found',
        `GitHub does not show ${pull_request_url(pull)} to the connected account.`,
      );
    const result = seen && result_of(seen);
    if (result?.state === 'done' && result.sure) return result.words;
    const now = clock.nowUnix();
    database.write((tx) =>
      start_wait(tx, {
        ...pull,
        agent,
        account_id,
        rules: seen?.rules ?? null,
        seen: seen && result?.state === 'done' ? seen_at(now, seen, result.words) : null,
        started_at: now,
      }),
    );
    return null;
  }

  start(): void {}
  /** The request runs beside the clock, and never two at a time. */
  poll(): void {
    if (this.running || this.stopping.signal.aborted) return;
    this.running = this.look()
      .catch((error: unknown) => console.error('the look at the checks failed', error))
      .finally(() => {
        this.running = null;
      });
  }
  stop(): void {
    this.stopping.abort();
  }
  async settled(): Promise<void> {
    await this.running;
  }

  private async look(): Promise<void> {
    const { database } = this.runtime;
    if (!database.read(read_waits).length) return;
    this.save(() => database.write(drop_waits_of_nobody));
    const accounts = Map.groupBy(database.read(read_waits), ({ account_id }) => account_id);
    await Promise.all(
      [...accounts].map(async ([account_id, waits]) => {
        const pulls = [...Map.groupBy(waits, key_of).values()];
        for (let at = 0; at < pulls.length; at += PULL_REQUESTS_IN_ONE_QUESTION) {
          const asked = pulls.slice(at, at + PULL_REQUESTS_IN_ONE_QUESTION);
          const look = await this.ask(account_id, asked);
          if (this.stopping.signal.aborted) return;
          this.save(() => this.settle(asked, look));
        }
      }),
    );
  }
  /** Null: no answer now. The waits stay. */
  private async ask(account_id: string, asked: CheckWait[][]): Promise<ChecksLook | null> {
    if ((this.limited_until.get(account_id) ?? 0) > this.runtime.clock.nowUnix()) return null;
    try {
      const look = await this.runtime.github.look_at_checks(
        null,
        account_id,
        asked.map((waits) => ({
          repository: waits[0]!.repository,
          number: waits[0]!.number,
          rules: waits.find((wait) => wait.rules !== null)?.rules ?? null,
        })),
        this.stopping.signal,
      );
      if (look.state === 'limited') this.limited_until.set(account_id, look.until);
      return look;
    } catch (error) {
      if (!this.stopping.signal.aborted)
        console.warn('GitHub did not answer about the checks', String(error));
      return null;
    }
  }
  private settle(asked: CheckWait[][], look: ChecksLook | null): void {
    const { database, clock } = this.runtime;
    const now = clock.nowUnix();
    database.write((tx) => {
      for (const [index, waits] of asked.entries())
        for (const { id } of waits) {
          // The agent can have started another wait while GitHub answered.
          const wait = read_wait(tx, id);
          if (!wait) continue;
          if (look?.state === 'refused') {
            tell_agent(tx, wait, `The wait for the checks ended. ${look.words} ${AGAIN}`, now);
            continue;
          }
          const seen = look?.state === 'answered' ? look.pulls[index]! : null;
          const result = seen && result_of(seen);
          if (seen && result?.state === 'done') {
            const again = seen_at(now, seen, result.words);
            const first = wait.seen?.result === again.result ? wait.seen : again;
            if (result.sure || now - first.at >= SECONDS_BETWEEN_TWO_LOOKS)
              tell_agent(tx, wait, result.words, now);
            else save_look(tx, wait, { rules: seen.rules, seen: first });
          } else if (now - wait.started_at >= LONGEST_WAIT_SECONDS) {
            const names = result?.state === 'running' ? result.names : [];
            const why = !seen
              ? 'GitHub gives no answer.'
              : names.length
                ? `Not finished: ${quoted(names)}.`
                : 'GitHub shows no result.';
            tell_agent(tx, wait, `The checks have no result after 2 hours. ${why} ${AGAIN}`, now);
          } else if (seen) save_look(tx, wait, { rules: seen.rules, seen: null });
        }
    });
  }
  /** During an update nothing is saved. The next look finds the same again. */
  private save(write: () => void): void {
    const lease = this.runtime.write_admission.lease('save');
    try {
      if (lease.admitted) write();
    } finally {
      lease.release();
    }
  }
}
