import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PlannerError, type Principal } from '../core/contracts.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { MemoryAgents } from './agents/agents.ts';
import type { Brain } from './brain/brain.ts';
import type {
  BroughtPages,
  FrontState,
  MemoryChoices,
  MemoryCommandAnswer,
  MemoryCommandDescription,
  MemoryProblem,
  MemoryTokens,
  MemoryView,
  ModelChoices,
  Talk,
} from './contracts.ts';
import type { MemoryFolder } from './folder.ts';
import { days_after, first_night, local_time, night_is_due } from './night.ts';

const NIGHT_CHECK_SECONDS = 60;
/** GBrain's own hooks give up after these times. */
const MESSAGE_LIMIT_MS = 800;
const START_LIMIT_MS = 1500;

export interface MemoryServiceOptions {
  readonly folder: MemoryFolder;
  readonly brain: Pick<Brain, keyof Brain>;
  readonly agents: Pick<MemoryAgents, keyof MemoryAgents>;
  agents_work(): boolean;
  now(): Date;
  announce(): void;
}
/** The page saves one agent for both models. */
const model_choices = ({
  backend_key,
  small_model,
  middle_model,
}: MemoryChoices): ModelChoices => ({
  small: { backend_key, model_id: small_model },
  middle: { backend_key, model_id: middle_model },
});

