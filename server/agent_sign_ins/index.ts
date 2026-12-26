/** The sign-ins that the home keeps for agents on machines that have none of their own. */
import { setTimeout as sleep } from 'node:timers/promises';
import type { HomeKey } from '../drivers/core/home_key.ts';
import type { PrivateTexts } from '../connections/private_texts.ts';
import { PlannerError } from '../core/contracts.ts';
import { models_seen } from '../conversation/backend_state.ts';
import type { Database, ReadSql, TransactionSql } from '../core/database/contracts.ts';
import { AGENTS } from './agents.ts';
import { OPENAI } from './chatgpt/configuration.ts';
import type { OpenAiAddresses } from './chatgpt/configuration.ts';
import { ChatGptSignIn } from './chatgpt/index.ts';
import { OpenAiRequests } from './chatgpt/requests.ts';
import type { ProgramHost } from './own_program/contracts.ts';
import { OwnProgramAtHome } from './own_program/index.ts';
import { KeySignIn } from './key/index.ts';
import { RENEWAL_STOP_MS, SIGN_IN_NEEDED_CODE } from './contracts.ts';
import type { OfferedAgent, OfferedModel } from '../shared/cloud.ts';
import type {
  AgentSignInMaterial,
  HomeSignIn,
  HomeSignInView,
  ListedSignIn,
  PageSignIn,
} from './contracts.ts';
import * as data from './data.ts';
import { agents_on } from './agents_on.ts';

export type { AgentSignInMaterial, HomeSignInView, ListedSignIn } from './contracts.ts';

/** An unused sign-in ends after 30 days, so the home renews it although no machine asks. */
const KEEP_INTERVAL_MS = 24 * 60 * 60_000;

/** True for a machine whose agents use the sign-ins of the home. */
export const uses_home_sign_ins = (sql: ReadSql, machine_id: string): boolean =>
  data.is_marked(sql, machine_id);
/** True for an agent that takes its sign-in from the home and does not work on this machine. */
export const home_answers_for = (sql: ReadSql, machine_id: string, backend_key: string): boolean =>
  AGENTS.has(backend_key) &&
  data.is_marked(sql, machine_id) &&
  !agents_on(sql, machine_id).has(backend_key);

