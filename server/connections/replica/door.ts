/**
 * The one way from an agent of a machine to its connections. The home answers while it is near. The
 * copy answers if the home is away or did not take the request, and the agent does not see which.
 */
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { PlannerError } from '../../core/contracts.ts';
import { CONNECTION_WAITS_PATH } from '../configuration.ts';
import { NO_ANSWER } from '../contracts.ts';
import type {
  Acted,
  ActionRequest,
  ActionResult,
  ProgramAction,
  ProgramAnswer,
} from '../contracts.ts';
import type { CopiedAccount, DoneAlone, Replica } from './contracts.ts';
import type { MachineConnectionsOptions } from './machine.ts';
import { MachineConnections, WAITS_FOR_HOME } from './machine.ts';

/** What the home tells about a request that it did not finish. */
export type HomeFault =
  /** It did nothing, or the request did not reach it. */
  | 'not_taken'
  /** It answered with a refusal. */
  | 'refused'
  /** The request went out and no answer came back. */
  | 'no_answer';
export interface MachineDoorOptions extends MachineConnectionsOptions {
  readonly home: {
    near(): Promise<boolean>;
    fault(error: unknown): HomeFault;
    fetch_copy(): Promise<Replica>;
    log_done(done: readonly DoneAlone[]): Promise<void>;
  };
}
export interface WaitingAgent {
  readonly conversation_id: string;
  readonly turn: number | null;
  /**
   * A write to the home that keeps its order and has no last time. The same ID is one write. False
   * if the write with this ID already arrived, so nothing goes out again.
   */
  write_later(path: string, body: Record<string, string>, id: string): Promise<boolean>;
}
type AtHome<T> = (signal: AbortSignal) => Promise<T>;
/** One request of a program of ours, such as `git push`. */
export interface Passage<T> {
  readonly at_home: AtHome<T>;
  /** Grows while bytes move. A slow push goes on for as long as it does. */
  moved(): number;
  /** The program did not get a part of an answer, and its whole request can go out again. */
  can_start_again(): boolean;
  readonly only_reads: boolean;
  /** With the copy. */
  readonly alone: () => Promise<T>;
}
export { copy_folder, delete_copy } from './saved.ts';
/** How long nothing moves before this asks if the home is still there. */
const QUIET_MILLISECONDS = 10_000;
type CopiedAnswer = (copy: Pick<MachineConnections, 'list' | 'tools' | 'discovery'>) => unknown;
const DONE_AT_ONCE = 500;
const SIGN_IN_WAITS = 'This needs a sign-in, and the home of Regular Staff is away.';

/** No copy can help. */
export class HomeIsAway extends PlannerError {
  constructor() {
    super('retry_later', 'The home is not available. Nothing was sent.');
  }
}
/** For the reads of the home that a copy can answer too. Null for every other path. */
export function answer_from_copy(
  path: string,
  params: Record<string, unknown>,
): CopiedAnswer | null {
  const { pathname, searchParams } = new URL(path, 'http://home');
  if (pathname === '/api/connections') return (copy) => ({ accounts: copy.list() });
  if (pathname === '/api/connections/search')
    return (copy) =>
      copy.discovery.search(copy.list(), { ...Object.fromEntries(searchParams), ...params });
  const account = /^\/api\/connections\/accounts\/([^/]+)\/tools$/.exec(pathname)?.[1];
  if (account === undefined) return null;
  const only = params.tool ?? searchParams.get('tool');
  const named = decodeURIComponent(account);
  const tool = typeof only === 'string' && only ? only : null;
  return (copy) => copy.discovery.tools(copy.list(), named, tool, () => copy.tools(named, tool));
}

