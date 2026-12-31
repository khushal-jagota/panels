import { selected_chats, type ChatSelection } from './chats.ts';
import { file_voice, type VoiceNote } from './voice.ts';
import { file_inside } from '../files/logic/paths.ts';
import { LearnedPages } from './learning/pages.ts';
import type { ReadPicture } from './brain/media.ts';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { PlannerError, type Principal } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import type { StopOptions } from '../lifecycle/contracts.ts';
import type { AgentAnswer } from '../drivers/core/question.ts';
import type { AgentTokens } from './agent_tokens.ts';
import type { AgentWork, MemoryAgents } from './agents/agents.ts';
import { SilentModel, type Brain } from './brain/brain.ts';
import { memory_command } from './brain/bring.ts';
import { DiskIsFull, ProgramsAreDamaged, ProgramsDidNotCome } from './brain/programs.ts';
import { TooLittleRam } from './brain/ram.ts';
import { Claims } from './claims.ts';
import {
  MAC_SOURCES,
  type BroughtPages,
  type FoundClaim,
  type FrontState,
  type MacChoice,
  type MacSource,
  type MacSourceChoices,
  type MacSourceState,
  type MacSourceView,
  type MemoryChoices,
  type MemoryCommandAnswer,
  type MemoryCommandDescription,
  type MemoryProblem,
  type MemoryReading,
  type MemoryTokens,
  type MemoryView,
  type ModelChoice,
  type ModelChoices,
  type SearchKey,
  type Talk,
  type WaitingClaim,
} from './contracts.ts';
import type { MemoryFolder } from './folder.ts';
import type { MacSources } from './mac/home.ts';
import type { MemorySearch } from './search/search.ts';
import { days_after, first_night, is_time_zone, local_time, night_is_due } from './night.ts';
import { MeetingIngestion } from './learning/meetings.ts';
import { problem_words } from './problem_words.ts';

const CHECK_SECONDS = 60;
const LONGEST_DOWNLOAD_WAIT_SECONDS = 60 * 60;
const READ_SECONDS = 15 * 60;
/** While the person can be at the Mac to allow it. */
const WATCH_SECONDS = 5 * 60;
const WATCH_AGAIN_SECONDS = 3;
/** GBrain's own hooks give up after these times. */
const MESSAGE_LIMIT_MS = 800;
const START_LIMIT_MS = 1500;

export interface MemoryServiceOptions {
  readonly folder: MemoryFolder;
  readonly brain: Omit<Brain, 'save_copy' | 'extract_links'>;
  readonly agents: Pick<MemoryAgents, keyof MemoryAgents>;
  readonly agent_tokens: Pick<AgentTokens, keyof AgentTokens>;
  readonly search: Pick<MemorySearch, keyof MemorySearch>;
  readonly mac: Pick<MacSources, keyof MacSources>;
  readonly has_mac_helper: boolean;
  agents_work(): boolean;
  /** The User can let one Ticket work without the memory. */
  works_without(caller: Principal): boolean;
  /** How the User wants this agent to work with them. Null when it needs nothing new. */
  working_text(
    caller: Principal,
    conversation_id: string,
    still_has: readonly string[],
  ): string | null;
  /** As the search of Regular Staff decides it, for a Ticket, a Manager or The Boss with this ID. */
  reads_conversations_of(caller: Principal, id: string): boolean;
  /** For the card in Review. */
  save_waiting_claims(claims: readonly FoundClaim[]): void;
  now(): Date;
  announce(): void;
}
type WantedModel = { readonly backend_key: string; readonly model_id: string | null };
/** Only what the person changes, with agents that can be unknown here. */
export type WantedChoices = Partial<
  Omit<MemoryChoices, 'notes_model' | 'memory_model' | 'deep_model' | 'subagent_model'>
> & {
  readonly notes_model?: WantedModel | null;
  readonly memory_model?: WantedModel | null;
  readonly deep_model?: WantedModel | null;
  readonly subagent_model?: WantedModel | null;
};
const memory_actions = (asks_first?: boolean) =>
  `Use panels memory use get_skill for explicit saves: ${memory_command('get_skill', '{"name":"brain-ops"}', asks_first)}. Each command takes its fields as JSON in this way. ` +
  'Verify by recall. For a User correction read get_skill with {"name":"correction-pipeline"}, trace copies and use correct for a stated rule, remember with replaces for a fact alone or forget for withdrawal. Report the receipt and relay next.user_message to the User for approval. History remains. Use get_versions and revert_version for undo, delete_page for deletion and restore_page to bring a page back. Regular Staff also reads each chat after the day or the Ticket ends and files what the User said. A chat-only instruction, such as "do not save this", suppresses capture for that message without changing the standing setting; do not save the chat-only content as a preference. Regular Staff then leaves that message out too. If the memory has it already, take back the pages that came from it and what was written about its pictures and documents, or say what stays.';
