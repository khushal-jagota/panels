import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import type { AccountLimit } from '../../conversation/backends/contracts.ts';
import { account_limit_message } from '../../conversation/logic/account_limit.ts';
import type { BackendHttpRuntime, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import type {
  AgentModel,
  ChosenModels,
  MemoryAccountModels,
  MemoryAgentOption,
  MemoryChoices,
  MemoryProblem,
  ModelChoice,
  ModelChoices,
} from '../contracts.ts';
import type { MachineAdapterHost } from '../../executor/machine/adapters.ts';
import { MemoryAnswers } from './answers.ts';
import { ask_agent } from './ask.ts';
import type { HomeAgents } from './home.ts';
import { newest_of_family } from './models.ts';
import type { MemoryTools, Picture } from './tools.ts';

/** An agent can need some time to start. */
const CHECK_LIMIT_SECONDS = 120;
export const question_group = new AsyncLocalStorage<object>();
const AGENT_LIMIT_SECONDS = 1800;
/** A person can also give a used-up account more room before its reset. */
const LOOK_FOR_ROOM_MS = 900_000;
const SHORT_QUESTION = 'Answer with the one word: yes';

export interface MemoryAgentsOptions extends HomeAgents {
  readonly backend_ids: readonly BackendInstanceId[];
  readonly driver_of: BackendHttpRuntime['driver_of'];
  /** The agents answer in this empty folder. */
  readonly question_folder: string;
  readonly tools: MemoryTools;
}
/** One piece of work for a memory model. */
export interface AgentWork {
  readonly size: 'small' | 'middle' | 'large';
  readonly text: string;
  /** The agent then has the tools in `tools.ts`: the commands of GBrain and its skills. */
  readonly uses_memory: boolean;
  readonly use?: MemoryTools['use'];
  readonly commands?: readonly string[];
  readonly pictures?: readonly Picture[];
  readonly on_viewed?: (numbers: ReadonlySet<number>) => void;
  readonly media?: true;
  readonly web?: boolean;
  readonly signal: AbortSignal;
}
interface FoundModel {
  readonly choice: ModelChoice;
  readonly account_id: string;
  readonly option: MemoryAccountModels;
  readonly model_id: string | null;
}
type Asked = Pick<ModelChoice, 'backend_key' | 'account_id'>;

/** Knows which agent gives each model, and answers GBrain. */
export class MemoryAgents {
  readonly #options: MemoryAgentsOptions;
  /** GBrain names only a model, so this holds the agent of each name that it got. */
  readonly #asked = new Map<string, Asked & { readonly model_id: string }>();
  #small_agent: Asked | null = null;
  /** The models that are used up on an account, until they answer again. */
  readonly #used_up = new Map<string, { limit: AccountLimit; refused_at: number }>();
  #times_used_up = 0;
  #times_with_room_again = 0;
  #last_read = 0;
  #answers: Promise<MemoryAnswers> | null = null;
  constructor(options: MemoryAgentsOptions, limit: 4 | 12 = 4) {
    this.#questions = new Questions(limit);
    this.#filers = new Questions(limit - 1);
    this.#options = options;
  }

  /**
   * The agents with a program on the home machine that can work without their own tools. An agent
   * elsewhere cannot answer.
   */
  async options(): Promise<readonly MemoryAgentOption[]> {
    const { backend_ids, driver_of } = this.#options;
    const found = await Promise.all(backend_ids.map((key) => this.#option(key)));
    const takes_one_question = ({ backend_key }: MemoryAgentOption) =>
      driver_of(backend_key)?.manifest.memory?.one_question_arguments ? 0 : 1;
    // The page fills in the first agent, so keep the existing preference for one-question drivers.
    return found
      .filter((item) => item !== null)
      .sort((a, b) => takes_one_question(a) - takes_one_question(b));
  }

  /** A signed-out agent keeps its models, because GBrain gets the refusal of the agent itself. */
  async models(
    choices: ModelChoices,
  ): Promise<{ readonly models: ChosenModels | null; readonly problem: MemoryProblem | null }> {
    const read = ++this.#last_read;
    const [small, middle, deep, subagent] = await Promise.all([
      this.#find(choices.small, 'newest_small_model'),
      this.#find(choices.middle, 'newest_middle_model'),
      this.#find(choices.deep ?? null, 'newest_deep_model'),
      this.#find(choices.subagent ?? null, 'newest_middle_model'),
    ]);
    const signed_out = [small, middle, deep, subagent].find((found) => found?.option.signed_out);
    const signed_out_problem: MemoryProblem | null = signed_out
      ? { kind: 'signed_out', agent_label: this.#label(signed_out.choice) }
      : null;
    // A slower read of older choices must not bring the old account back.
    const is_last = read === this.#last_read;
    // After a start without a list of models, GBrain asks with a name that is not known here.
    if (is_last && this.#asked.size === 0) this.#small_agent = choices.small;
    if (
      !small?.model_id ||
      !middle?.model_id ||
      (choices.deep && !deep?.model_id) ||
      (choices.subagent && !subagent?.model_id)
    )
      return { models: null, problem: signed_out_problem ?? { kind: 'no_model' } };
    const names = new Map<string, string>();
    const route = (size: string, { choice, account_id, model_id }: FoundModel): AgentModel => {
      const id = model_id!;
      const { backend_key } = choice;
      const target = target_of({ backend_key, account_id }, id);
      const known = [...names].find(([, other]) => other === target)?.[0];
      // The name has no account, so GBrain goes on with it when only the account changes.
      const name = known ?? (names.has(id) ? `${id}@${size}` : id);
      names.set(name, target);
      if (is_last)
        this.#asked.set(name, { backend_key, account_id: choice.account_id, model_id: id });
      return { name };
    };
    const takes_facts = this.#options.driver_of(small.choice.backend_key)?.manifest.memory
      ?.small_model_takes_facts;
    return {
      models: {
        small: route('small', small),
        middle: route('middle', middle),
        deep: route(
          'deep',
          deep ?? { ...middle, model_id: middle.option.newest_middle_model ?? middle.model_id },
        ),
        subagent: route('subagent', subagent ?? middle),
        small_model_takes_facts:
          takes_facts === true && small.model_id === small.option.newest_small_model,
      },
      problem: signed_out_problem ?? this.#limit_problem([...names.keys()]),
    };
  }
  #target(name: string): string | null {
    const asked = this.#asked.get(name);
    return asked
      ? target_of({ ...asked, account_id: this.#account_of(asked) }, asked.model_id)
      : null;
  }
  #limit_problem(names: readonly string[]): MemoryProblem | null {
    const said = names.flatMap((name) => {
      const asked = this.#asked.get(name);
      const found = this.#used_up.get(this.#target(name) ?? '');
      if (!asked || !found) return [];
      const { label, account } = this.#names(asked);
      return [account_limit_message(label, account, found.limit, new Date())];
    });
    return said.length ? { kind: 'usage_limit', said: [...new Set(said)].join(' ') } : null;
  }
  /** Rises each time a model of an account turns out to be used up. */
  get times_used_up(): number {
    return this.#times_used_up;
  }
  /**
   * True while a chosen model is used up. One short question finds out when it has room again, also
   * when no work asks it.
   */
  async waits_for_room(choices: ModelChoices, signal: AbortSignal): Promise<boolean> {
    const { models } = await this.models(choices);
    if (models === null) return false;
    const { small, middle, deep, subagent } = models;
    const used_up = () =>
      [small, middle, deep, subagent].flatMap((model) => {
        const found = model && this.#used_up.get(this.#target(model.name) ?? '');
        return found ? [{ name: model.name, ...found }] : [];
      });
    const due = used_up().filter(({ limit, refused_at }) => {
      const resets_at = limit.resets_at === null ? Infinity : Date.parse(limit.resets_at);
      const wait =
        resets_at > refused_at
          ? Math.min(resets_at - refused_at, LOOK_FOR_ROOM_MS)
          : LOOK_FOR_ROOM_MS;
      return Date.now() >= refused_at + wait;
    });
    await Promise.all(
      [...new Set(due.map(({ name }) => name))].map((model) =>
        this.#ask({
          model,
          text: SHORT_QUESTION,
          signal: AbortSignal.any([signal, AbortSignal.timeout(CHECK_LIMIT_SECONDS * 1000)]),
        }).catch(() => {}),
      ),
    );
    return used_up().length > 0;
  }
  async #answer(
    host: MachineAdapterHost,
    asked: Parameters<typeof ask_agent>[1],
    question: AgentQuestion,
  ): Promise<AgentAnswer> {
    const target = target_of(asked, question.model);
    const started_at = Date.now();
    try {
      const answer = await ask_agent(host, asked, question);
      const found = this.#used_up.get(target);
      // An answer that began before the refusal says nothing about the room now.
      if (found && found.refused_at <= started_at) {
        this.#used_up.delete(target);
        this.#times_with_room_again++;
      }
      return answer;
    } catch (error) {
      const found = this.#used_up.get(target);
      if (error instanceof AgentAnswerRefused && error.refusal === 'usage_limit' && error.limit) {
        this.#used_up.set(target, { limit: error.limit, refused_at: Date.now() });
        this.#times_used_up++;
      } else if (found) this.#used_up.set(target, { ...found, refused_at: Date.now() });
      throw error;
    }
  }

  did_not_answer(asked: Asked): { kind: 'did_not_answer'; agent_label: string } {
    return { kind: 'did_not_answer', agent_label: this.#label(asked) };
  }
  /**
   * Changes when another agent, account or model answers, also because the default account changed,
   * and when a used-up account has room again.
   */
  in_use({ small, middle, deep, subagent }: ModelChoices): string {
    return JSON.stringify([
      this.#times_with_room_again,
      ...[small, middle, deep, subagent].map(
        (choice) => choice && [choice.backend_key, this.#account_of(choice), choice.model_id],
      ),
    ]);
  }
  /** A choice whose account was removed goes on with the default one. */
  without_removed_accounts(choices: MemoryChoices): MemoryChoices {
    const shown = (choice: ModelChoice | null | undefined) =>
      choice?.account_id && this.#account_of(choice) !== choice.account_id
        ? { ...choice, account_id: null }
        : choice;
    return {
      ...choices,
      notes_model: shown(choices.notes_model) ?? null,
      memory_model: shown(choices.memory_model) ?? null,
      ...(choices.deep_model && { deep_model: shown(choices.deep_model) }),
      ...(choices.subagent_model && { subagent_model: shown(choices.subagent_model) }),
    };
  }
  #account_of({ backend_key, account_id }: Asked): string {
    return this.#options.account_of(backend_key, account_id);
  }
  /** With the name of the account only while the agent has several. */
  #label(asked: Asked): string {
    const { label, account } = this.#names(asked);
    return account === null ? label : `${label} (${account})`;
  }
  #names(asked: Asked): { readonly label: string; readonly account: string | null } {
    const { backend_key } = asked;
    const label = this.#options.driver_of(backend_key)?.client.label ?? backend_key;
    const accounts = this.#options.accounts(backend_key);
    const account_id = this.#account_of(asked);
    const name = accounts.find((account) => account.account_id === account_id)?.name;
    return { label, account: accounts.length > 1 && name ? name : null };
  }
  /** Asks each chosen model one short question. Null when they answer. */
  async check(choices: ModelChoices): Promise<MemoryProblem | null> {
    const { models, problem } = await this.models(choices);
    if (models === null || problem?.kind === 'signed_out') return problem;
    const asked = new Map<string, Asked>([
      [models.middle.name, choices.middle!],
      [models.small.name, choices.small!],
    ]);
    for (const [tier, choice] of [
      [models.deep, choices.deep],
      [models.subagent, choices.subagent],
    ] as const)
      if (tier && !asked.has(tier.name)) asked.set(tier.name, choice ?? choices.middle!);
    const problems = await Promise.all(
      [...asked].map(async ([model, chosen]): Promise<MemoryProblem | null> => {
        const signal = AbortSignal.timeout(CHECK_LIMIT_SECONDS * 1000);
        try {
          await this.#ask({ model, text: SHORT_QUESTION, signal });
          return null;
        } catch (error) {
          console.error(`${model} of ${chosen.backend_key} did not answer the memory`, error);
          const signed_out = error instanceof AgentAnswerRefused && error.refusal === 'signed_out';
          const limit = error instanceof AgentAnswerRefused && error.limit;
          if (limit) return this.#limit_problem([model]);
          const problem = this.did_not_answer(chosen);
          return signed_out ? { ...problem, kind: 'signed_out' } : problem;
        }
      }),
    );
    return problems.find((found) => found !== null) ?? null;
  }

  /** Opens the private address on this machine where GBrain asks. */
  async start(): Promise<{ readonly address: string; readonly key: string }> {
    const { address, key } = await this.#open();
    return { address, key };
  }
  readonly #questions: Questions;
  // A filer can wait for GBrain to ask a question of its own.
  readonly #filers: Questions;
  /** Work can wait for its turn, so it reads the choices when it starts. */
  run(choices: () => ModelChoices, work: AgentWork): Promise<AgentAnswer> {
    const start = () =>
      this.#questions.run(work.signal, () =>
        this.#run(choices(), {
          ...work,
          signal: AbortSignal.any([work.signal, AbortSignal.timeout(AGENT_LIMIT_SECONDS * 1000)]),
        }),
      );
    return work.uses_memory ? this.#filers.run(work.signal, start) : start();
  }
  /** Starts one agent, waits for its last words and ends it. */
  async #run(choices: ModelChoices, work: AgentWork): Promise<AgentAnswer> {
    const large = work.size === 'large';
    const chosen = large ? (choices.deep ?? choices.middle) : choices[work.size];
    const newest =
      work.size === 'small'
        ? 'newest_small_model'
        : large && choices.deep
          ? 'newest_deep_model'
          : 'newest_middle_model';
    const found = await this.#find(chosen, newest);
    const model =
      large && !choices.deep
        ? (found?.option.newest_middle_model ?? found?.model_id)
        : found?.model_id;
    if (!found || !model)
      throw new AgentAnswerRefused(
        found?.option.signed_out ? 'signed_out' : 'failed',
        'The model is not there',
      );
    const asked = { backend_key: found.choice.backend_key, account_id: found.account_id };
    const { question_folder: folder } = this.#options;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const host = await this.#options.machine();
    const skills = this.#options.tools.skills_folder;
    const text =
      work.media && skills
        ? (await readFile(join(skills, 'media-ingest/SKILL.md'), 'utf8')) + '\n\n' + work.text
        : work.text;
    const question = {
      model,
      text,
      folder,
      ...(work.web ? { web: true } : {}),
      signal: work.signal,
    };
    if (!work.uses_memory) return this.#answer(host, asked, question);
    const answers = await this.#open();
    const session = answers.session(
      work.use ?? this.#options.tools.use,
      work.commands,
      work.pictures,
    );
    try {
      const answer = await this.#answer(host, asked, {
        ...question,
        tools: { address: answers.tools_address, pass: session.pass },
      });
      if (work.on_viewed) work.on_viewed(session.viewed);
      else if (work.pictures && session.viewed.size !== work.pictures.length)
        throw new Error('The model did not open the picture.');
      return answer;
    } finally {
      session.close();
    }
  }
  async stop(): Promise<void> {
    const answers = this.#answers;
    this.#answers = null;
    await (await answers)?.stop();
  }

  async #open(): Promise<MemoryAnswers> {
    if (this.#answers === null) {
      const answers = new MemoryAnswers((question) => this.#ask(question), this.#options.tools);
      this.#answers = answers.start().then(
        () => answers,
        (error) => {
          this.#answers = null;
          throw error;
        },
      );
    }
    return this.#answers;
  }
  /** Null when this agent cannot work for the memory. */
  #families(key: BackendInstanceId) {
    const memory = this.#options.driver_of(key)?.manifest.memory;
    return memory?.works_without_other_tools ? memory : null;
  }
  async #option(key: BackendInstanceId): Promise<MemoryAgentOption | null> {
    if (!this.#families(key)) return null;
    const accounts = await Promise.all(
      this.#options.accounts(key).map(async ({ account_id, name, is_default }) => {
        const models = await this.#models_of(key, account_id);
        return models && { account_id, name, is_default, ...models };
      }),
    );
    const found = accounts.filter((account) => account !== null);
    const usual = found.find(({ is_default }) => is_default);
    if (!usual || found.every(({ models }) => models.length === 0)) return null;
    const { account_id: _id, name: _name, is_default: _default, ...models } = usual;
    const label = this.#options.driver_of(key)?.client.label ?? key;
    return { backend_key: key, label, ...models, accounts: found };
  }
  async #models_of(
    key: BackendInstanceId,
    account_id: string,
  ): Promise<MemoryAccountModels | null> {
    const snapshot = await this.#options.snapshot(key, account_id);
    const no_login = snapshot === null && account_id !== key;
    if (!snapshot?.installed && !no_login) return null;
    const families = this.#families(key);
    const models = snapshot?.available_models ?? [];
    return {
      signed_out: no_login || snapshot?.identity?.status === 'unauthenticated',
      models: models.map(({ model_id, display_name }) => ({
        model_id,
        display_name: display_name ?? model_id,
      })),
      newest_small_model: newest_of_family(models, families?.small_model_family),
      newest_middle_model: newest_of_family(models, families?.middle_model_family),
      newest_deep_model: newest_of_family(models, families?.deep_model_family),
    };
  }
  async #find(
    choice: ModelChoice | null,
    newest: 'newest_small_model' | 'newest_middle_model' | 'newest_deep_model',
  ): Promise<FoundModel | null> {
    if (choice === null || !this.#families(choice.backend_key)) return null;
    const account_id = this.#account_of(choice);
    const option = await this.#models_of(choice.backend_key, account_id);
    if (option === null || (option.models.length === 0 && !option.signed_out)) return null;
    return { choice, account_id, option, model_id: choice.model_id ?? option[newest] ?? null };
  }
  async #ask(question: Omit<AgentQuestion, 'folder'>): Promise<AgentAnswer> {
    const { question_folder: folder } = this.#options;
    mkdirSync(folder, { recursive: true });
    return this.#questions.run(question.signal, async () => {
      const machine = await this.#options.machine();
      const known = this.#asked.get(question.model);
      const asked = known ?? this.#small_agent;
      if (!asked) throw new AgentAnswerRefused('failed', `${question.model} is not known`);
      const { backend_key } = asked;
      return this.#answer(
        machine,
        { backend_key, account_id: this.#account_of(asked) },
        { ...question, model: known?.model_id ?? question.model, folder },
      );
    });
  }
}

/** An account can have room for one model and none for another. */
const target_of = (
  {
    backend_key,
    account_id,
  }: { readonly backend_key: string; readonly account_id?: string | null },
  model_id: string,
) => `${backend_key}/${account_id}/${model_id}`;

class Questions {
  readonly #limit: number;
  constructor(limit: number) {
    this.#limit = limit;
  }
  #active = 0;
  readonly #waiting = new Map<object, Array<() => void>>();
  async run(signal: AbortSignal, start: () => Promise<AgentAnswer>): Promise<AgentAnswer> {
    signal.throwIfAborted();
    if (this.#active < this.#limit) this.#active++;
    else
      await new Promise<void>((resolve) => {
        const group = question_group.getStore() ?? this;
        const queue = this.#waiting.get(group) ?? [];
        queue.push(resolve);
        this.#waiting.set(group, queue);
      });
    try {
      signal.throwIfAborted();
      return await start();
    } finally {
      const next = this.#waiting.entries().next().value;
      if (!next) this.#active--;
      else {
        const [group, queue] = next;
        this.#waiting.delete(group);
        queue.shift()!();
        if (queue.length) this.#waiting.set(group, queue);
      }
    }
  }
}