export class MachineDoor {
  private readonly home: MachineDoorOptions['home'];
  private readonly copy: MachineConnections;
  /** What the home does not know yet, also after a restart. */
  private readonly done_file: string;
  private readonly now: () => number;
  private stopped: Promise<void> | null = null;
  private following: Promise<void> | null = null;
  private last_fault = '';
  /** The last message that each agent asked for, for each account. */
  private readonly waits = new Map<string, string>();
  constructor(options: MachineDoorOptions) {
    this.home = options.home;
    this.copy = new MachineConnections(options);
    this.done_file = options.folder + '-done.jsonl';
    this.now = options.now ?? Date.now;
  }
  async run<T>(
    agent: WaitingAgent | null,
    request: ActionRequest,
    at_home: AtHome<T>,
  ): Promise<T | ActionResult> {
    const { copy, home } = this;
    const near = await home.near();
    if (!near && !copy.has_copy()) throw new HomeIsAway();
    if (near) {
      try {
        return await this.while_home_answers(at_home);
      } catch (error) {
        if (!copy.has_copy()) throw error;
        const kind = home.fault(error);
        if (kind === 'refused') throw error;
        if (kind === 'no_answer') {
          // A change can have happened, and nothing does it a second time.
          const read = await copy.run(request, true).catch(() => null);
          if (read === null) throw error;
          return await this.tell(agent, request.tool, read);
        }
      }
    }
    return await this.tell(agent, request.tool, (await copy.run(request))!);
  }
  /** What the agent gets from the copy, and what the home hears of it later. */
  private async tell(
    agent: WaitingAgent | null,
    tool: string | null,
    { account_id, answer }: { account_id: string; answer: ActionResult },
  ): Promise<ActionResult> {
    if (answer.state === 'failed' && answer.code === WAITS_FOR_HOME)
      return { ...answer, message: `${answer.message} ${await this.wait(agent, account_id)}` };
    if (answer.state === 'done' || answer.code === NO_ANSWER)
      this.note({
        at: this.now(),
        conversation_id: agent?.conversation_id ?? null,
        account_id,
        tool,
      });
    return answer;
  }
  /** As `run`, for a request whose bytes this only passes on. */
  async pass<T>({ at_home, moved, can_start_again, only_reads, alone }: Passage<T>): Promise<T> {
    const { copy, home } = this;
    if (await home.near()) {
      try {
        return await this.while_home_answers(at_home, moved);
      } catch (error) {
        const kind = home.fault(error);
        const harmless = kind === 'not_taken' || (kind === 'no_answer' && only_reads);
        if (!copy.has_copy() || !harmless || !can_start_again()) throw error;
      }
    }
    if (!copy.has_copy()) throw new HomeIsAway();
    return await alone();
  }
  /** The accounts and the facts that a program of ours needs, from the copy. */
  copied(service: string): { accounts: readonly CopiedAccount[]; facts: unknown } {
    return { accounts: this.copy.accounts_of(service), facts: this.copy.facts_of(service) };
  }
  /** What the home gives such a program, for one agent. Null is Regular Staff in its own work. */
  for_program(agent: { conversation_id: string | null; waits: WaitingAgent | null } | null): {
    use<T>(
      caller: unknown,
      action: ProgramAction,
      act: (login: string) => Promise<Acted<T>>,
    ): Promise<ProgramAnswer<T>>;
    ask_for_sign_in(
      caller: unknown,
      service: string,
      reason: string,
      account_id: string | null,
    ): Promise<string>;
  } {
    return {
      use: async (caller, action, act) => {
        const answer = await this.copy.use_program(caller === null, action, act);
        if (answer.state === 'failed') {
          const then = await this.wait(agent?.waits ?? null, action.account_id);
          throw new PlannerError('validation', `${answer.message} ${then}`);
        }
        if (answer.state === 'done' && caller !== null)
          for (const tool of action.tools)
            this.note({
              at: this.now(),
              conversation_id: agent?.conversation_id ?? null,
              account_id: action.account_id,
              tool,
            });
        return answer;
      },
      ask_for_sign_in: async (_caller, _service, _reason, account_id) =>
        `${SIGN_IN_WAITS} ${await this.wait(agent?.waits ?? null, account_id)}`,
    };
  }
  /** A home that went to sleep keeps its connections open, so silence alone tells nothing. */
  private async while_home_answers<T>(work: AtHome<T>, moved: () => number = () => 0): Promise<T> {
    const stopped = new AbortController();
    let last = moved();
    const watch = setInterval(() => {
      const now = moved();
      if (now !== last) return void (last = now);
      void this.home.near().then((near) => {
        if (!near && moved() === last) stopped.abort(new Error('The home stopped to answer.'));
      });
    }, QUIET_MILLISECONDS);
    try {
      return await work(stopped.signal);
    } finally {
      clearInterval(watch);
    }
  }
  /** Without a copy, only patience helps. */
  async look<T>(
    from_copy: CopiedAnswer,
    at_home: (patient: boolean) => Promise<T>,
  ): Promise<unknown> {
    const { copy, home } = this;
    if (!copy.has_copy()) return await at_home(true);
    if (await home.near()) {
      try {
        return await at_home(false);
      } catch (error) {
        if (home.fault(error) === 'refused') throw error;
      }
    }
    return await from_copy(copy);
  }
  /** Only the home can do this, such as to take a file. */
  async only_at_home<T>(agent: WaitingAgent | null, at_home: AtHome<T>): Promise<T> {
    const { copy, home } = this;
    if (await home.near()) {
      try {
        return await this.while_home_answers(at_home);
      } catch (error) {
        if (!copy.has_copy() || home.fault(error) !== 'not_taken') throw error;
      }
    }
    if (!copy.has_copy()) throw new HomeIsAway();
    const then = await this.wait(agent, null);
    throw new PlannerError(
      'validation',
      `Nothing was sent. The home of Regular Staff is away, and only the home can do this. ${then}`,
    );
  }
  /**
   * What the caller does next. An agent gets one message for each account in one absence. After a
   * message arrived the home was back, so the next wait gets a message of its own. No clock and no
   * lease shows that: a home can come and go in seconds, and it takes leases while it is closed.
   */
  private async wait(agent: WaitingAgent | null, account_id: string | null): Promise<string> {
    if (!agent) return 'Run this again when the home is back.';
    const key = JSON.stringify([agent.conversation_id, agent.turn, account_id]);
    const send = async (wait_id: string): Promise<boolean> => {
      this.waits.set(key, wait_id);
      return await agent.write_later(
        '/api' + CONNECTION_WAITS_PATH,
        { wait_id, ...(account_id === null ? {} : { account: account_id }) },
        `connection-wait-${wait_id}`,
      );
    };
    if (!(await send(this.waits.get(key) ?? randomUUID()))) await send(randomUUID());
    return 'You get a message when the home is back. Then do this again. Do your other work until then, and end your turn after it.';
  }

