import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { cp, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { PlannerError } from '../core/contracts.ts';
import type { AgentAnswer, AgentQuestion } from '../drivers/core/question.ts';
import type { OwnedChildProcesses, StopOptions } from '../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../lifecycle/owned_processes.ts';
import { monotonic_seconds } from '../lifecycle/configuration.ts';
import { empty_folder } from './agents.ts';
import { MemoryAnswers } from './answers.ts';
import { GBrainClient, type MemoryCommandAnswer, type MemoryCommandDescription } from './client.ts';
import {
  DATABASE_FILES_STOP_SECONDS,
  NIGHT_CHECK_SECONDS,
  NOTES_FOLDER,
  PROGRAMS_STOP_SECONDS,
  RESTART_WAITS_SECONDS,
  SEARCH_MODEL,
  START_LIMIT_SECONDS,
} from './configuration.ts';
import type {
  MemoryActivity,
  MemoryChoices,
  MemoryProblem,
  MemoryState,
  MemoryTokens,
} from './contracts.ts';
import { copy_version, write_memory_copy } from './copy.ts';
import { MemoryFolder } from './folder.ts';
import { GBrain, type OwnAgent } from './gbrain.ts';
import { days_after, first_night, local_time, night_is_due } from './logic/night.ts';
import { MemoryPostgres } from './postgres.ts';
import { RecordedProcesses, free_port } from './processes.ts';
import type { MemoryPrograms } from './programs.ts';

/** The agent and the models that the choices of the person mean now. */
export interface ChosenAgent {
  readonly small_model: string;
  readonly middle_model: string;
  /** As GBrain names them, with the provider. */
  readonly gbrain_small_model: string;
  readonly gbrain_middle_model: string;
  readonly small_model_takes_facts: boolean;
  readonly own_agent: OwnAgent | null;
}
export interface MemoryServiceOptions {
  readonly database_path: string;
  readonly gbrain_version: string;
  readonly programs: MemoryPrograms | null;
  readonly children: OwnedChildProcesses;
  readonly home_environment: Readonly<Record<string, string | undefined>>;
  /** Null when the agent has no two models now. Searches and saves need none. */
  chosen_agent(choices: MemoryChoices): Promise<ChosenAgent | null>;
  ask(backend_key: string, question: AgentQuestion): Promise<AgentAnswer>;
  agents_work(): boolean;
  now(): Date;
  announce(): void;
}
interface RunningMemory {
  readonly stopping: AbortController;
  readonly postgres: MemoryPostgres;
  readonly answers: MemoryAnswers;
  readonly programs: Map<'postgres' | 'server' | 'job_worker', ChildProcess>;
  /** The last one that was there. GBrain keeps its models when the agent goes away. */
  agent: ChosenAgent | null;
  gbrain: GBrain;
  client: GBrainClient;
}
const token_in = /gbrain_[A-Za-z0-9_-]+/;
const new_state = (): MemoryState => ({
  database_password: randomBytes(24).toString('hex'),
  gbrain_token: null,
  gbrain_version: null,
  applied_settings: {},
  search_key: null,
  applied_search_key: null,
  next_night: null,
  last_night: null,
  health_unknown: false,
  health_problem: false,
});

export class MemoryService {
  readonly folder: MemoryFolder;
  readonly #options: MemoryServiceOptions;
  readonly #recorded: RecordedProcesses;
  #running: RunningMemory | null = null;
  #activity: MemoryActivity = 'off';
  #did_not_start = false;
  #agent_is_missing = false;
  #night: Promise<void> | null = null;
  #work: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  readonly #closing = new AbortController();
  constructor(options: MemoryServiceOptions) {
    this.#options = options;
    this.folder = new MemoryFolder(options.database_path);
    this.#recorded = new RecordedProcesses(join(this.folder.root, 'processes.json'));
  }

  // What the page and the commands read.

  get choices(): MemoryChoices | null {
    return this.folder.read_choices();
  }
  get state(): MemoryState | null {
    return this.folder.read_state();
  }
  get available(): boolean {
    return this.#options.programs !== null;
  }
  get activity(): MemoryActivity {
    return this.#activity;
  }
  get night_runs(): boolean {
    return this.#night !== null;
  }
  get problem(): MemoryProblem | null {
    if (!this.choices?.enabled) return null;
    if (this.#options.programs === null) return { kind: 'not_in_package' };
    if (this.#did_not_start) return { kind: 'did_not_start' };
    const state = this.state;
    if (state?.last_night?.completed === false || state?.health_problem)
      return { kind: 'night_failed' };
    return null;
  }
  /** The one place where Panels can refuse a command of GBrain. */
  #client(): GBrainClient {
    if (!this.choices?.enabled)
      throw new PlannerError('memory_off', 'The memory is off. The User turns it on in Settings.');
    if (this.#running === null || this.#activity !== 'on')
      throw new PlannerError('memory_not_ready', 'The memory starts now. Try again in a minute.');
    return this.#running.client;
  }
  async commands(): Promise<readonly MemoryCommandDescription[]> {
    return this.#client().commands(this.#running?.stopping.signal);
  }
  async use(name: string, input: unknown): Promise<MemoryCommandAnswer> {
    return this.#client().use(name, input, this.#running?.stopping.signal);
  }
  /** From the record of GBrain itself. It has no failed calls and no search. */
  async tokens(): Promise<MemoryTokens | null> {
    if (this.#activity !== 'on' || this.#running === null) return null;
    const { client } = this.#running;
    const read = async (days: number) => {
      const { text } = await client.use('get_usage', { days });
      const { totals } = JSON.parse(text) as { totals: Record<string, number> };
      return ['input_tokens', 'output_tokens', 'cache_read_tokens', 'cache_write_tokens'].reduce(
        (sum, name) => sum + (totals[name] ?? 0),
        0,
      );
    };
    const [day, week, month, quarter] = await Promise.all([1, 7, 30, 90].map(read));
    return { day: day!, week: week!, month: month!, quarter: quarter! };
  }

  // What the person changes.

  change(choices: MemoryChoices, search_key?: string | null): void {
    const before = this.choices;
    this.folder.write_choices(choices);
    const plan_again =
      choices.enabled &&
      (!before?.enabled ||
        before.days_between_nights !== choices.days_between_nights ||
        before.time_zone !== choices.time_zone);
    this.#update_state({
      ...(plan_again ? { next_night: first_night(this.#local_time(choices)) } : {}),
      ...(search_key === undefined ? {} : { search_key }),
    });
    this.#options.announce();
    this.#apply();
  }
  /** The person says that the cause is gone, so the steps that GBrain stopped can run again. */
  try_again(): void {
    if (!this.choices?.enabled) return;
    void this.#queue(async () => {
      if (this.#running === null) return;
      const { gbrain } = this.#running;
      const { tripped } = JSON.parse(
        await gbrain.must(['dream', 'reset-key', '--list', '--json']),
      ) as { tripped: { base_key: string }[] };
      for (const { base_key } of tripped) await gbrain.must(['dream', 'reset-key', base_key]);
    });
    this.#plan_night();
  }

  // The life of the service.

  start(): void {
    this.#adopt_copy_choices();
    if (!this.available) return;
    if (this.choices?.enabled) this.#apply();
    this.#timer = setInterval(() => this.#check(), NIGHT_CHECK_SECONDS * 1000);
    this.#timer.unref();
  }
  async close(stop: StopOptions): Promise<void> {
    this.#closed = true;
    this.#closing.abort(new Error('Regular Staff stops'));
    clearInterval(this.#timer);
    await this.#stop_programs(
      Math.max(0, stop.deadline - monotonic_seconds() - DATABASE_FILES_STOP_SECONDS),
    );
  }
  async settled(): Promise<void> {
    await this.#work;
    await this.#night;
  }

  #local_time(choices: MemoryChoices) {
    return local_time(this.#options.now(), choices.time_zone);
  }
  #update_state(change: Partial<MemoryState>): MemoryState {
    const state = { ...(this.state ?? new_state()), ...change };
    this.folder.write_state(state);
    return state;
  }
  #set_activity(activity: MemoryActivity): void {
    this.#activity = activity;
    this.#options.announce();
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
      if (this.choices?.enabled) await this.#bring_up();
      else await this.#take_down();
    });
  }
  #check(): void {
    const choices = this.choices;
    if (this.#closed || !choices?.enabled) return;
    if (this.#night !== null) return;
    if (this.#activity === 'off' || this.#agent_is_missing) return this.#apply();
    const next = this.state?.next_night;
    if (this.#activity !== 'on' || !next) return;
    if (night_is_due(next, this.#local_time(choices), !this.#options.agents_work()))
      this.#plan_night();
  }
  /** First the settings, because a newer model of the family can be there since the last night. */
  #plan_night(): void {
    void this.#queue(() => this.#bring_up()).then(() => this.#start_night());
  }

  /** Brings the memory to what the person chose. When it runs, only the changes are written. */
  async #bring_up(): Promise<void> {
    const { programs, children } = this.#options;
    if (programs === null) return;
    const choices = this.choices!;
    try {
      if (this.#running === null) {
        this.#set_activity('starting');
        this.folder.make();
        await this.#recorded.end_leftovers();
        const state = this.#update_state({});
        const postgres = new MemoryPostgres(
          this.folder,
          programs,
          children,
          state.database_password,
          this.#closing.signal,
        );
        await postgres.stop_leftover();
        const answers = new MemoryAnswers((question) =>
          this.#options.ask(this.choices!.backend_key!, {
            ...question,
            folder: empty_folder(this.folder.root),
          }),
        );
        const stopping = new AbortController();
        const running: RunningMemory = {
          stopping,
          postgres,
          answers,
          programs: new Map(),
          agent: null,
          gbrain: undefined as unknown as GBrain,
          client: undefined as unknown as GBrainClient,
        };
        this.#running = running;
        await answers.start();
        await this.#open_database(running);
      }
      await this.#configure(this.#running, choices);
      this.#did_not_start = false;
      if (this.#activity !== 'on') this.#set_activity('on');
    } catch (error) {
      if (this.#closed) return;
      console.error('The memory did not start', error);
      this.#did_not_start = true;
      await this.#stop_programs(PROGRAMS_STOP_SECONDS);
      this.#set_activity('off');
    }
  }
  #gbrain(running: RunningMemory, own_agent: OwnAgent | null): GBrain {
    return new GBrain({
      program: this.#options.programs!.gbrain,
      folder: this.folder,
      children: this.#options.children,
      signal: this.#closing.signal,
      database_url: running.postgres.url,
      home_environment: this.#options.home_environment,
      answers: running.answers,
      search_key: this.state!.search_key,
      own_agent,
    });
  }

  /** Leaves a database of the shipped GBrain version, from nothing, a copy or an older version. */
  async #open_database(running: RunningMemory): Promise<void> {
    const { folder } = this;
    const { postgres } = running;
    const shipped = this.#options.gbrain_version;
    const version = this.state!.gbrain_version;
    // The way back of a Panels update: this older GBrain gets the data that it had.
    const went_back =
      version !== null &&
      version !== shipped &&
      copy_version(folder.copy_before_update) === shipped;
    const restored =
      existsSync(folder.load_copy_mark) ||
      (version === null && existsSync(join(folder.copy, 'database.dump')));
    const copy = restored ? folder.copy : went_back ? folder.copy_before_update : null;
    if (version === null && !restored) await rm(folder.database, { recursive: true, force: true });
    const is_new = !existsSync(folder.database);
    if (is_new) await postgres.make_folder();
    running.programs.set('postgres', await postgres.start(this.#recorded));
    this.#keep_on(running, 'postgres', () => postgres.start(this.#recorded));
    if (copy !== null) {
      await postgres.replace_database(join(copy, 'database.dump'));
      await this.#load_pages(join(copy, 'pages'));
      this.#update_state({ applied_settings: {}, gbrain_token: null, applied_search_key: null });
    } else if (version === null) await postgres.create_database();
    const gbrain = this.#gbrain(running, null);
    const init = ['init', '--url', postgres.url, '--no-embedding', '--non-interactive', '--json'];
    if (copy !== null) {
      await gbrain.must(init);
      await gbrain.take_over_pages();
    } else if (!existsSync(join(folder.brain, '.gbrain/config.json')))
      await gbrain.must([...init, '--content-root', folder.pages]);
    const present = copy === null ? version : copy_version(copy);
    if (present !== null && present !== shipped) {
      if (copy === null) await write_memory_copy(folder, postgres, folder.copy_before_update);
      await gbrain.must(['apply-migrations', '--yes']);
    }
    this.#update_state({
      gbrain_version: shipped,
      ...(version === null ? { applied_settings: {} } : {}),
      // A restored home has the choices of the old one, but no plan.
      next_night: this.state!.next_night ?? first_night(this.#local_time(this.choices!)),
    });
    await rm(folder.load_copy_mark, { force: true });
  }

  /** GBrain starts as a new installation, because its record of the old page folder is false now. */
  async #load_pages(copied: string): Promise<void> {
    const { folder } = this;
    for (const path of [folder.brain, folder.pages])
      await rm(path, { recursive: true, force: true });
    for (const name of await readdir(folder.root))
      if (name.startsWith('.gbrain-owner-')) await rm(join(folder.root, name));
    folder.make();
    await cp(copied, folder.pages, { recursive: true, preserveTimestamps: true });
  }

  async #configure(running: RunningMemory, choices: MemoryChoices): Promise<void> {
    const found = await this.#options.chosen_agent(choices);
    this.#agent_is_missing = found === null;
    const is_first_agent = found !== null && running.agent === null;
    const agent = (running.agent = found ?? running.agent);
    running.gbrain = this.#gbrain(running, agent?.own_agent ?? null);
    const { gbrain } = running;
    const wanted: Record<string, string> = {
      'memory.auto_writeback': 'off',
      'cycle.propose_takes.enabled': 'false',
      'agent.use_gateway_loop': 'true',
      'dream.patterns.source_slug_prefix': NOTES_FOLDER,
      'cycle.timezone': choices.time_zone,
      ...(agent && {
        'models.tier.utility': agent.gbrain_small_model,
        'models.tier.reasoning': agent.gbrain_middle_model,
        'models.tier.deep': agent.gbrain_middle_model,
        'models.tier.subagent': agent.gbrain_middle_model,
        'facts.extraction_model': agent.small_model_takes_facts
          ? agent.gbrain_small_model
          : agent.gbrain_middle_model,
      }),
    };
    const { applied_settings } = this.state!;
    const changed = Object.entries(wanted).filter(
      ([key, value]) => applied_settings[key] !== value,
    );
    for (const [key, value] of changed) await gbrain.must(['config', 'set', key, value]);
    if (Object.keys(applied_settings).length === 0)
      await gbrain.must(['transcripts', 'archive', 'off']);
    if (changed.length)
      this.#update_state({ applied_settings: { ...applied_settings, ...wanted } });

    let state = this.state!;
    const new_search = state.search_key !== state.applied_search_key;
    if (new_search && (state.search_key === null) !== (state.applied_search_key === null))
      await gbrain.must([
        'init',
        '--force',
        ...(state.search_key === null ? ['--no-embedding'] : ['--embedding-model', SEARCH_MODEL]),
        '--non-interactive',
        '--json',
      ]);
    if (state.gbrain_token === null) {
      // A restored database has the token of the old home under this name.
      await gbrain.run(['auth', 'revoke', 'panels']);
      const token = token_in.exec(await gbrain.must(['auth', 'create', 'panels']))?.[0];
      if (token === undefined) throw new Error('GBrain gave no token');
      state = this.#update_state({ gbrain_token: token });
    }
    if (changed.length === 0 && !new_search && !is_first_agent && running.programs.has('server'))
      return;
    this.#set_activity('starting');
    await this.#stop_children(running, ['server', 'job_worker'], PROGRAMS_STOP_SECONDS);
    const port = await free_port();
    const owner_token = randomBytes(32).toString('hex');
    running.client = new GBrainClient(port, state.gbrain_token!);
    const start_server = async () => gbrain.start_server(port, owner_token, this.#recorded);
    const start_job_worker = async () => gbrain.start_job_worker(this.#recorded);
    running.programs.set('server', await start_server());
    this.#keep_on(running, 'server', start_server);
    await this.#server_ready(running);
    running.programs.set('job_worker', await start_job_worker());
    this.#keep_on(running, 'job_worker', start_job_worker);
    if (new_search) {
      this.#update_state({ applied_search_key: state.search_key });
      if (state.search_key !== null) {
        // The page names the cost before the person saves the key. Each night tries again.
        const { code, err } = await gbrain.run(['embed', '--stale', '--yes']);
        if (code !== 0) console.error('Better search has no old pages yet', err.slice(-1000));
      }
    }
  }
  async #server_ready(running: RunningMemory): Promise<void> {
    const limit = monotonic_seconds() + START_LIMIT_SECONDS;
    while (!(await running.client.healthy())) {
      running.stopping.signal.throwIfAborted();
      if (monotonic_seconds() > limit) throw new Error('The GBrain server did not start');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  /** A program that ends without our request starts again, with a longer wait each time. */
  #keep_on(
    running: RunningMemory,
    name: 'postgres' | 'server' | 'job_worker',
    start: () => Promise<ChildProcess>,
  ): void {
    const watch = async (child: ChildProcess): Promise<void> => {
      let attempt = 0;
      for (let current = child; ;) {
        const started = monotonic_seconds();
        await child_lifetime(current).exited;
        // A stop takes the program out of the list before it ends it.
        if (running.programs.get(name) !== current) return;
        console.error(`The ${name} of the memory ended and starts again`, current.exitCode);
        if (monotonic_seconds() - started > 600) attempt = 0;
        const wait = RESTART_WAITS_SECONDS[Math.min(attempt++, RESTART_WAITS_SECONDS.length - 1)]!;
        await new Promise((resolve) => setTimeout(resolve, wait * 1000));
        if (running.programs.get(name) !== current) return;
        try {
          current = await start();
          running.programs.set(name, current);
        } catch (error) {
          console.error(`The ${name} of the memory did not start again`, error);
        }
      }
    };
    void watch(running.programs.get(name)!);
  }

  #start_night(): void {
    const running = this.#running;
    if (this.#night !== null || running === null || this.#activity !== 'on' || this.#closed) return;
    if (this.#agent_is_missing) return;
    this.#night = this.#run_night(running)
      .catch((error: unknown) => {
        if (!running.stopping.signal.aborted)
          console.error('The night of the memory failed', error);
      })
      .finally(() => {
        this.#night = null;
        this.#options.announce();
      });
    this.#options.announce();
  }
  /** A night that a stop ends has no end record, so it is due again after the start. */
  async #run_night(running: RunningMemory): Promise<void> {
    const { signal } = running.stopping;
    const started = this.#options.now();
    const choices = this.choices!;
    const { gbrain } = running;
    const night = await gbrain.run(['dream', '--source', 'default', '--json'], {
      limit_seconds: null,
      signal,
    });
    signal.throwIfAborted();
    writeFileSync(join(this.folder.logs, 'last-night.json'), night.out + night.err, {
      mode: 0o600,
    });
    const health = await gbrain.run(['doctor', '--alert', '--json'], { signal });
    signal.throwIfAborted();
    if (health.code !== 0)
      writeFileSync(join(this.folder.logs, 'last-health.json'), health.out + health.err, {
        mode: 0o600,
      });
    const unknown = health.code === HEALTH_UNKNOWN;
    this.#update_state({
      last_night: {
        started_at: started.toISOString(),
        ended_at: this.#options.now().toISOString(),
        completed: night.code === 0,
      },
      next_night: days_after(
        local_time(started, choices.time_zone).date,
        this.choices!.days_between_nights,
      ),
      health_unknown: unknown,
      health_problem: health.code === HEALTH_ACT || (unknown && this.state!.health_unknown),
    });
  }

  /** The notes stay. A copy of the last state goes in each later backup. */
  async #take_down(): Promise<void> {
    const running = this.#running;
    if (running === null) return;
    this.#set_activity('stopping');
    running.stopping.abort(new Error('The memory was turned off'));
    await Promise.all([
      this.#stop_children(running, ['job_worker', 'server'], PROGRAMS_STOP_SECONDS),
      this.#night,
    ]);
    try {
      await write_memory_copy(this.folder, running.postgres);
    } catch (error) {
      console.error('The memory has no new copy for the backup', error);
    }
    await this.#stop_programs(PROGRAMS_STOP_SECONDS);
    this.#did_not_start = false;
    this.#set_activity('off');
  }
  async #stop_programs(seconds: number): Promise<void> {
    const running = this.#running;
    if (running === null) return;
    this.#running = null;
    running.stopping.abort(new Error('The memory stops'));
    await Promise.all([
      running.answers.stop(),
      this.#stop_children(running, ['job_worker', 'server'], seconds),
      this.#night,
    ]);
    await this.#stop_children(running, ['postgres'], DATABASE_FILES_STOP_SECONDS, 'SIGINT');
  }
  async #stop_children(
    running: RunningMemory,
    names: readonly ('postgres' | 'server' | 'job_worker')[],
    seconds: number,
    signal: NodeJS.Signals = 'SIGTERM',
  ): Promise<void> {
    await Promise.all(
      names.map(async (name) => {
        const child = running.programs.get(name);
        if (child === undefined) return;
        running.programs.delete(name);
        signal_child(child, signal, name !== 'postgres');
        const timer = setTimeout(() => signal_child(child, 'SIGKILL'), seconds * 1000);
        await child_lifetime(child).exited;
        clearTimeout(timer);
      }),
    );
  }

  /** A restored or moved home has the choices only in the copy. */
  #adopt_copy_choices(): void {
    const copied = join(this.folder.copy, 'choices.json');
    if (!existsSync(copied)) return;
    if (this.choices === null || existsSync(this.folder.load_copy_mark))
      this.folder.write_choices(JSON.parse(readFileSync(copied, 'utf8')) as MemoryChoices);
  }
}
const HEALTH_ACT = 17;
const HEALTH_UNKNOWN = 18;
