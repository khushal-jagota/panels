import { ingest_chats, type ChatFormat } from '../chats.ts';
import type { ReadPicture } from './media.ts';
import { clean_text } from '../secrets.ts';
import { search_answer } from './stage_results.ts';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { cp, mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import { refusal_from_words } from '../../drivers/core/question.ts';
import { PlannerError } from '../../core/contracts.ts';
import { atomic_write_json } from '../../environments/updates/attempts.ts';
import type { OwnedChildProcesses, StopOptions } from '../../lifecycle/contracts.ts';
import { child_lifetime, signal_child } from '../../lifecycle/owned_processes.ts';
import { monotonic_seconds } from '../../lifecycle/configuration.ts';
import type {
  BrainState,
  BroughtPages,
  ChosenModels,
  FoundClaim,
  MacAddress,
  MacSource,
  MemoryActivity,
  MemoryCommandAnswer,
  MemoryCommandDescription,
  MemoryTokens,
  OutsideSource,
  SummaryFallback,
  SearchAccess,
  Talk,
} from '../contracts.ts';
import { MAC_SOURCE_IDS } from '../contracts.ts';
import type { MemoryFolder } from '../folder.ts';
import { bring_pages } from './bring.ts';
import { CLAIM_PAGE_TYPES, judge_claim, read_claims } from './claims.ts';
import { LearnedPages } from '../learning/pages.ts';
import { with_installed_skills } from './installed_skills.ts';
import { GBrainClient } from './client.ts';
import { EPISODE_COMMAND, read_episodes } from './episodes.ts';
import {
  DATABASE_FILES_STOP_SECONDS,
  FIRST_START_BYTES,
  LATER_START_BYTES,
  PROGRAMS_STOP_SECONDS,
  RESTART_WAITS_SECONDS,
  START_LIMIT_SECONDS,
} from './configuration.ts';
import {
  OWNER_MARKS,
  renew_copy,
  write_copy_before_going_back,
  write_copy_before_update,
} from './copy.ts';
import { GBrain, SEARCH_MODELS, model_name } from './gbrain.ts';
import { write_page_types_and_file_store } from './page_types.ts';
import { MemoryPostgres } from './postgres.ts';
import { free_port } from '../command.ts';
import { NO_RULES } from '../commands.ts';
import { RecordedProcesses } from './processes.ts';
import type { ProgramsDownload, ShippedPrograms } from './programs.ts';
import { TooLittleRam } from './ram.ts';

/** GBrain got no answer from this model. */
export class SilentModel extends Error {
  readonly size: 'small' | 'middle';
  constructor(size: SilentModel['size']) {
    super(`The ${size} model did not answer GBrain`);
    this.size = size;
  }
}
export interface BrainSettings {
  /** For the setup: both models must answer GBrain before the memory is on. */
  readonly asks_models?: boolean;
  readonly time_zone: string;
  /** Null keeps the last ones. Searches and saves need no model. */
  readonly models: ChosenModels | null;
  readonly search: SearchAccess | null;
  /** The private address where GBrain asks a model. */
  readonly answers: { readonly address: string; readonly key: string };
  readonly suggests_claims: boolean;
  readonly publish_skills: boolean;
  readonly publish_advisor: boolean;
  readonly saves_during_chat: boolean;
  /** Ends when the person turns the memory off, so that a download stops at once. */
  readonly getting_programs?: AbortSignal;
}
export interface BrainOptions {
  readonly folder: MemoryFolder;
  readonly gbrain_version: string;
  /** Null when the package has none. */
  readonly programs: ShippedPrograms | null;
  readonly children: OwnedChildProcesses;
  readonly home_environment: Readonly<Record<string, string | undefined>>;
  free_ram(needed_bytes: number, signal: AbortSignal): Promise<number>;
  activity_changed(): void;
}
type ProgramName = 'postgres' | 'server' | 'job_worker';
interface RunningBrain {
  readonly stopping: AbortController;
  readonly postgres: MemoryPostgres;
  readonly programs: Map<ProgramName, ChildProcess>;
  models: ChosenModels | null;
  gbrain: GBrain;
  client: GBrainClient;
  agents_client: GBrainClient;
  /** What a stop waits for: the night and the readings. It ends all but the reading of a Mac. */
  readonly work: Set<Promise<unknown>>;
  /**
   * An answer to a claim and an end of the server take turns. GBrain loses a claim whose accept has
   * no server.
   */
  turn: Promise<unknown>;
  /** The sources outside that GBrain knows, asked one time. */
  sources: Set<string>;
  archived: Set<string>;
  stopped_summaries: Set<string>;
  /** The pass for search that the programs have. */
  search_key: string | null;
  sending_pages: { readonly stop: AbortController; readonly ended: Promise<void> } | null;
}
const token_in = /gbrain_[A-Za-z0-9_-]+/;
const OWNER = 'home-owner';
/** `gbrain jobs list` gives 20 without a number. */
const ALL_JOBS = 1_000_000;
const CLAIMS_SWITCH = 'cycle.propose_takes.enabled';
/** The answers of `gbrain doctor --alert`. */
const HEALTH_ACT = 17;
const HEALTH_UNKNOWN = 18;

/** Keeps GBrain and its database running with the given settings. */
export class Brain {
  readonly #options: BrainOptions;
  readonly #recorded: RecordedProcesses;
  readonly #closing = new AbortController();
  #running: RunningBrain | null = null;
  #activity: MemoryActivity = 'off';
  constructor(options: BrainOptions) {
    this.#options = options;
    this.#recorded = new RecordedProcesses(join(options.folder.root, 'processes.json'));
  }
  get available(): boolean {
    return this.#options.programs !== null;
  }
  get activity(): MemoryActivity {
    return this.#activity;
  }

  /** What the first start must download. Null when it is here. */
  get programs_download(): ProgramsDownload | null {
    return this.#options.programs?.download ?? null;
  }

  /** Does nothing while GBrain runs. A start without enough RAM stops the whole home from answering. */
  async check_room(): Promise<void> {
    if (this.#running !== null) return;
    const { folder, gbrain_version, free_ram } = this.#options;
    const state = this.#state;
    const is_ready =
      state?.gbrain_version === gbrain_version && !state.database_is_changing && !folder.loads_copy;
    const needed = is_ready ? LATER_START_BYTES : FIRST_START_BYTES;
    const free = await free_ram(needed, this.#closing.signal);
    if (free < needed) throw new TooLittleRam(free, needed);
    await this.#options.programs?.check_disk();
  }
  /** Starts GBrain, or changes only what differs. After a failure, nothing runs. */
  async run(settings: BrainSettings): Promise<void> {
    try {
      this.#closing.signal.throwIfAborted();
      if (this.#running === null) await this.#start(settings);
      this.#closing.signal.throwIfAborted();
      await this.#configure(this.#running!, settings);
      if (settings.asks_models) await this.#ask_models(this.#running!);
      if (this.#activity !== 'on') this.#set_activity('on');
    } catch (error) {
      if (!this.#closing.signal.aborted) {
        await this.#stop_programs(PROGRAMS_STOP_SECONDS);
        this.#set_activity('off');
      }
      throw error;
    }
  }
  /**
   * The notes stay. A copy of the last state goes in each later backup. With a limit the server
   * stops, so there is no time for a copy and the brain does not run again.
   */
  async stop(limit?: StopOptions): Promise<void> {
    if (limit !== undefined) {
      this.#closing.abort(new Error('Regular Staff stops'));
      const seconds = limit.deadline - monotonic_seconds() - DATABASE_FILES_STOP_SECONDS;
      return this.#stop_programs(Math.max(0, seconds));
    }
    const running = this.#running;
    if (running === null) return;
    this.#set_activity('stopping');
    running.stopping.abort(new Error('The memory was turned off'));
    await Promise.all([...running.work, running.sending_pages?.ended]);
    try {
      // GBrain still runs, so that it can finish its work. A copy needs that.
      await renew_copy(this.#options.folder, running.postgres);
    } catch (error) {
      console.error('The memory has no new copy for the backup', error);
    }
    await this.#stop_programs(PROGRAMS_STOP_SECONDS);
    this.#set_activity('off');
  }
  /** GBrain lists the commands of the ordinary agent login with its current settings. */
  async commands(): Promise<readonly MemoryCommandDescription[]> {
    const { agents_client, stopping } = this.#ready();
    return [...(await agents_client.commands(stopping.signal)), EPISODE_COMMAND];
  }
  async use(name: string, input: unknown): Promise<MemoryCommandAnswer> {
    const { agents_client, gbrain, stopping } = this.#ready();
    if (name === EPISODE_COMMAND.name) return read_episodes(gbrain, input, stopping.signal);
    if (name === NO_RULES.command) return NO_RULES.answer;
    if (!(await this.commands()).some((command) => command.name === name))
      throw new PlannerError('not_found', 'There is no such command');
    const answer = await agents_client.use(name, input, stopping.signal);
    if (
      (name === 'list_skills' || name === 'get_skill') &&
      this.#state?.applied_settings['mcp.publish_skills'] === 'true'
    )
      return with_installed_skills(this.#options.programs!.skills, name, input, answer);
    return ['query', 'search', 'search_exact'].includes(name) ? search_answer(answer) : answer;
  }
  /** On every page. */
  async use_for_learning(name: string, input: unknown): Promise<MemoryCommandAnswer> {
    const { client, gbrain, stopping } = this.#ready();
    if (name === EPISODE_COMMAND.name) return read_episodes(gbrain, input, stopping.signal);
    return client.use(name, input, stopping.signal);
  }
  read_media(path: string, read_picture: ReadPicture, from: number) {
    const running = this.#ready();
    return this.#until_stop(running, running.gbrain.read_media(path, read_picture, from));
  }
  ingest_chats(format: ChatFormat, chats: unknown[], preview: boolean) {
    const running = this.#ready();
    return this.#until_stop(
      running,
      ingest_chats(running.gbrain, this.#options.folder.temporary, format, chats, preview),
    );
  }
  store_file(path: string, slug: string) {
    const running = this.#ready();
    return this.#until_stop(running, running.gbrain.store_file(path, slug));
  }
  async remove_picture(name: string) {
    const running = this.#ready();
    await this.#until_stop(running, running.gbrain.remove_picture(name));
  }
  async index_picture(path: string, slug: string) {
    const running = this.#ready();
    try {
      await this.#until_stop(running, running.gbrain.index_picture(path, slug));
    } catch (error) {
      // The description and original are usable. Retry with other search data.
      this.#update_state({ applied_picture_key: null });
      if (!running.stopping.signal.aborted)
        console.error('Picture search is waiting for the search service', error);
    }
  }
  async save_copy() {
    await renew_copy(this.#options.folder, this.#ready().postgres);
  }
  async extract_links() {
    await this.#ready().gbrain.must(
      ['extract', 'links', '--source', 'db', '--source-id', 'default', '--json'],
      { limit_seconds: 180 },
    );
  }
  /**
   * GBrain counts a link in the text of a page only after its sweep. The answer has one line for
   * each link back that is missing: the page that needs it, and the page that it must name.
   */
  async check_links(): Promise<readonly string[]> {
    const { gbrain } = this.#ready();
    await gbrain.must(['sweep', '--once']);
    const { pages } = this.#options.folder;
    const found = await gbrain.must(['check-backlinks', 'check', '--dir', pages]);
    return [...found.matchAll(/^ {2}(\S.* <- .*\S)$/gm)].map(([, line]) => line!);
  }
  /** The pages that fit what is said now. With cards, GBrain also gives what it knows about each. */
  async bring(talk: Talk, with_cards: boolean, limit: AbortSignal): Promise<BroughtPages | null> {
    const { client, stopping } = this.#ready();
    const signal = AbortSignal.any([stopping.signal, limit]);
    return bring_pages((name, input) => client.use(name, input, signal), talk, with_cards);
  }
  /** Takes what is new on the Mac behind the address. The first time it takes 30 days of messages. */
  async read_mac(source: MacSource, address: MacAddress, time_zone: string): Promise<void> {
    const running = this.#ready();
    if (running.archived.has(MAC_SOURCE_IDS[source]))
      throw new Error('Restore the source before reading it.');
    return this.#until_stop(running, this.#read_mac(running.gbrain, source, address, time_zone));
  }
  async #read_mac(gbrain: GBrain, source: MacSource, address: MacAddress, time_zone: string) {
    if (this.#state!.source_ports?.[source] !== address.port)
      await this.#add_source(gbrain, source, address, time_zone);
    // A stop waits for this. After a read that is cut off, there is often no new copy for the backup.
    const { code, out, err } = await gbrain.run(['sync', '--source', MAC_SOURCE_IDS[source]], {
      limit_seconds: null,
    });
    if (code === 0) return;
    // The text of GBrain can name a chat, so the log gets only its code and how many failed.
    const partial = /^Sync PARTIAL \[(\w+)\](?:: (\d+) )?/m.exec(out)?.slice(1).filter(Boolean);
    throw new Error(
      /Error \[\w+\]/.exec(err)?.[0] ?? partial?.join(', ') ?? `sync ended with ${code}`,
    );
  }
  /** Null when a stop ended it. */
  async night(): Promise<{ readonly completed: boolean; readonly healthy: boolean } | null> {
    const running = this.#ready();
    return this.#until_stop(
      running,
      this.#run_night(running).catch((error: unknown) => {
        if (running.stopping.signal.aborted) return null;
        throw error;
      }),
    );
  }
  /** The claims of all nights that wait for an answer. */
  async claims(): Promise<readonly FoundClaim[]> {
    const { gbrain, stopping } = this.#ready();
    return read_claims(gbrain, stopping.signal);
  }
  /** False when the page of the claim is gone. A restart for a new setting makes it wait. */
  async judge(claim: FoundClaim, accepted: boolean): Promise<boolean> {
    const running = this.#running ?? this.#ready();
    const answer = this.#in_turn(running, () => {
      running.stopping.signal.throwIfAborted();
      return judge_claim(running.gbrain, claim, accepted);
    });
    return this.#until_stop(running, answer);
  }
  is_archived(id: string) {
    return this.#ready().archived.has(id);
  }
  async registered_sources() {
    const running = this.#ready();
    return this.#until_stop(running, running.gbrain.sources());
  }
  async archive(id: string, archive: boolean) {
    const running = this.#ready();
    const change = this.#in_turn(running, async () => {
      const found = (await running.gbrain.sources()).find((source) => source.id === id);
      if (!found || id === 'default')
        throw new PlannerError('validation', 'No such account source.');
      if (found.archived === archive) return;
      const options = !archive && id === MAC_SOURCE_IDS.contacts ? ['--no-federate'] : [];
      await running.gbrain.must(['sources', archive ? 'archive' : 'restore', id, ...options], {
        signal: running.stopping.signal,
      });
      if (archive) running.archived.add(id);
      else running.archived.delete(id);
    });
    await this.#until_stop(running, change);
  }
  /** Brings what is new in one source outside into the memory. */
  async read(source: OutsideSource): Promise<void | SummaryFallback> {
    const running = this.#ready();
    return this.#until_stop(running, this.#read(running, source));
  }
  /** The steps that GBrain stopped after some failures can run again. */
  async try_again(): Promise<void> {
    if (this.#running === null) return;
    await this.#retry_jobs_without_room(this.#running.gbrain);
    const { gbrain } = this.#running;
    const { tripped } = JSON.parse(
      await gbrain.must(['dream', 'reset-key', '--list', '--json']),
    ) as { tripped: { base_key: string }[] };
    for (const { base_key } of tripped) await gbrain.must(['dream', 'reset-key', base_key]);
  }
  /** A used-up account also takes the tries of GBrain's own jobs, and a dead job stays dead. */
  async #retry_jobs_without_room(gbrain: GBrain, signal?: AbortSignal): Promise<void> {
    const dead = JSON.parse(
      await gbrain.must(
        ['jobs', 'list', '--status', 'dead', '--limit', String(ALL_JOBS), '--json'],
        signal && { signal },
      ),
    ) as { id: number; error_text: string | null }[];
    for (const { id, error_text } of dead)
      if (refusal_from_words(error_text ?? '') === 'usage_limit')
        await gbrain.run(['jobs', 'retry', String(id)], signal && { signal });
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

  #ready(): RunningBrain {
    if (this.#running === null || this.#activity !== 'on')
      throw new PlannerError('memory_not_ready', 'The memory starts now. Try again in a minute.');
    return this.#running;
  }
  get #state() {
    return this.#options.folder.read_state();
  }
  #update_state(change: Partial<BrainState>) {
    return this.#options.folder.change_state(change);
  }
  #set_activity(activity: MemoryActivity): void {
    this.#activity = activity;
    this.#options.activity_changed();
  }

  async #start(settings: BrainSettings): Promise<void> {
    const { getting_programs } = settings;
    const { folder, programs, children } = this.#options;
    if (programs === null) throw new Error('This package has no programs for the memory');
    this.#set_activity('starting');
    folder.make();
    // Programs of a home that ended suddenly still hold RAM.
    await this.#recorded.end_leftovers();
    await this.check_room();
    await programs.unpack(
      AbortSignal.any([this.#closing.signal, ...(getting_programs ? [getting_programs] : [])]),
    );
    const postgres = new MemoryPostgres(
      folder,
      programs,
      children,
      this.#update_state({}).database_password,
      this.#closing.signal,
      await free_port(),
    );
    await postgres.stop_leftover();
    const running: RunningBrain = {
      stopping: new AbortController(),
      postgres,
      programs: new Map(),
      models: null,
      gbrain: undefined as unknown as GBrain,
      client: undefined as unknown as GBrainClient,
      agents_client: undefined as unknown as GBrainClient,
      work: new Set(),
      turn: Promise.resolve(),
      sources: new Set(),
      archived: new Set(),
      stopped_summaries: new Set(),
      search_key: null,
      sending_pages: null,
    };
    // A stop during the start must find the programs.
    this.#running = running;
    await this.#open_database(running, settings);
    for (const { id, archived } of await running.gbrain.sources()) {
      running.sources.add(id);
      if (archived) running.archived.add(id);
    }
  }
  async #ask_models({ gbrain, models }: RunningBrain): Promise<void> {
    const sizes = ['small', 'middle'] as const;
    const answers = await Promise.all(
      sizes.map((size) => models === null || gbrain.gets_answer(models[size])),
    );
    const silent = sizes.find((_, index) => !answers[index]);
    if (silent) throw new SilentModel(silent);
  }
  #gbrain(postgres: MemoryPostgres, { search, answers }: BrainSettings): GBrain {
    const { programs, folder, children, home_environment } = this.#options;
    return new GBrain({
      program: programs!.gbrain,
      folder,
      children,
      signal: this.#closing.signal,
      database_url: postgres.url,
      home_environment,
      answers,
      search,
    });
  }

  /** Leaves a database of the shipped GBrain version, from nothing, a copy or an older version. */
  async #open_database(running: RunningBrain, settings: BrainSettings): Promise<void> {
    const { folder, gbrain_version: shipped } = this.#options;
    const { postgres } = running;
    const { gbrain_version: version, database_is_changing } = this.#state!;
    const restored = folder.loads_copy;
    const version_before_update = folder.read_copy_facts(folder.copy_before_update)?.gbrain_version;
    // The way back of a Regular Staff update: this older GBrain gets the data that it had. Or a stop cut
    // off a change of the database, and then only this copy is whole.
    const goes_back =
      !restored &&
      (database_is_changing ||
        (version !== null && version !== shipped && version_before_update === shipped));
    if (version === null && !restored) await rm(folder.database, { recursive: true, force: true });
    if (!existsSync(folder.database)) await postgres.make_folder();
    const started = postgres.start(this.#recorded);
    running.programs.set('postgres', started);
    await postgres.ready(started);
    this.#keep_on(running, 'postgres', () => postgres.start(this.#recorded));
    if (restored || goes_back) {
      if (goes_back) {
        // During a change the memory is not on, and its copy is there already.
        if (!database_is_changing) await write_copy_before_going_back(folder, postgres);
        this.#update_state({ database_is_changing: true });
      }
      const copy = restored ? folder.copy : folder.copy_before_update;
      await postgres.replace_database(join(copy, 'database.dump'));
      if (restored) await this.#load_pages(copy);
      else {
        await this.#put_back(join(copy, 'pages'), folder.pages);
        await this.#put_back(join(copy, 'clones'), folder.clones);
      }
      const saved_pages = join(copy, basename(folder.pages_before_agent));
      await rm(folder.pages_before_agent, { force: true });
      if (existsSync(saved_pages)) await cp(saved_pages, folder.pages_before_agent);
      const copied_at = Date.parse(folder.read_copy_facts(copy)?.copied_at ?? '') || 0;
      const back_to = Math.floor(copied_at / 1000);
      this.#update_state({
        went_back_to: Math.min(this.#state!.went_back_to ?? back_to, back_to),
        applied_settings: {},
        gbrain_token: null,
        agents_login: null,
        applied_search_service: null,
        applied_search_key: null,
        applied_picture_key: null,
        source_ports: {},
      });
    } else if (version === null) await postgres.create_database();
    const gbrain = (running.gbrain = this.#gbrain(postgres, settings));
    const init = ['init', '--no-embedding', '--non-interactive', '--json'];
    if (restored) {
      // The setup refuses a database whose record still names the old page folder.
      await gbrain.take_over_pages();
      await gbrain.must(init);
    } else if (!existsSync(join(folder.brain, '.gbrain/config.json')))
      await gbrain.must([...init, '--content-root', folder.pages]);
    write_page_types_and_file_store(folder);
    const present = restored
      ? (folder.read_copy_facts(folder.copy)?.gbrain_version ?? null)
      : goes_back
        ? version_before_update
        : version;
    if (present !== null && present !== shipped) {
      if (!restored && !goes_back) {
        await write_copy_before_update(folder, postgres);
        this.#update_state({ database_is_changing: true });
      }
      await gbrain.must(['apply-migrations', '--yes']);
    }
    let personal_pages_created = this.#state!.personal_pages_created === true;
    if (!personal_pages_created || restored || goes_back || version === null) {
      try {
        await gbrain.personal_pages();
        personal_pages_created = true;
      } catch (error) {
        personal_pages_created = false;
        console.error(
          'Personal pages will be tried again at the next start',
          clean_text(String(error)),
        );
      }
    }
    this.#update_state({
      personal_pages_created,
      gbrain_version: shipped,
      database_is_changing: false,
      ...(version === null ? { applied_settings: {} } : {}),
    });
    await rm(folder.load_copy_mark, { force: true });
  }

  /** Into the same home. GBrain knows each folder itself and its marks, so both stay. */
  async #put_back(copied: string, live: string): Promise<void> {
    const wanted = new Set(existsSync(copied) ? await readdir(copied) : []);
    for (const name of existsSync(live) ? await readdir(live) : [])
      if (!wanted.has(name) && !OWNER_MARKS.has(name))
        await rm(join(live, name), { recursive: true });
    if (wanted.size) await mkdir(live, { recursive: true });
    for (const name of wanted) {
      const [from, to] = [join(copied, name), join(live, name)];
      if ((await stat(from)).isDirectory()) await this.#put_back(from, to);
      else await cp(from, to, { preserveTimestamps: true });
    }
  }
  /** GBrain starts as a new installation, because its record of the old page folder is false now. */
  async #load_pages(copy: string): Promise<void> {
    const { folder } = this.#options;
    for (const path of [folder.brain, folder.pages, folder.files])
      await rm(path, { recursive: true, force: true });
    for (const name of await readdir(folder.root))
      if (name.startsWith('.gbrain-owner-')) await rm(join(folder.root, name));
    folder.make();
    for (const name of ['pages', 'files'] as const)
      if (existsSync(join(copy, name)))
        await cp(join(copy, name), folder[name], { recursive: true, preserveTimestamps: true });
  }

  async #configure(running: RunningBrain, settings: BrainSettings): Promise<void> {
    const are_first_models = settings.models !== null && running.models === null;
    const models = (running.models = settings.models ?? running.models);
    const gbrain = (running.gbrain = this.#gbrain(running.postgres, settings));
    const wanted: Record<string, string> = {
      'memory.auto_writeback': settings.saves_during_chat ? 'salient' : 'off',
      [CLAIMS_SWITCH]: String(settings.suggests_claims),
      'mcp.publish_skills': String(settings.publish_skills),
      'mcp.publish_advisor': String(settings.publish_advisor),
      'cycle.propose_takes.types': JSON.stringify(CLAIM_PAGE_TYPES),
      'agent.use_gateway_loop': 'true',
      'dream.patterns.enabled': 'true',
      'dream.patterns.source_slug_prefix': 'sources/notes',
      'cycle.timezone': settings.time_zone,
      'search.reranker.enabled': String(settings.search?.service === 'voyage'),
      ...(settings.search?.service === 'voyage' && {
        'provider_base_urls.voyage': settings.search.address,
      }),
      ...(models && {
        'models.tier.utility': model_name(models.small),
        'models.tier.reasoning': model_name(models.middle),
        'models.tier.deep': model_name(models.deep ?? models.middle),
        'models.tier.subagent': model_name(models.subagent ?? models.middle),
        'facts.extraction_model': model_name(
          models.small_model_takes_facts ? models.small : models.middle,
        ),
      }),
    };
    const { applied_settings } = this.#state!;
    const changed = Object.entries(wanted).filter(
      ([key, value]) => applied_settings[key] !== value,
    );
    for (const [key, value] of changed) await gbrain.must(['config', 'set', key, value]);
    if (Object.keys(applied_settings).length === 0)
      await gbrain.must(['transcripts', 'archive', 'off']);
    if (changed.length)
      this.#update_state({ applied_settings: { ...applied_settings, ...wanted } });

    let state = this.#state!;
    const { search } = settings;
    const service = search?.service ?? null;
    const search_key = search?.key ?? null;
    const new_service = service !== state.applied_search_service;
    if (state.gbrain_token === null) {
      // A restored database has the token of the old home under this name.
      await gbrain.run(['auth', 'revoke', 'panels']);
      const token = token_in.exec(await gbrain.must(['auth', 'create', 'panels']))?.[0];
      if (token === undefined) throw new Error('GBrain gave no token');
      // GBrain shows messages and contacts only to the owner, so each login belongs to it.
      // A restored database has this member, and then adding it fails.
      await gbrain.run(['access', 'member', 'add', OWNER]);
      await gbrain.must(['access', 'owner', 'set', OWNER]);
      await gbrain.must(['auth', 'rescope', '--token', 'panels', '--member', OWNER]);
      state = this.#update_state({ gbrain_token: token });
    }
    if (!state.agents_login)
      state = this.#update_state({ agents_login: await gbrain.new_agents_login(OWNER) });
    else if (!state.agents_login.folder_limits_removed) {
      // GBrain renews the grant. The next connection exchanges it for a fresh access token.
      await gbrain.must([
        'auth',
        'rescope-client',
        state.agents_login.client_id,
        '--bound-slug-prefixes',
        'none',
      ]);
      state = this.#update_state({
        agents_login: { ...state.agents_login, folder_limits_removed: true },
      });
    }
    if (
      changed.length === 0 &&
      !new_service &&
      search_key === running.search_key &&
      !are_first_models &&
      running.programs.has('server')
    )
      return this.#send_pages(running, search);
    this.#set_activity('starting');
    return this.#in_turn(running, () => this.#start_programs(running, settings, new_service));
  }
  /** Again, when they run already. */
  async #start_programs(
    running: RunningBrain,
    settings: BrainSettings,
    new_service: boolean,
  ): Promise<void> {
    const { gbrain } = running;
    const { search } = settings;
    const state = this.#state!;
    running.sending_pages?.stop.abort(new Error('The search changes'));
    await Promise.all([
      this.#stop_children(running, ['server', 'job_worker'], PROGRAMS_STOP_SECONDS),
      running.sending_pages?.ended,
    ]);
    running.sending_pages = null;
    if (new_service) await this.#change_search_service(running, settings);
    const port = await free_port();
    const owner_token = randomBytes(32).toString('hex');
    running.client = new GBrainClient(port, state.gbrain_token!);
    running.agents_client = new GBrainClient(port, state.agents_login!);
    const start_server = () => gbrain.start_server(port, owner_token, this.#recorded);
    const start_job_worker = () => gbrain.start_job_worker(this.#recorded);
    running.programs.set('server', start_server());
    this.#keep_on(running, 'server', start_server);
    await this.#server_ready(running);
    running.programs.set('job_worker', start_job_worker());
    this.#keep_on(running, 'job_worker', start_job_worker);
    running.search_key = search?.key ?? null;
    this.#send_pages(running, search);
  }
  /** A service that is away must not keep the memory off. The next night tries again. */
  async #change_search_service(running: RunningBrain, settings: BrainSettings): Promise<void> {
    const service = settings.search?.service ?? null;
    try {
      const without_key = this.#gbrain(running.postgres, { ...settings, search: null });
      await without_key.allow_search_data(service !== null);
      if (service !== null) await running.gbrain.move_search_data(service, 'prepare');
      this.#update_state({
        applied_search_service: service,
        applied_search_key: null,
        applied_picture_key: null,
      });
    } catch (error) {
      this.#closing.signal.throwIfAborted();
      console.error('The search service of the memory did not change', error);
    }
  }
  /** Searches and saves work meanwhile. A large memory can take long with a new key. */
  #send_pages(running: RunningBrain, search: SearchAccess | null): void {
    const { applied_search_service, applied_search_key, applied_picture_key } = this.#state!;
    if (search === null || search.service !== applied_search_service) return;
    const pictures = search.service === 'voyage' && search.key !== applied_picture_key;
    if ((!pictures && search.key === applied_search_key) || running.sending_pages !== null) return;
    const stop = new AbortController();
    const signal = AbortSignal.any([stop.signal, running.stopping.signal]);
    const send = async () => {
      try {
        const options = { limit_seconds: null, signal };
        if (search.key !== applied_search_key) {
          await running.gbrain.move_search_data(search.service, 'send_pages', options);
          this.#update_state({ applied_search_key: search.key });
        }
        if (pictures) {
          const pages = new LearnedPages({
            use_for_learning: (name, input) => running.client.use(name, input, signal),
          });
          await running.gbrain.index_saved_pictures(
            signal,
            async (slug) => (await pages.current(slug))?.content ?? '',
          );
          this.#update_state({ applied_picture_key: search.key });
        }
      } catch (error) {
        if (!signal.aborted) console.error('Better search does not have all pages yet', error);
      }
      running.sending_pages = null;
    };
    running.sending_pages = { stop, ended: send() };
  }
  /** A restored database has the sources of the old home, with addresses that are false now. */
  async #add_source(
    gbrain: GBrain,
    source: MacSource,
    { port, key }: MacAddress,
    time_zone: string,
  ): Promise<void> {
    const { brain } = this.#options.folder;
    const id = MAC_SOURCE_IDS[source];
    const is_there = (await gbrain.sources()).some((present) => present.id === id);
    const connectors = join(brain, '.gbrain/connectors');
    mkdirSync(connectors, { recursive: true, mode: 0o700 });
    if (source === 'imessage') {
      atomic_write_json(join(connectors, 'imessage.json'), {
        provider: 'imessage',
        strategy: 'api-token',
        accessToken: key,
        savedAt: new Date().toISOString(),
      });
      await gbrain.must(['config', 'set', 'apple.helper.port', String(port)]);
      if (!is_there)
        await gbrain.must([
          ...['sources', 'add', id, '--kind', 'imessage', '--federated'],
          ...['--timezone', time_zone],
        ]);
    } else {
      const token_file = join(connectors, 'contacts-mac.json');
      atomic_write_json(token_file, { accessToken: key });
      // GBrain can not change the address of contacts. The next read brings each one back.
      if (is_there) await gbrain.must(['sources', 'remove', id, '--confirm-destructive']);
      await gbrain.must([
        ...['sources', 'add', id, '--kind', 'apple-contacts', '--token-file', token_file],
        ...['--helper-host', '127.0.0.1', '--helper-port', String(port)],
      ]);
    }
    this.#update_state({ source_ports: { ...this.#state!.source_ports, [source]: port } });
  }
  async #server_ready(running: RunningBrain): Promise<void> {
    const limit = monotonic_seconds() + START_LIMIT_SECONDS;
    while (!(await running.client.healthy())) {
      running.stopping.signal.throwIfAborted();
      if (monotonic_seconds() > limit) throw new Error('The GBrain server did not start');
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }

  /** A program that ends without our request starts again, with a longer wait each time. */
  #keep_on(running: RunningBrain, name: ProgramName, start: () => ChildProcess): void {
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
          // Without a wait between the two, so that a stop always finds the new program.
          current = start();
          running.programs.set(name, current);
        } catch (error) {
          console.error(`The ${name} of the memory did not start again`, error);
        }
      }
    };
    void watch(running.programs.get(name)!);
  }

  #in_turn<T>(running: RunningBrain, work: () => Promise<T>): Promise<T> {
    const turn = running.turn.then(work);
    running.turn = turn.catch(() => {});
    return turn;
  }
  async #until_stop<T>(running: RunningBrain, work: Promise<T>): Promise<T> {
    const ended = work.catch(() => {});
    running.work.add(ended);
    void ended.then(() => running.work.delete(ended));
    return work;
  }
  async #read(running: RunningBrain, { id, from }: OutsideSource): Promise<void | SummaryFallback> {
    const { gbrain, stopping } = running;
    const { signal } = stopping;
    if (running.archived.has(id)) throw new Error('Restore the source before reading it.');
    const own = 'pages' in from;
    const extra = own ? {} : from.environment;
    const folder = join(this.#options.folder.outside_pages, id);
    if (own) {
      // Without the folder, as after a restore, GBrain refuses the source.
      await mkdir(folder, { recursive: true, mode: 0o700 });
      for (const { slug, text, ...fields } of from.pages) {
        const path = join(folder, `${slug}.md`);
        const head = Object.entries(fields).map(
          ([name, value]) => `${name}: ${JSON.stringify(value)}`,
        );
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        await writeFile(path, ['---', ...head, '---', '', text, ''].join('\n'), { mode: 0o600 });
      }
    }
    const { sources } = running;
    const sync = async (target: string, options: readonly string[]) => {
      if (!sources.has(target)) {
        await gbrain.must(['sources', 'add', target, ...options, '--federated'], { extra, signal });
        sources.add(target);
      }
      await gbrain.must(['sync', '--source', target], { extra, signal, limit_seconds: null });
    };
    if (own) return sync(id, ['--path', folder, '--force']);
    const previous = from.summary_id;
    if (!previous) return sync(id, from.options);
    try {
      await sync(id, from.options);
    } catch (error) {
      signal.throwIfAborted();
      if (
        running.archived.has(previous) ||
        /rate_limited|rate limited|connector_auth_required|connector_account_changed|connector_item_failures/i.test(
          String(error),
        )
      )
        throw error;
      // set-sync off still permits an explicit sync. Never archive or delete the old pages.
      await sync(
        previous,
        from.options.map((arg) => (arg === 'full' ? 'none' : arg)),
      );
      return /connector_access_denied|forbidden|permission|subscription|plan required/i.test(
        String(error),
      )
        ? 'access_denied'
        : 'unavailable';
    }
    if (
      sources.has(previous) &&
      !running.archived.has(previous) &&
      !running.stopped_summaries.has(previous)
    ) {
      await gbrain.must(['sources', 'set-sync', previous, 'off'], { signal });
      running.stopped_summaries.add(previous);
    }
  }
  async #run_night({ gbrain, stopping: { signal } }: RunningBrain) {
    const { logs } = this.#options.folder;
    const reports: string[] = [];
    let completed = true;
    await this.#retry_jobs_without_room(gbrain, signal);
    for (const { id, archived } of await gbrain.sources()) {
      if (archived) continue;
      const phases = night_phases(id, this.#state!.applied_settings[CLAIMS_SWITCH] === 'true');
      const result = await gbrain.run(
        ['dream', '--source', id, ...phases.flatMap((phase) => ['--phase', phase]), '--json'],
        { limit_seconds: null, signal },
      );
      signal.throwIfAborted();
      if (result.code !== 0) completed = false;
      reports.push(result.out + result.err);
    }
    writeFileSync(join(logs, 'last-night.json'), reports.join('\n'), { mode: 0o600 });
    const health = await gbrain.run(['doctor', '--alert', '--json'], { signal });
    signal.throwIfAborted();
    if (health.code !== 0)
      writeFileSync(join(logs, 'last-health.json'), health.out + health.err, { mode: 0o600 });
    const unknown = health.code === HEALTH_UNKNOWN;
    const was_unknown = this.#state!.health_unknown;
    this.#update_state({ health_unknown: unknown });
    return {
      completed,
      healthy: health.code !== HEALTH_ACT && !(unknown && was_unknown),
    };
  }

  async #stop_programs(seconds: number): Promise<void> {
    const running = this.#running;
    if (running === null) return;
    this.#running = null;
    running.stopping.abort(new Error('The memory stops'));
    await running.turn;
    await Promise.all([
      this.#stop_children(running, ['job_worker', 'server'], seconds),
      ...running.work,
      running.sending_pages?.ended,
    ]);
    await this.#stop_children(running, ['postgres'], DATABASE_FILES_STOP_SECONDS, 'SIGINT');
  }
  async #stop_children(
    running: RunningBrain,
    names: readonly ProgramName[],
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
}

// GBrain's cycle/phase-scope.ts reserves shared work for default. An implicit
// non-default dream runs freshness only, so name the source phases explicitly.
function night_phases(id: string, claims: boolean): string[] {
  if (id === 'default') return [];
  const folder = /^(twitter|quo|circleback)-/.test(id);
  const phases = ['extract', 'extract_facts', 'recompute_emotional_weight'];
  if (folder) {
    phases.unshift('lint', 'backlinks', 'sync');
    phases.push(
      'extract_atoms',
      'consolidate',
      'conversation_facts_backfill',
      'enrich_thin',
      'schema-suggest',
    );
  }
  if (claims) phases.push('propose_takes');
  return phases;
}