  // The home is back

  /** After each lease that the home accepted, with the hash of the connections that it has now. */
  leased(home_hash: string | null): void {
    this.copy.in_contact();
    this.following ??= this.follow(home_hash)
      .then(
        () => {
          this.last_fault = '';
        },
        (error: unknown) => {
          // Each lease tries again, so the same fault is told once.
          if (String(error) !== this.last_fault)
            console.warn('The connections of this machine were not updated:', String(error));
          this.last_fault = String(error);
        },
      )
      .finally(() => (this.following = null));
  }
  private async follow(home_hash: string | null): Promise<void> {
    const { copy, home } = this;
    if (home_hash !== null && home_hash !== copy.hash()) await copy.keep(await home.fetch_copy());
    await this.send_done();
  }
  private note(done: DoneAlone): void {
    appendFileSync(this.done_file, JSON.stringify(done) + '\n', { mode: 0o600 });
  }
  private async send_done(): Promise<void> {
    const { done_file, home } = this;
    const sending = done_file + '.sending';
    // An action during the send goes into a new file.
    if (!existsSync(sending)) {
      if (!existsSync(done_file)) return;
      renameSync(done_file, sending);
    }
    const done = readFileSync(sending, 'utf8').split('\n').flatMap(read_done);
    while (done.length) await home.log_done(done.splice(0, DONE_AT_ONCE));
    rmSync(sending);
  }
  stop(): Promise<void> {
    return (this.stopped ??= Promise.resolve(this.following).then(() => this.copy.stop()));
  }
  async settled(): Promise<void> {
    await this.stopped;
  }
}
/** A stop in the middle of a write leaves a broken line, and the others still go to the home. */
function read_done(line: string): DoneAlone[] {
  if (!line) return [];
  try {
    return [JSON.parse(line) as DoneAlone];
  } catch {
    return [];
  }
}