/** What the person chose, who can use the memory, when the night runs and what the page says. */
export class MemoryService {
  readonly #options: MemoryServiceOptions;
  #did_not_start = false;
  #models_are_missing = false;
  #night: Promise<void> | null = null;
  #work: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  constructor(options: MemoryServiceOptions) {
    this.#options = options;
  }

  async view(): Promise<MemoryView> {
    const { brain, agents } = this.#options;
    const choices = this.#choices;
    const [options, problem] = await Promise.all([
      brain.available ? agents.options() : [],
      this.#problem(choices),
    ]);
    const state = this.#state;
    return {
      available: brain.available,
      choices,
      search_key_saved: Boolean(state?.search_key),
      activity: brain.activity,
      night_runs: this.#night !== null,
      next_night: choices?.enabled ? (state?.next_night ?? null) : null,
      last_night: state?.last_night ?? null,
      problem,
      agents: options,
    };
  }
  /** Undefined keeps the saved search key, and null removes it. */
  async change(
    wanted: Omit<MemoryChoices, 'backend_key'> & { readonly backend_key: string },
    search_key?: string | null,
  ): Promise<void> {
    const backend_key = await this.#checked_agent(wanted);
    const choices = { ...wanted, backend_key };
    const { folder, announce } = this.#options;
    const before = this.#choices;
    folder.write_choices(choices);
    const plan_again =
      choices.enabled &&
      (!before?.enabled ||
        before.days_between_nights !== choices.days_between_nights ||
        before.time_zone !== choices.time_zone);
    this.#update_state({
      ...(plan_again ? { next_night: first_night(this.#local_time(choices)) } : {}),
      ...(search_key === undefined ? {} : { search_key }),
    });
    announce();
    this.#apply();
  }
  /** The person says that the cause is gone. */
  try_again(): void {
    if (!this.#choices?.enabled) return;
    void this.#queue(() => this.#options.brain.try_again());
    this.#plan_night();
  }
  async commands(caller: Principal): Promise<readonly MemoryCommandDescription[]> {
    this.#admit(caller);
    return this.#options.brain.commands();
  }
  async use(caller: Principal, name: string, input: unknown): Promise<MemoryCommandAnswer> {
    this.#admit(caller);
    return this.#options.brain.use(name, input);
  }
  /** What an agent gets without a search. Null when there is nothing, and a problem is nothing. */
  async bring(caller: Principal, talk: Talk): Promise<BroughtPages | null> {
    const choices = this.#choices;
    if (!choices?.enabled || this.#options.brain.activity !== 'on') return null;
    const opens = talk.moment !== 'message' && choices.brings_at_start;
    if (!opens && !choices.brings_with_messages) return null;
    try {
      this.#admit(caller);
      const limit = AbortSignal.timeout(opens ? START_LIMIT_MS : MESSAGE_LIMIT_MS);
      return await this.#options.brain.bring(talk, opens, limit);
    } catch (error) {
      console.error(`The memory brought no pages for a message: ${String(error)}`);
      return null;
    }
  }
  tokens(): Promise<MemoryTokens | null> {
    return this.#options.brain.tokens();
  }

  start(): void {
    this.#adopt_copy_choices();
    if (!this.#options.brain.available) return;
    if (this.#choices?.enabled) this.#apply();
    this.#timer = setInterval(() => this.#check(), NIGHT_CHECK_SECONDS * 1000);
    this.#timer.unref();
  }
  async close(stop: StopOptions): Promise<void> {
    this.#closed = true;
    clearInterval(this.#timer);
    await Promise.all([this.#options.brain.stop(stop), this.#options.agents.stop()]);
    await this.#night;
  }
  async settled(): Promise<void> {
    await this.#work;
    await this.#night;
  }

  get #choices(): MemoryChoices | null {
    return this.#options.folder.read_choices();
  }
  get #state(): FrontState | null {
    return this.#options.folder.read_state();
  }
  #update_state(change: Partial<FrontState>): void {
    this.#options.folder.change_state(change);
  }
  #local_time(choices: MemoryChoices) {
    return local_time(this.#options.now(), choices.time_zone);
  }
  /** The one place where Panels can refuse a command of GBrain. Every agent can use each one now. */
  #admit(_caller: Principal): void {
    if (!this.#choices?.enabled)
      throw new PlannerError('memory_off', 'The memory is off. The User turns it on in Settings.');
  }
  async #problem(choices: MemoryChoices | null): Promise<MemoryProblem | null> {
    const { brain, agents } = this.#options;
    if (!choices?.enabled) return null;
    if (!brain.available) return { kind: 'not_in_package' };
    const { problem } = await agents.models(model_choices(choices));
    if (problem !== null) return problem;
    if (this.#did_not_start) return { kind: 'did_not_start' };
    const state = this.#state;
    return state?.last_night?.completed === false || state?.health_problem
      ? { kind: 'night_failed' }
      : null;
  }
  /** An agent that is gone must not keep the person from turning the memory off. */
  async #checked_agent(wanted: Parameters<MemoryService['change']>[0]) {
    const { agents } = this.#options;
    const saved = this.#choices;
    if (
      saved?.backend_key === wanted.backend_key &&
      saved.small_model === wanted.small_model &&
      saved.middle_model === wanted.middle_model
    )
      return saved.backend_key;
    const agent = (await agents.options()).find((item) => item.backend_key === wanted.backend_key);
    if (agent === undefined)
      throw new PlannerError('invalid', 'This agent is not on the home machine');
    const { backend_key } = agent;
    if ((await agents.models(model_choices({ ...wanted, backend_key }))).models === null)
      throw new PlannerError('invalid', `Choose two models of ${agent.label}`);
    return backend_key;
  }

  #queue(work: () => Promise<void>): Promise<void> {
    this.#work = this.#work.then(async () => {
      if (this.#closed) return;
      try {
        await work();
      } catch (error) {
        if (!this.#closed) console.error('The memory could not finish a change', error);
      }
    });
    return this.#work;
  }
  #apply(): void {
    void this.#queue(async () => {
      if (this.#choices?.enabled) return this.#bring_up();
      const { brain, agents, announce } = this.#options;
      await brain.stop();
      await agents.stop();
      this.#did_not_start = false;
      announce();
    });
  }
  #check(): void {
    const choices = this.#choices;
    if (this.#closed || !choices?.enabled || this.#night !== null) return;
    const { activity } = this.#options.brain;
    if (activity === 'off' || this.#models_are_missing) return this.#apply();
    const next = this.#state?.next_night;
    if (activity !== 'on' || !next) return;
    if (night_is_due(next, this.#local_time(choices), !this.#options.agents_work()))
      this.#plan_night();
  }
  /** First the settings, because a newer model of the family can be there since the last night. */
  #plan_night(): void {
    void this.#queue(() => this.#bring_up()).then(() => this.#start_night());
  }

  /** Brings the memory to what the person chose. */
  async #bring_up(): Promise<void> {
    const { brain, agents, announce } = this.#options;
    if (!brain.available) return;
    const choices = this.#choices!;
    try {
      const { models } = await agents.models(model_choices(choices));
      this.#models_are_missing = models === null;
      if (this.#closed) return;
      const key = this.#state?.search_key ?? null;
      await brain.run({
        time_zone: choices.time_zone,
        models,
        search: key === null ? null : { service: 'voyage', key },
        answers: await agents.start(),
      });
      // A restored home has the choices of the old one, but no plan.
      if (!this.#state?.next_night)
        this.#update_state({ next_night: first_night(this.#local_time(choices)) });
      this.#did_not_start = false;
    } catch (error) {
      if (this.#closed) return;
      console.error('The memory did not start', error);
      this.#did_not_start = true;
      await agents.stop();
    }
    announce();
  }

  #start_night(): void {
    const { brain, announce } = this.#options;
    if (this.#night !== null || brain.activity !== 'on' || this.#closed) return;
    if (this.#models_are_missing) return;
    this.#night = this.#run_night()
      .catch((error: unknown) => {
        console.error('The night of the memory failed', error);
      })
      .finally(() => {
        this.#night = null;
        announce();
      });
    announce();
  }
  /** A night that a stop ends has no end record, so it is due again after the start. */
  async #run_night(): Promise<void> {
    const started = this.#options.now();
    const { date } = this.#local_time(this.#choices!);
    const night = await this.#options.brain.night();
    if (night === null) return;
    this.#update_state({
      last_night: {
        started_at: started.toISOString(),
        ended_at: this.#options.now().toISOString(),
        completed: night.completed,
      },
      next_night: days_after(date, this.#choices!.days_between_nights),
      health_problem: !night.healthy,
    });
  }

  /** A restored or moved home has the choices only in the copy. */
  #adopt_copy_choices(): void {
    const { folder } = this.#options;
    const copied = join(folder.copy, 'choices.json');
    if (!existsSync(copied)) return;
    if (this.#choices === null || existsSync(folder.load_copy_mark))
      folder.write_choices(JSON.parse(readFileSync(copied, 'utf8')) as MemoryChoices);
  }
}