const save_during_chat = (asks_first?: boolean) =>
  `Save during chats. Read the settings: ${memory_command('get_memory_settings', '{}', asks_first)}. ` +
  'Follow their current rule_text on substantive User messages. Use get_skill by name for brain-ops and signal-detector. Skip chat-only messages, quotes, agent text and secrets. If the User says that something is private, stays between you or is off the record, save it as GBrain does: remember with visibility "private", or a page with visibility: private as skills/conventions/page-privacy.md says. Check recall across entities in the target source before remember. Save only new claims with provenance. Read them back. Use memory_conversation_mode for a conversation override.';

const FIRST_CHOICES: MemoryChoices = {
  enabled: false,
  only_my_taste: false,
  notes_model: null,
  memory_model: null,
  days_between_nights: 1,
  time_zone: 'UTC',
  brings_at_start: true,
  brings_with_messages: true,
  suggests_claims: false,
  publish_skills: true,
  publish_advisor: true,
  saves_during_chat: false,
  setup_step: 'memory',
};
const model_choices = ({
  notes_model,
  memory_model,
  deep_model,
  subagent_model,
}: MemoryChoices): ModelChoices => ({
  small: notes_model,
  middle: memory_model,
  deep: deep_model ?? null,
  subagent: subagent_model ?? null,
});

type StartProblem = Extract<
  MemoryProblem,
  {
    kind:
      | 'did_not_start'
      | 'disk_is_full'
      | 'too_little_ram'
      | 'programs_did_not_come'
      | 'programs_are_damaged';
  }
>;
function start_problem(error: unknown): StartProblem {
  if (error instanceof DiskIsFull) return { kind: 'disk_is_full' };
  if (error instanceof ProgramsDidNotCome) return { kind: 'programs_did_not_come' };
  if (error instanceof ProgramsAreDamaged) return { kind: 'programs_are_damaged' };
  if (!(error instanceof TooLittleRam)) return { kind: 'did_not_start', copied_at: null };
  const { free_bytes, needed_bytes } = error;
  return { kind: 'too_little_ram', free_bytes, needed_bytes };
}

