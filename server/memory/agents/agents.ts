import { randomUUID } from 'node:crypto';
import { chmodSync, cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BackendHttpRuntime, BackendSnapshot } from '../../conversation/snapshot/contracts.ts';
import { LAUNCH_TOKEN_ENVIRONMENT_NAME } from '../../agent_identity/contracts.ts';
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
import { MemoryAnswers, type MemoryTools } from './answers.ts';
import { ask_agent } from './ask.ts';
import { full_model_id, newest_of_family } from './models.ts';

/** An agent can need some time to start. */
const CHECK_LIMIT_SECONDS = 120;

export interface MemoryAgentsOptions {
  readonly backend_ids: readonly BackendInstanceId[];
  readonly driver_of: BackendHttpRuntime['driver_of'];
  /** The agent on the home machine with the models that the person left on. */
  snapshot(key: BackendInstanceId): Promise<BackendSnapshot | null>;
  machine(): Promise<MachineAdapterHost>;
  /** The agents answer in this empty folder. */
  readonly question_folder: string;
  /** Each agent that works for the memory gets a new folder in here. */
  readonly work_folder: string;
  /** The skills of GBrain, word for word. Null in a package without them. */
  readonly skills_folder: string | null;
  readonly tools: MemoryTools;
}
/** One piece of work for the small or the middle model. */
export interface AgentWork {
  readonly size: 'small' | 'middle';
  readonly text: string;
  /** The agent can then use GBrain with `./memory` and read its skills in `skills/`. */
  readonly uses_memory: boolean;
  readonly signal: AbortSignal;
}
interface FoundModel {
  readonly option: MemoryAgentOption;
  readonly model_id: string | null;
  readonly full_id: string | null;
}

/** Knows which agent gives each model, and answers GBrain. */
export class MemoryAgents {
  readonly #options: MemoryAgentsOptions;
  /** GBrain names only a model, so this holds the agent of each name that it got. */
  readonly #asked = new Map<string, { backend_key: string; model_id: string }>();
  #small_agent: string | null = null;
  #answers: MemoryAnswers | null = null;
  constructor(options: MemoryAgentsOptions) {
    this.#options = options;
  }

