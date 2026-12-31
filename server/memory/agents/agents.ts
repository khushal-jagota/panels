import { AsyncLocalStorage } from 'node:async_hooks';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { mkdirSync } from 'node:fs';
import type { BackendHttpRuntime, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import type { BackendInstanceId } from '../../drivers/core/identity.ts';
import {
  AgentAnswerRefused,
  type AgentAnswer,
  type AgentQuestion,
} from '../../drivers/core/question.ts';
import type { MachineAdapterHost } from '../../executor/machine/adapters.ts';
import type {
  AgentModel,
  ChosenModels,
  MemoryAgentOption,
  MemoryProblem,
  ModelChoice,
  ModelChoices,
} from '../contracts.ts';
import { MemoryAnswers } from './answers.ts';
import { ask_agent } from './ask.ts';
import { newest_of_family } from './models.ts';
import type { MemoryTools, Picture } from './tools.ts';

/** An agent can need some time to start. */
const CHECK_LIMIT_SECONDS = 120;
export const question_group = new AsyncLocalStorage<object>();
const AGENT_LIMIT_SECONDS = 1800;

export interface MemoryAgentsOptions {
  readonly backend_ids: readonly BackendInstanceId[];
  readonly driver_of: BackendHttpRuntime['driver_of'];
  /** The agent on the home machine with the models that the person left on. */
  snapshot(key: BackendInstanceId): Promise<BackendSnapshot | null>;
  machine(): Promise<MachineAdapterHost>;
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
  readonly option: MemoryAgentOption;
  readonly model_id: string | null;
}

/** Knows which agent gives each model, and answers GBrain. */
export class MemoryAgents {
  readonly #options: MemoryAgentsOptions;
  /** GBrain names only a model, so this holds the agent of each name that it got. */
  readonly #asked = new Map<string, { backend_key: BackendInstanceId; model_id: string }>();
  #small_agent: string | null = null;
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
      .flatMap((item) => (item === null ? [] : [item.option]))
      .sort((a, b) => takes_one_question(a) - takes_one_question(b));
  }

  /** A signed-out agent keeps its models, because GBrain gets the refusal of the agent itself. */
  async models(
    choices: ModelChoices,
  ): Promise<{ readonly models: ChosenModels | null; readonly problem: MemoryProblem | null }> {
    const [small, middle, deep, subagent] = await Promise.all([
      this.#find(choices.small, 'newest_small_model'),
      this.#find(choices.middle, 'newest_middle_model'),
      this.#find(choices.deep ?? null, 'newest_deep_model'),
      this.#find(choices.subagent ?? null, 'newest_middle_model'),
    ]);
    const signed_out = [small, middle, deep, subagent].find(
      (found) => found?.option.signed_out,
    )?.option;
    const problem: MemoryProblem | null = signed_out
      ? { kind: 'signed_out', agent_label: signed_out.label }
      : null;
    // After a start without a list of models, GBrain asks with a name that is not known here.
    if (this.#asked.size === 0) this.#small_agent = choices.small?.backend_key ?? null;
    if (
      !small?.model_id ||
      !middle?.model_id ||
      (choices.deep && !deep?.model_id) ||
      (choices.subagent && !subagent?.model_id)
    )
      return { models: null, problem: problem ?? { kind: 'no_model' } };
    const names = new Map<string, string>();
    const route = (found: FoundModel) => {
      const id = found.model_id!,
        backend = found.option.backend_key;
      const previous = names.get(id);
      if (!previous) names.set(id, backend);
      return this.#model(found, previous && previous !== backend ? id + '@' + backend : id);
    };
    const takes_facts = this.#options.driver_of(small.option.backend_key)?.manifest.memory
      ?.small_model_takes_facts;
    return {
      models: {
        small: route(small),
        middle: route(middle),
        deep: route(
          deep ?? { ...middle, model_id: middle.option.newest_middle_model ?? middle.model_id },
        ),
        subagent: route(subagent ?? middle),
        small_model_takes_facts:
          takes_facts === true && small.model_id === small.option.newest_small_model,
      },
      problem,
    };
  }

  did_not_answer(backend_key: string): { kind: 'did_not_answer'; agent_label: string } {
    const agent_label = this.#options.driver_of(backend_key)?.client.label ?? backend_key;
    return { kind: 'did_not_answer', agent_label };
  }
  /** Asks each chosen model one short question. Null when they answer. */
  async check(choices: ModelChoices): Promise<MemoryProblem | null> {
    const { models, problem } = await this.models(choices);
    if (models === null || problem !== null) return problem;
    const asked = new Map([
      [models.middle.name, choices.middle!.backend_key],
      [models.small.name, choices.small!.backend_key],
    ]);
    for (const tier of [models.deep, models.subagent])
      if (tier) asked.set(tier.name, this.#asked.get(tier.name)!.backend_key);
    const problems = await Promise.all(
      [...asked].map(async ([model, backend_key]): Promise<MemoryProblem | null> => {
        const signal = AbortSignal.timeout(CHECK_LIMIT_SECONDS * 1000);
        try {
          await this.#ask({ model, text: 'Answer with the one word: yes', signal });
          return null;
        } catch (error) {
          console.error(`${model} of ${backend_key} did not answer the memory`, error);
          const signed_out = error instanceof AgentAnswerRefused && error.refusal === 'signed_out';
          const problem = this.did_not_answer(backend_key);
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
  run(choices: ModelChoices, work: AgentWork): Promise<AgentAnswer> {
    const start = () =>
      this.#questions.run(work.signal, () =>
        this.#run(choices, {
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
    if (!found || !model) throw new AgentAnswerRefused('failed', 'The model is not there');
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
    if (!work.uses_memory) return ask_agent(host, found.option.backend_key, question);
    const answers = await this.#open();
    const session = answers.session(
      work.use ?? this.#options.tools.use,
      work.commands,
      work.pictures,
    );
    try {
      const answer = await ask_agent(host, found.option.backend_key, {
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
  async #option(
    key: BackendInstanceId,
  ): Promise<{ option: MemoryAgentOption; snapshot: BackendSnapshot } | null> {
    const snapshot = await this.#options.snapshot(key);
    if (!snapshot?.installed || snapshot.available_models.length === 0) return null;
    const driver = this.#options.driver_of(key);
    if (!driver?.manifest.memory?.works_without_other_tools) return null;
    const families = driver?.manifest.memory;
    const { available_models: models } = snapshot;
    const option = {
      backend_key: snapshot.backend_key,
      label: driver?.client.label ?? snapshot.backend_key,
      signed_out: snapshot.identity?.status === 'unauthenticated',
      models: models.map(({ model_id, display_name }) => ({
        model_id,
        display_name: display_name ?? model_id,
      })),
      newest_small_model: newest_of_family(models, families?.small_model_family),
      newest_middle_model: newest_of_family(models, families?.middle_model_family),
      newest_deep_model: newest_of_family(models, families?.deep_model_family),
    };
    return { option, snapshot };
  }
  async #find(
    choice: ModelChoice | null,
    newest: 'newest_small_model' | 'newest_middle_model' | 'newest_deep_model',
  ): Promise<FoundModel | null> {
    const found = choice === null ? null : await this.#option(choice.backend_key);
    if (found === null) return null;
    const { option } = found;
    return { option, model_id: choice!.model_id ?? option[newest] ?? null };
  }
  #model({ option, model_id }: FoundModel, name: string): AgentModel {
    this.#asked.set(name, { backend_key: option.backend_key, model_id: model_id! });
    return { name };
  }
  async #ask(question: Omit<AgentQuestion, 'folder'>): Promise<AgentAnswer> {
    const { question_folder: folder } = this.#options;
    const { backend_key, model_id } = this.#asked.get(question.model) ?? {
      backend_key: this.#small_agent ?? '',
      model_id: question.model,
    };
    mkdirSync(folder, { recursive: true });
    return this.#questions.run(question.signal, async () =>
      ask_agent(await this.#options.machine(), backend_key, {
        ...question,
        model: model_id,
        folder,
      }),
    );
  }
}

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