/** What the person chose, who can use the memory, when the night runs and what the page says. */
export class MemoryService {
  readonly #options: MemoryServiceOptions;
  readonly #claims: Claims;
  #start_problem: StartProblem | null = null;
  /** Why the first start failed. The next change of the person clears it. */
  #setup_problem: MemoryProblem | null = null;
  /** Since the last good one or the last wish of the person. */
  #failed_downloads = 0;
  #next_download_at = 0;
  #getting_programs = new AbortController();
  #models_are_missing = false;
  #copy_failed = false;
  #night: Promise<void> | null = null;
  /** Beside the other work, because many claims take some seconds. */
  #claims_read: Promise<void> = Promise.resolve();
  #work: Promise<void> = Promise.resolve();
  #timer: ReturnType<typeof setInterval> | undefined;
  #closed = false;
  /** Ends the agents that work for the memory when it stops. */
  #working = new AbortController();
  readonly #source_states = new Map<MacSource, MacSourceState>();
  /** When a source was last read, or only looked at while the memory is off. */
  readonly #looked_at = new Map<MacSource, number>();
  readonly #writes = new Set<Promise<unknown>>();
  readonly #looks = new Map<MacSource, Promise<void>>();
  /** The last wish for each source. An older one stops. */
  readonly #watches = new Map<MacSource, object>();
  readonly meetings: MeetingIngestion;
  constructor(options: MemoryServiceOptions) {
    this.meetings = new MeetingIngestion(this, options.folder, options.now);
    this.#options = options;
    this.#claims = new Claims({
      brain: options.brain,
      save_waiting: options.save_waiting_claims,
    });
  }

  async view(): Promise<MemoryView> {
    const { brain, agents, search, mac } = this.#options;
    const choices = this.#choices;
    const macs = brain.available ? mac.macs() : [];
    const [options, problem] = await Promise.all([
      brain.available ? agents.options() : [],
      this.#problem(choices),
    ]);
    const state = this.#state;
    return {
      available: brain.available,
      choices,
      search_service: state?.search_key?.service ?? null,
      search_key_refused: Boolean(state?.search_key) && search.refused,
      activity: brain.activity,
      programs_download: brain.programs_download,
      night_runs: this.#night !== null,
      next_night: choices?.enabled ? (state?.next_night ?? null) : null,
      last_night: state?.last_night ?? null,
      problem: problem && choices && { ...problem, ...problem_words(problem, choices) },
      agents: options,
      macs,
      mac_sources: this.#options.has_mac_helper
        ? {
            imessage: this.#source_view('imessage', macs),
            contacts: this.#source_view('contacts', macs),
          }
        : null,
    };
  }
  importing = false;
  import_read_only = false;
  pause_import?: () => void;
  get import_limit() {
    return this.#state?.first_on ?? this.#state?.on_since;
  }
  /** What is absent stays as it is saved. A null key is removed, and a refused one changes nothing. */
  async change(wanted: WantedChoices, search_key?: SearchKey | null): Promise<void> {
    const { folder, announce, search } = this.#options;
    const { notes_model, memory_model, deep_model, subagent_model, ...others } = wanted;
    if (others.time_zone !== undefined && !is_time_zone(others.time_zone))
      throw new PlannerError('validation', `The home does not know the zone ${others.time_zone}`);
    const saved = this.#choices;
    const models = {
      ...(deep_model !== undefined && {
        deep_model: await this.#checked_model(deep_model, saved?.deep_model),
      }),
      ...(subagent_model !== undefined && {
        subagent_model: await this.#checked_model(subagent_model, saved?.subagent_model),
      }),
      ...(notes_model !== undefined && {
        notes_model: await this.#checked_model(notes_model, saved?.notes_model),
      }),
      ...(memory_model !== undefined && {
        memory_model: await this.#checked_model(memory_model, saved?.memory_model),
      }),
    };
    if (search_key) await search.check(search_key);
    const before = this.#choices;
    if (this.importing && !this.import_read_only && others.enabled !== false && before?.enabled)
      throw new PlannerError('validation', 'Wait for the memory to finish adding past work.');
    const choices: MemoryChoices = { ...(before ?? FIRST_CHOICES), ...others, ...models };
    this.#setup_problem = null;
    folder.write_choices(choices);
    this.#failed_downloads = 0;
    if (!choices.enabled) {
      this.pause_import?.();
      this.#getting_programs.abort(new Error('The memory was turned off'));
    }
    const plan_again =
      choices.enabled &&
      (!before?.enabled ||
        before.days_between_nights !== choices.days_between_nights ||
        before.time_zone !== choices.time_zone);
    this.#update_state({
      first_on:
        this.#state?.first_on ?? this.#state?.on_since ?? (choices.enabled ? this.#now : undefined),
      ...(plan_again ? { next_night: first_night(this.#local_time(choices)) } : {}),
      ...(search_key === undefined ? {} : { search_key }),
      ...(choices.enabled === before?.enabled
        ? {}
        : { on_since: choices.enabled ? this.#now : null }),
    });
    this.#looked_at.clear();
    if (before?.suggests_claims && !(choices.enabled && choices.suggests_claims))
      this.#claims.hide();
    announce();
    this.#apply();
  }
  /** What the nights found and the User did not judge yet. */
  claims(): readonly WaitingClaim[] {
    return this.#claims.list();
  }
  /** A claim that GBrain does not take comes back into the list with the reason. */
  judge(claims: readonly number[], accepted: boolean): void {
    this.#require_writable();
    this.#claims.judge(claims, accepted);
  }
  /** A source comes from one Mac. Null turns it off, and what the memory has stays. */
  connect(source: MacSource, machine_id: string | null): void {
    const { folder, mac, announce } = this.#options;
    const choices = folder.read_mac_sources();
    if (machine_id !== null && !mac.macs().some((one) => one.machine_id === machine_id))
      throw new PlannerError('invalid', 'This machine cannot give messages and contacts');
    const machine = machine_id ?? choices[source]?.machine_id;
    if (machine === undefined) return;
    const on = machine_id !== null;
    folder.write_mac_sources({ ...choices, [source]: { machine_id: machine, on } });
    this.#source_states.delete(source);
    this.#looked_at.delete(source);
    announce();
    // The page said that macOS asks next. For messages, the person opens the settings.
    if (on) return void this.#watch(source, 'not_asked');
    this.#watches.delete(source);
    void mac.settle();
  }
  /** Opens the place on the Mac where the person allows it. */
  allow(source: MacSource): void {
    void this.#watch(source, 'no_access');
  }
  /** The person says that the cause is gone. */
  try_again(): void {
    if (!this.#choices?.enabled) return;
    this.#failed_downloads = 0;
    void this.#queue(() => this.#options.brain.try_again());
    this.#plan_night();
  }
  async commands(caller: Principal): Promise<readonly MemoryCommandDescription[]> {
    this.#admit(caller);
    return this.#options.brain.commands();
  }
  async use(caller: Principal, name: string, input: unknown): Promise<MemoryCommandAnswer> {
    const read_only =
      /^(get_|list_|search$|search_by_image$|search_exact$|query$|find_pages$|resolve_slugs$|recall$|entity$|episode_query$)/.test(
        name,
      );
    if (this.import_read_only && !read_only)
      return { text: 'The memory is open for reading only.', is_error: true, notices: [] };
    if (this.importing && !this.import_read_only)
      return {
        text: 'The memory is updating past work. Go on without it.',
        is_error: true,
        notices: [],
      };
    this.#admit(caller);
    if (name === 'get_raw_data') this.#admit_original(caller, input);
    const command = this.#options.brain.use(name, input);
    return read_only ? command : this.#track_write(command);
  }
  /**
   * What an agent gets without a search. Null when there is nothing, and a problem is nothing.
   * It reads the conversation only when the memory can bring something, so a memory that is off
   * costs a message nothing.
   */
  async bring(
    read: () => {
      readonly caller: Principal;
      readonly talk: Talk;
      readonly still_has: readonly string[];
    } | null,
  ): Promise<BroughtPages | null> {
    const choices = this.#choices;
    if (
      (this.importing && !this.import_read_only) ||
      !choices?.enabled ||
      !(choices.brings_at_start || choices.brings_with_messages || choices.saves_during_chat)
    )
      return null;
    // A slow or broken GBrain does not hold back the text about how to work with the User.
    // The User can change it or turn the memory off during the lookup, so it is read after that.
    let working_text = (): string | null => null;
    const with_text = (found: BroughtPages | null): BroughtPages | null => {
      const text = working_text();
      if (text === null) return found;
      return found ? { ...found, text: `${text}\n\n${found.text}` } : { pages: 0, text };
    };
    try {
      const asks = read();
      if (asks === null) return null;
      const { caller, talk, still_has } = asks;
      if (this.#options.works_without(caller)) return null;
      working_text = () => {
        const now = this.#choices;
        return now?.enabled && now.brings_at_start
          ? this.#options.working_text(caller, talk.conversation_id, still_has)
          : null;
      };
      if (this.#options.brain.activity !== 'on') return with_text(null);
      const opens = talk.moment !== 'message' && choices.brings_at_start;
      const lookup = opens || choices.brings_with_messages;
      const limit = AbortSignal.timeout(opens ? START_LIMIT_MS : MESSAGE_LIMIT_MS);
      const found = lookup ? await this.#options.brain.bring(talk, opens, limit) : null;
      const now = this.#choices;
      if (!now?.enabled || this.importing) return with_text(found);
      if (!now.saves_during_chat && !lookup) return with_text(null);
      if (!talk.user_message) return with_text(found);
      return with_text({
        pages: found?.pages ?? 0,
        text: [
          found?.text,
          memory_actions(talk.asks_first),
          now.saves_during_chat
            ? save_during_chat(talk.asks_first)
            : 'Automatic saving during the chat is off.',
        ]
          .filter(Boolean)
          .join('\n'),
      });
    } catch (error) {
      console.error(`The memory brought no pages for a message: ${String(error)}`);
      return with_text(null);
    }
  }
  /** GBrain's own record, and the agents that work for the memory. */
  async tokens(): Promise<MemoryTokens | null> {
    const { brain, agent_tokens } = this.#options;
    const asked = await brain.tokens();
    if (asked === null) return null;
    const worked = agent_tokens.totals(this.#now);
    return {
      day: asked.day + worked.day,
      week: asked.week + worked.week,
      month: asked.month + worked.month,
      quarter: asked.quarter + worked.quarter,
    };
  }
  // The client can still be waiting for a token when an import starts.
  async #track_write<T>(work: Promise<T>): Promise<T> {
    this.#writes.add(work);
    try {
      return await work;
    } finally {
      this.#writes.delete(work);
    }
  }
  #require_writable(): void {
    if (this.importing)
      throw new PlannerError('validation', 'Wait for the memory to finish updating past work.');
  }
  /** An outside source writes to memory when it finishes reading. */
  reading(): MemoryReading | null {
    const { brain } = this.#options;
    const choices = this.#choices;
    if (this.importing || this.#closed || !choices?.enabled || brain.activity !== 'on') return null;
    return {
      time_zone: choices.time_zone,
      archive: {
        hidden: (id) => brain.is_archived(id),
        list: () => brain.registered_sources(),
        change: async (id, archive) => {
          this.#require_writable();
          if (archive && (id === 'contacts-mac' || id === 'messages'))
            this.connect(id === 'messages' ? 'imessage' : 'contacts', null);
          await this.#track_write(brain.archive(id, archive));
          this.#read_claims();
          this.#options.announce();
        },
      },
      read: async (source) => {
        this.#require_writable();
        const fallback = await this.#track_write(brain.read(source));
        if (fallback) return fallback;
        const still_learns = () =>
          this.reading() !== null &&
          !brain.is_archived(source.id) &&
          (source.still_learns?.() ?? true);
        if (/^(fireflies|circleback)-/.test(source.id))
          await this.#track_write(this.meetings.after_sync(source.id, still_learns));
      },
    };
  }

  // For the learning, the only part of Regular Staff that works in the memory by itself.

  get enabled(): boolean {
    return this.#choices?.enabled === true;
  }
  /** What the person chose, while GBrain and the two models can work. Null otherwise. */
  get ready(): (Pick<MemoryChoices, 'only_my_taste' | 'time_zone'> & { on_since: number }) | null {
    const choices = this.#choices;
    const on_since = this.#state?.on_since;
    if (this.#closed || !choices?.enabled || this.#models_are_missing || !on_since) return null;
    return this.#options.brain.activity === 'on' ? { ...choices, on_since } : null;
  }
  /** Unix seconds, when what the learning did later is not in the memory any more. */
  get went_back_to(): number | null {
    return this.#options.folder.read_state()?.went_back_to ?? null;
  }
  later_work_is_queued(): void {
    this.#options.folder.change_state({ went_back_to: null });
  }
  use_for_learning(name: string, input: unknown): Promise<MemoryCommandAnswer> {
    return this.#options.brain.use_for_learning(name, input);
  }
  read_media(path: string, read_picture: ReadPicture, from: number) {
    return this.#options.brain.read_media(path, read_picture, from);
  }
  store_file(path: string, slug: string) {
    return this.#options.brain.store_file(path, slug);
  }
  remove_picture(name: string) {
    return this.#options.brain.remove_picture(name);
  }
  index_picture(path: string, slug: string) {
    return this.#options.brain.index_picture(path, slug);
  }
  async original(caller: Principal, name: string) {
    const id =
      /^((?:[\p{L}\p{N}_-]+\/)*[\p{L}\p{N}_-]+)\/[0-9a-f]{64}\.(?:jpg|jpeg|png|gif|webp|hei[cf]|avif|pdf|docx|xlsx|pptx|webm|m4a|ogg|wav)$/u.exec(
        name,
      )?.[1];
    if (id) {
      const slug = id;
      const page = await this.use(caller, 'get_page', { source_id: 'default', slug });
      if (!page.is_error && JSON.parse(page.text).slug === slug) {
        // The caller can get a part of a long page. A withheld original has no link.
        const whole = await new LearnedPages(this).current(slug);
        const path = file_inside(this.#options.folder.files, name);
        if (path && whole?.content.includes('(/files/memory/' + name + ')')) return path;
      }
    }
    throw new PlannerError('not_found', 'This original is not available.');
  }
  check_links(): Promise<readonly string[]> {
    return this.#options.brain.check_links();
  }
  async chats(input: ChatSelection) {
    this.#require_writable();
    if (!this.ready) throw new PlannerError('validation', 'Wait for memory to be ready.');
    const pages = new LearnedPages(this);
    return this.#track_write(
      selected_chats(
        input,
        (chats, preview) => this.#options.brain.ingest_chats(input.format, chats, preview),
        async (slug) => !!(await pages.current(slug))?.content,
      ),
    );
  }
  async voice(note: VoiceNote) {
    this.#require_writable();
    if (!this.ready) throw new PlannerError('validation', 'Wait for memory to be ready.');
    return this.#track_write(file_voice(this, note, this.#options.folder.temporary));
  }
  async run_agent(work: Omit<AgentWork, 'signal'>): Promise<AgentAnswer> {
    const { agents, agent_tokens } = this.#options;
    const signal = this.#working.signal;
    const answer = await agents.run(model_choices(this.#choices!), { ...work, signal });
    agent_tokens.add(answer.input_tokens + answer.output_tokens, this.#now);
    return answer;
  }

  /** False when the package has no programs of the memory. */
  get available(): boolean {
    return this.#options.brain.available;
  }
  start(): void {
    this.#adopt_copy_choices();
    if (!this.available) return;
    if (this.#choices?.enabled) this.#apply();
    this.#check_sources();
    this.#timer = setInterval(() => {
      try {
        this.meetings.expire();
      } catch {
        console.warn('Could not clear expired meeting drafts.');
      }
      this.#check();
      this.#check_sources();
    }, CHECK_SECONDS * 1000);
    this.#timer.unref();
  }
  async close(stop: StopOptions): Promise<void> {
    this.#closed = true;
    this.#working.abort(new Error('Regular Staff stops'));
    clearInterval(this.#timer);
    this.#watches.clear();
    this.#claims.drop_answers();
    const { brain, agents, search, mac } = this.#options;
    mac.close();
    await Promise.all([brain.stop(stop), agents.stop(), search.stop()]);
    await this.#night;
    await Promise.all([this.#claims_read, this.#claims.settled(), ...this.#looks.values()]);
  }
  async settled(): Promise<void> {
    await this.#work;
    await Promise.allSettled(this.#writes);
    await this.#night;
    await Promise.all([this.#claims_read, this.#claims.settled(), ...this.#looks.values()]);
  }

  get #now(): number {
    return Math.floor(this.#options.now().getTime() / 1000);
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
  /** The one place where Regular Staff can refuse a command of GBrain. */
  #admit(caller: Principal): void {
    if (this.importing && !this.import_read_only)
      throw new PlannerError('memory_off', 'The memory is updating past work. Go on without it.');
    const choices = this.#choices;
    if (!choices?.enabled) {
      const why =
        choices && this.#setup_problem
          ? ` ${problem_words(this.#setup_problem, choices).setup_text}`
          : '';
      throw new PlannerError(
        'memory_off',
        `The memory is off.${why} The User or The Boss can turn it on.`,
      );
    }
    if (this.#options.works_without(caller))
      throw new PlannerError(
        'memory_off',
        'This Ticket works without the memory. Go on without it.',
      );
    if (this.#start_problem) {
      const { title, text } = problem_words(this.#start_problem, choices);
      throw new PlannerError('memory_not_ready', `${title} ${text}`.trim());
    }
  }
  /** The raw data of a note is a whole conversation. The note itself is open to all. */
  #admit_original(caller: Principal, input: unknown): void {
    const slug = is_record(input) ? String(input.slug) : '';
    const [, subject] = /sources\/+notes\/+(?:\d+-\d+-\d+-)?(.*)/is.exec(slug) ?? [];
    if (subject === undefined) return;
    if (!this.#options.reads_conversations_of(caller, subject.trim().replaceAll('-', '_')))
      throw new PlannerError(
        'agent_forbidden',
        'This conversation is not open to you. The note itself has the words of the User.',
      );
  }
  async #problem(choices: MemoryChoices | null): Promise<MemoryProblem | null> {
    const { brain, agents } = this.#options;
    if (choices === null) return null;
    if (choices.setup_step !== null) return this.#setup_problem;
    if (!choices.enabled) return this.#old_copy();
    if (!brain.available) return { kind: 'not_in_package' };
    // Before the models: without a model the memory still searches, and without room it does not.
    if (this.#start_problem && this.#start_problem.kind !== 'did_not_start')
      return this.#start_problem;
    const { problem } = await agents.models(model_choices(choices));
    if (problem !== null) return problem;
    const state = this.#state;
    if (this.#start_problem !== null)
      return {
        kind: 'did_not_start',
        copied_at: this.#options.folder.loads_copy ? this.#copied_at : null,
      };
    const old_copy = this.#old_copy();
    if (old_copy !== null) return old_copy;
    return state?.last_night?.completed === false || state?.health_problem
      ? { kind: 'night_failed' }
      : null;
  }
  get #copied_at(): string | null {
    const { folder } = this.#options;
    return folder.read_copy_facts(folder.copy)?.copied_at ?? null;
  }
  #old_copy(): MemoryProblem | null {
    if (!existsSync(this.#options.folder.copy_failed_mark)) return null;
    return { kind: 'old_copy', copied_at: this.#copied_at };
  }
  /** An agent that is gone must not keep the person from turning the memory off. */
  async #checked_model(
    wanted: WantedModel | null,
    saved: ModelChoice | null | undefined,
  ): Promise<ModelChoice | null> {
    if (wanted === null) return null;
    const { backend_key, model_id } = wanted;
    if (saved?.backend_key === backend_key && saved.model_id === model_id) return saved;
    const options = await this.#options.agents.options();
    const agent = options.find((item) => item.backend_key === backend_key);
    if (agent === undefined)
      throw new PlannerError('invalid', 'This agent is not on the home machine');
    if (model_id !== null && !agent.models.some((model) => model.model_id === model_id))
      throw new PlannerError('invalid', `${agent.label} does not have this model now`);
    return { backend_key: agent.backend_key, model_id };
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
      const { brain, agents, search, mac, announce } = this.#options;
      this.#working.abort(new Error('The memory was turned off'));
      this.#working = new AbortController();
      this.#claims.drop_answers();
      // This ends a read that still asks the Mac. The stop waits for one that already has its answers.
      mac.close();
      await brain.stop();
      await Promise.all([agents.stop(), search.stop()]);
      this.#start_problem = null;
      announce();
    });
  }
  #check(): void {
    // The backup is another process.
    const copy_failed = existsSync(this.#options.folder.copy_failed_mark);
    if (copy_failed !== this.#copy_failed) {
      this.#copy_failed = copy_failed;
      this.#options.announce();
    }
    const choices = this.#choices;
    if (
      (this.importing && !this.import_read_only) ||
      this.#closed ||
      !choices?.enabled ||
      this.#night !== null
    )
      return;
    const { activity } = this.#options.brain;
    if (activity === 'off' && !this.#may_download()) return;
    if (activity === 'off' || this.#models_are_missing) return this.#apply();
    if (this.importing) return;
    const next = this.#state?.next_night;
    if (activity !== 'on' || !next) return;
    if (night_is_due(next, this.#local_time(choices), !this.#options.agents_work()))
      this.#plan_night();
  }
  #may_download(): boolean {
    const kind = this.#start_problem?.kind;
    if (kind === 'programs_are_damaged') return false;
    return kind !== 'programs_did_not_come' || this.#now >= this.#next_download_at;
  }
  /** First the settings, because a newer model of the family can be there since the last night. */
  #plan_night(): void {
    void this.#queue(() => this.#bring_up()).then(() => this.#start_night());
  }

  /** Brings the memory to what the person chose. The setup ends with the first good start. */
  async #bring_up(): Promise<void> {
    const { brain, agents, search, folder, announce } = this.#options;
    const choices = this.#choices!;
    if (!brain.available || !choices.enabled) return;
    const is_setup = choices.setup_step !== null;
    const { signal: getting_programs } = (this.#getting_programs = new AbortController());
    let problem: MemoryProblem | null = null;
    try {
      if (is_setup) {
        await brain.check_room();
        problem = await agents.check(model_choices(choices));
      }
      if (this.#closed) return;
      if (problem === null) await this.#run_brain(choices, getting_programs);
      this.#start_problem = null;
      this.#failed_downloads = 0;
    } catch (error) {
      if (this.#closed) return;
      // The change that turned the memory off is next in the queue.
      if (getting_programs.aborted) return;
      console.error('The memory did not start', error);
      const silent = error instanceof SilentModel && model_choices(choices)[error.size];
      if (silent) {
        problem = agents.did_not_answer(silent.backend_key);
        this.#start_problem = null;
      } else {
        problem = this.#start_problem = start_problem(error);
        if (problem.kind === 'programs_did_not_come') {
          const wait = CHECK_SECONDS * 2 ** this.#failed_downloads++;
          this.#next_download_at = this.#now + Math.min(wait, LONGEST_DOWNLOAD_WAIT_SECONDS);
        }
      }
      await Promise.all([agents.stop(), search.stop()]);
    }
    // A stop during the start says nothing about the setup, so the next start tries it again.
    if (this.#closed) return;
    if (is_setup) {
      this.#setup_problem = problem;
      const finished = problem === null ? { setup_step: null } : { enabled: false };
      folder.write_choices({ ...this.#choices!, ...finished });
    }
    announce();
  }
  async #run_brain(choices: MemoryChoices, getting_programs: AbortSignal): Promise<void> {
    const { brain, agents, search } = this.#options;
    const { models } = await agents.models(model_choices(choices));
    this.#models_are_missing = models === null;
    if (this.#closed) return;
    const key = this.#state?.search_key ?? null;
    await brain.run({
      time_zone: choices.time_zone,
      models,
      search: key === null ? null : await search.start(key),
      answers: await agents.start(),
      suggests_claims: choices.suggests_claims,
      publish_skills: choices.publish_skills,
      publish_advisor: choices.publish_advisor,
      saves_during_chat: choices.saves_during_chat,
      asks_models: choices.setup_step !== null,
      getting_programs,
    });
    this.#read_claims();
    if (key === null) await search.stop();
    // A restored home has the choices of the old one, but no plan.
    if (!this.#state?.next_night)
      this.#update_state({ next_night: first_night(this.#local_time(choices)) });
    if (!this.#state?.on_since) this.#update_state({ on_since: this.went_back_to ?? this.#now });
  }

  #start_night(): void {
    const { brain, announce } = this.#options;
    if (this.importing || this.#night !== null || brain.activity !== 'on' || this.#closed) return;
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
    this.#read_claims();
  }
  #read_claims(): void {
    const wanted = () => this.#choices?.enabled && this.#choices.suggests_claims;
    this.#claims_read = this.#claims_read.then(async () => {
      if (this.#closed || !wanted()) return;
      try {
        await this.#claims.read();
      } catch (error) {
        if (!this.#closed) console.error('The claims of the memory could not be read', error);
      }
      // The person can turn them off during the read.
      if (!wanted()) this.#claims.hide();
    });
  }

  #source_view(source: MacSource, macs: readonly MacChoice[]): MacSourceView | null {
    const choice = this.#options.folder.read_mac_sources()[source];
    const mac = macs.find(({ machine_id }) => machine_id === choice?.machine_id);
    if (choice === undefined || mac === undefined) return null;
    return {
      ...choice,
      machine_name: mac.name,
      state: mac.is_away
        ? { kind: 'away' }
        : (this.#source_states.get(source) ?? { kind: 'checking' }),
    };
  }
  /**
   * Follows a source until the person allowed it. It opens the question of macOS once, and after
   * a refusal the settings, if the person asked for them.
   */
  async #watch(source: MacSource, show_at: 'not_asked' | 'no_access'): Promise<void> {
    const watch = {};
    this.#watches.set(source, watch);
    const until = this.#options.now().getTime() + WATCH_SECONDS * 1000;
    let shown = false;
    await this.#options.mac.settle();
    // Turning the source off can still end a read that ran before.
    await this.#looks.get(source);
    while (this.#watches.get(source) === watch && this.#options.now().getTime() < until) {
      await this.#look(source);
      const kind = this.#source_states.get(source)?.kind;
      if (kind === 'ready' || kind === 'failed') return;
      if (!shown && (kind === 'not_asked' || kind === show_at)) {
        shown = true;
        await this.#options.mac.show(source).catch((error: unknown) => {
          console.error(`The memory could not reach ${source}`, error);
        });
      }
      await new Promise((resolve) => setTimeout(resolve, WATCH_AGAIN_SECONDS * 1000).unref());
    }
  }
  #check_sources(): void {
    const { folder, mac, now } = this.#options;
    void mac.settle();
    const choices = folder.read_mac_sources();
    const away = new Set(mac.macs().flatMap((one) => (one.is_away ? [one.machine_id] : [])));
    for (const source of MAC_SOURCES) {
      const choice = choices[source];
      if (!choice?.on || away.has(choice.machine_id)) continue;
      if (now().getTime() - (this.#looked_at.get(source) ?? 0) >= READ_SECONDS * 1000)
        void this.#look(source);
    }
  }
  /** Asks if the Mac allows it, and reads what is new only while the memory is on. */
  #look(source: MacSource): Promise<void> {
    const running = this.#looks.get(source);
    if (running !== undefined) return running;
    const look = this.#look_once(source)
      .catch((error: unknown) => {
        if (this.#closed) return;
        console.error(`The memory could not read ${source}`, error);
        this.#set_source_state(source, { kind: 'failed', reason: 'It could not be read.' });
      })
      .finally(() => this.#looks.delete(source));
    this.#looks.set(source, look);
    return look;
  }
  async #look_once(source: MacSource): Promise<void> {
    const { folder, mac, brain, now } = this.#options;
    const is_on = () => !this.#closed && folder.read_mac_sources()[source]?.on === true;
    if (!is_on()) return;
    const state = await mac.state(source);
    if (!is_on()) return;
    this.#set_source_state(source, state);
    const choices = this.#choices;
    if (this.importing || state.kind === 'away' || (choices?.enabled && brain.activity !== 'on'))
      return;
    this.#looked_at.set(source, now().getTime());
    if (state.kind !== 'ready' || !choices?.enabled) return;
    try {
      const address = await mac.address(source);
      if (this.importing) return;
      await brain.read_mac(source, address, choices.time_zone);
    } catch (error) {
      // The Mac can go away, or lose its access, during a long read.
      if (!is_on()) return;
      const after = await mac.state(source);
      if (after.kind === 'ready') throw error;
      this.#set_source_state(source, after);
      if (after.kind === 'away') this.#looked_at.delete(source);
    }
  }
  #set_source_state(source: MacSource, state: MacSourceState): void {
    if (isDeepStrictEqual(state, this.#source_states.get(source))) return;
    this.#source_states.set(source, state);
    this.#options.announce();
  }

  /** A restored or moved home has the choices only in the copy. */
  #adopt_copy_choices(): void {
    const { folder } = this.#options;
    const sources = join(folder.copy, 'mac-sources.json');
    if (existsSync(sources) && (this.#choices === null || existsSync(folder.load_copy_mark)))
      folder.write_mac_sources(JSON.parse(readFileSync(sources, 'utf8')) as MacSourceChoices);
    const copied = join(folder.copy, 'choices.json');
    if (!existsSync(copied)) return;
    if (this.#choices === null || existsSync(folder.load_copy_mark))
      folder.write_choices(JSON.parse(readFileSync(copied, 'utf8')) as MemoryChoices);
  }
}