  /** The agents with a program on the home machine. An agent elsewhere cannot answer. */
  async options(): Promise<readonly MemoryAgentOption[]> {
    const { backend_ids, driver_of } = this.#options;
    const found = await Promise.all(backend_ids.map((key) => this.#option(key)));
    const takes_one_question = ({ backend_key }: MemoryAgentOption) =>
      driver_of(backend_key)?.manifest.memory?.one_question_arguments ? 0 : 1;
    // The page fills in the first agent, and such an agent answers GBrain directly.
    return found
      .flatMap((item) => (item === null ? [] : [item.option]))
      .sort((a, b) => takes_one_question(a) - takes_one_question(b));
  }

  /** A signed-out agent keeps its models, because GBrain gets the refusal of the agent itself. */
  async models(
    choices: ModelChoices,
  ): Promise<{ readonly models: ChosenModels | null; readonly problem: MemoryProblem | null }> {
    const [small, middle] = await Promise.all([
      this.#find(choices.small, 'newest_small_model'),
      this.#find(choices.middle, 'newest_middle_model'),
    ]);
    const signed_out = [small, middle].find((found) => found?.option.signed_out)?.option;
    const problem: MemoryProblem | null = signed_out
      ? { kind: 'signed_out', agent_label: signed_out.label }
      : null;
    // After a start without a list of models, GBrain asks with a name that is not known here.
    if (this.#asked.size === 0) this.#small_agent = choices.small?.backend_key ?? null;
    if (!small?.model_id || !middle?.model_id)
      return { models: null, problem: problem ?? { kind: 'no_model' } };
    const same_name =
      small.model_id === middle.model_id && small.option.backend_key !== middle.option.backend_key;
    const middle_name = same_name
      ? `${middle.model_id}@${middle.option.backend_key}`
      : middle.model_id;
    const takes_facts = this.#options.driver_of(small.option.backend_key)?.manifest.memory
      ?.small_model_takes_facts;
    return {
      models: {
        small: await this.#model(small, small.model_id),
        middle: await this.#model(middle, middle_name),
        small_model_takes_facts:
          takes_facts === true && small.model_id === small.option.newest_small_model,
      },
      problem,
    };
  }

  /** Asks each chosen agent one short question. Null when they answer. */
  async check(choices: ModelChoices): Promise<MemoryProblem | null> {
    const { models, problem } = await this.models(choices);
    if (models === null || problem !== null) return problem;
    const asked = new Map([
      [choices.middle!.backend_key, models.middle.name],
      [choices.small!.backend_key, models.small.name],
    ]);
    const problems = await Promise.all(
      [...asked].map(async ([backend_key, model]): Promise<MemoryProblem | null> => {
        const signal = AbortSignal.timeout(CHECK_LIMIT_SECONDS * 1000);
        try {
          await this.#ask({ model, text: 'Answer with the one word: yes', signal });
          return null;
        } catch (error) {
          console.error(`${backend_key} did not answer the memory`, error);
          const agent_label = this.#options.driver_of(backend_key)?.client.label ?? backend_key;
          const signed_out = error instanceof AgentAnswerRefused && error.refusal === 'signed_out';
          return { kind: signed_out ? 'signed_out' : 'did_not_answer', agent_label };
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
  /** Starts one agent, waits for its last words and ends it. */
  async run(choices: ModelChoices, work: AgentWork): Promise<AgentAnswer> {
    const newest = work.size === 'small' ? 'newest_small_model' : 'newest_middle_model';
    const found = await this.#find(choices[work.size], newest);
    if (!found?.model_id) throw new AgentAnswerRefused('failed', 'The model is not there');
    const { question_folder, work_folder } = this.#options;
    const folder = work.uses_memory ? join(work_folder, randomUUID()) : question_folder;
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    try {
      if (work.uses_memory) await this.#furnish(folder);
      return await ask_agent(await this.#options.machine(), found.option.backend_key, {
        model: found.model_id,
        text: work.text,
        folder,
        signal: work.signal,
        ...(work.uses_memory ? { program: './memory' } : {}),
      });
    } finally {
      if (work.uses_memory) rmSync(folder, { recursive: true, force: true });
    }
  }
  async stop(): Promise<void> {
    const answers = this.#answers;
    this.#answers = null;
    await answers?.stop();
  }

  async #open(): Promise<MemoryAnswers> {
    if (this.#answers === null) {
      const answers = new MemoryAnswers((question) => this.#ask(question), this.#options.tools);
      await answers.start();
      this.#answers = answers;
    }
    return this.#answers;
  }
  /** `./memory` is `panels memory` with a key of the memory only, so no other command works. */
  async #furnish(folder: string): Promise<void> {
    const { skills_folder } = this.#options;
    const { origin, key } = await this.#open();
    const cli = fileURLToPath(new URL('../../cli/main.ts', import.meta.url));
    const program = join(folder, 'memory');
    writeFileSync(
      program,
      `#!/bin/sh\nPLAN_SERVER_URL='${origin}' ${LAUNCH_TOKEN_ENVIRONMENT_NAME}='${key}' exec '${process.execPath}' '${cli}' memory "$@"\n`,
    );
    chmodSync(program, 0o700);
    if (skills_folder !== null && existsSync(skills_folder))
      cpSync(skills_folder, join(folder, 'skills'), { recursive: true });
  }

  async #option(
    key: BackendInstanceId,
  ): Promise<{ option: MemoryAgentOption; snapshot: BackendSnapshot } | null> {
    const snapshot = await this.#options.snapshot(key);
    if (!snapshot?.installed || snapshot.available_models.length === 0) return null;
    const driver = this.#options.driver_of(key);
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
      keeps_the_memory: families?.keeps_the_memory === true,
    };
    return { option, snapshot };
  }
  async #find(
    choice: ModelChoice | null,
    newest: 'newest_small_model' | 'newest_middle_model',
  ): Promise<FoundModel | null> {
    const found = choice === null ? null : await this.#option(choice.backend_key);
    if (found === null) return null;
    const { option, snapshot } = found;
    const model_id = choice!.model_id ?? option[newest];
    const model = snapshot.available_models.find((item) => item.model_id === model_id);
    return { option, model_id, full_id: model ? full_model_id(model) : model_id };
  }
  async #model({ option, model_id, full_id }: FoundModel, name: string): Promise<AgentModel> {
    const { backend_key } = option;
    this.#asked.set(name, { backend_key, model_id: model_id! });
    const one_question =
      this.#options.driver_of(backend_key)?.manifest.memory?.one_question_arguments;
    if (one_question === undefined) return { name, program: null };
    const { drivers } = await this.#options.machine();
    const driver = drivers.find(({ instance_id }) => instance_id === backend_key)!;
    const home = driver.manifest.home?.environment_name;
    const home_path = home === undefined ? undefined : driver.host.environment[home];
    return {
      name,
      program: {
        driver_kind: driver.driver_kind,
        model: full_id!,
        argv: [driver.host.executable, ...one_question],
        home: home !== undefined && home_path ? [home, home_path] : null,
      },
    };
  }
  async #ask(question: Omit<AgentQuestion, 'folder'>): Promise<AgentAnswer> {
    const { question_folder: folder } = this.#options;
    const { backend_key, model_id } = this.#asked.get(question.model) ?? {
      backend_key: this.#small_agent ?? '',
      model_id: question.model,
    };
    mkdirSync(folder, { recursive: true });
    return ask_agent(await this.#options.machine(), backend_key, {
      ...question,
      model: model_id,
      folder,
    });
  }
}