export class AgentSignIns {
  private readonly database: Database;
  private readonly sign_ins: ReadonlyMap<string, HomeSignIn>;
  private timer: ReturnType<typeof setInterval> | undefined;
  private closing = false;
  constructor(
    database: Database,
    private_texts: PrivateTexts,
    programs: ProgramHost,
    options: {
      now_ms?: () => number;
      openai?: OpenAiAddresses;
      /** Sends the tests of the keys. */
      send?: typeof fetch;
      /** False in a home that does not run the agents, such as a trial home. */
      may_renew?: () => boolean;
    } = {},
  ) {
    this.database = database;
    const now_ms = options.now_ms ?? Date.now;
    const addresses = options.openai ?? OPENAI;
    const may_renew = () => !this.closing && (options.may_renew?.() ?? true);
    // One account of ChatGPT serves each agent that takes it. A key belongs to one agent, if its
    // driver does not share it.
    const chatgpt = new ChatGptSignIn(private_texts, now_ms, addresses, may_renew);
    const openai = new OpenAiRequests(addresses, now_ms);
    const keys = new Map<string, KeySignIn>();
    const key_of = (name: string, kind: HomeKey): KeySignIn => {
      const send = options.send ?? fetch;
      const key =
        keys.get(name) ?? new KeySignIn(`agent_key:${name}`, kind, private_texts, now_ms, send);
      keys.set(name, key);
      return key;
    };
    this.sign_ins = new Map(
      [...AGENTS].map(([backend_key, { kind, ...agent }]) => [
        backend_key,
        kind === 'chatgpt'
          ? chatgpt
          : 'kind' in kind
            ? new OwnProgramAtHome(backend_key, agent, kind, programs, now_ms, openai, may_renew)
            : key_of(kind.shared_as ?? backend_key, kind),
      ]),
    );
  }
  /** From now on the agents of this machine use the sign-ins of the home. */
  use_on(tx: TransactionSql, machine_id: string): void {
    data.mark(tx, machine_id);
  }
  /** What one agent needs to work on that machine, and how long it is good. */
  async material(backend_key: string, machine_id: string): Promise<AgentSignInMaterial> {
    const sign_in = this.of(backend_key);
    this.database.read((sql) => {
      if (!data.is_marked(sql, machine_id))
        throw new PlannerError('agent_forbidden', 'This machine uses its own sign-ins.');
      if (!agents_on(sql, machine_id).has(backend_key))
        throw new PlannerError(SIGN_IN_NEEDED_CODE, 'This agent does not work on this machine.');
    });
    return sign_in.material();
  }
  /** From saved facts only, so it also works inside a write. */
  state(sql: ReadSql, backend_key: string): HomeSignInView['state'] {
    return this.sign_ins.get(backend_key)?.view(sql).state ?? 'none';
  }
  /** When a person last signed this agent in, or 0. */
  signed_in_at_ms(sql: ReadSql, backend_key: string): number {
    return this.sign_ins.get(backend_key)?.signed_in_at_ms(sql) ?? 0;
  }
  /** The agents that have a sign-in at the home, or only this one, with their models. A service that does not answer is left out. */
  async offers(only?: string): Promise<readonly OfferedAgent[]> {
    const agents = [...this.sign_ins].filter(
      ([backend_key, sign_in]) =>
        (only === undefined || only === backend_key) && sign_in.view().state === 'signed_in',
    );
    const answers = await Promise.allSettled(
      agents.map(async ([backend_key, sign_in]) => ({
        backend_key,
        models: this.with_seen(backend_key, await sign_in.models()),
      })),
    );
    const offered = answers.flatMap((answer) =>
      answer.status === 'fulfilled' ? [answer.value] : [],
    );
    const failed = answers.find((answer) => answer.status === 'rejected');
    if (failed !== undefined && offered.length === 0) throw failed.reason;
    return offered;
  }
  /** What a screen shows. It holds no secret. */
  list(): readonly ListedSignIn[] {
    return [...this.sign_ins].map(([backend_key, sign_in]) => ({
      backend_key,
      agents: this.sharing(backend_key),
      ...sign_in.view(),
      ...sign_in.facts(),
      task_count: this.task_count(backend_key),
    }));
  }
  async start(backend_key: string, options: { another_account: boolean }): Promise<string> {
    return this.at_page(backend_key).start(options);
  }
  finish(backend_key: string, return_address: string): Promise<HomeSignInView> {
    return this.at_page(backend_key).finish(return_address);
  }
  /** Tests a key that a person made, and keeps it. */
  save_key(backend_key: string, key: string): Promise<HomeSignInView> {
    const sign_in = this.of(backend_key);
    if (!(sign_in instanceof KeySignIn))
      throw new PlannerError('validation', 'This agent takes a sign-in, not a key.');
    return sign_in.save_key(key);
  }
  async sign_out(backend_key: string): Promise<void> {
    const sign_in = this.of(backend_key);
    const task_count = this.task_count(backend_key);
    if (task_count > 0)
      throw new PlannerError(
        'validation',
        task_count === 1
          ? '1 task runs on a cloud computer with this sign-in.'
          : `${task_count} tasks run on cloud computers with this sign-in.`,
        { task_count },
      );
    await sign_in.sign_out();
  }
  start_keeping(): void {
    const keep = (): void => {
      for (const sign_in of new Set(this.sign_ins.values()))
        if (sign_in.view().state === 'signed_in')
          void sign_in.material().catch((error: unknown) => {
            if (!(error instanceof PlannerError) || error.code !== SIGN_IN_NEEDED_CODE)
              console.warn('a sign-in of the home was not renewed');
          });
    };
    this.timer = setInterval(keep, KEEP_INTERVAL_MS);
    this.timer.unref();
    keep();
  }
  /** Starts no renewal any more, and waits a few seconds for one that runs. */
  async close(): Promise<void> {
    this.closing = true;
    clearInterval(this.timer);
    const closed = Promise.all([...this.sign_ins.values()].map((sign_in) => sign_in.close()));
    await Promise.race([closed, sleep(RENEWAL_STOP_MS, undefined, { ref: false })]);
  }
  /** A company without a list of its own: the agent can have shown its models on another machine. */
  private with_seen(backend_key: string, models: readonly OfferedModel[]): readonly OfferedModel[] {
    const kind = AGENTS.get(backend_key)?.kind;
    if (typeof kind !== 'object' || 'kind' in kind || typeof kind.models === 'function')
      return models;
    const known = new Set(models.map(({ model_id }) => model_id));
    const seen = this.database.read((sql) => models_seen(sql, backend_key));
    return [
      ...models,
      ...seen
        .filter(({ model_id }) => !known.has(model_id))
        .map(({ model_id, display_name, reasoning_effort_options }) => ({
          model_id,
          display_name: display_name ?? model_id,
          reasoning_effort_options: reasoning_effort_options ?? [],
          default_reasoning_effort: null,
        })),
    ];
  }
  /** All agents that use the same sign-in as this one. */
  private sharing(backend_key: string): string[] {
    const sign_in = this.sign_ins.get(backend_key);
    return [...this.sign_ins].flatMap(([key, other]) => (other === sign_in ? [key] : []));
  }
  private task_count(backend_key: string): number {
    return this.database.read((sql) =>
      this.sharing(backend_key).reduce((count, key) => count + data.task_count(sql, key), 0),
    );
  }
  private of(backend_key: string): HomeSignIn {
    const sign_in = this.sign_ins.get(backend_key);
    if (sign_in === undefined)
      throw new PlannerError('not_found', 'The home cannot keep a sign-in for this agent.');
    return sign_in;
  }
  private at_page(backend_key: string): PageSignIn {
    const sign_in = this.of(backend_key);
    if (!('start' in sign_in))
      throw new PlannerError('validation', 'This agent takes a key, not a sign-in.');
    return sign_in as PageSignIn;
  }
}
