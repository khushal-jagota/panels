import type { BackendInstanceId } from '../drivers/core/identity.ts';

export const NIGHT_INTERVALS = [1, 2, 7] as const;
export type NightInterval = (typeof NIGHT_INTERVALS)[number];

export const SETUP_STEPS = ['memory', 'learn', 'models', 'accounts', 'search', 'on'] as const;
export type SetupStep = (typeof SETUP_STEPS)[number];
/** The services for search by meaning, with the names that a person sees. */
export const SEARCH_SERVICES = {
  voyage: 'Voyage',
  openai: 'OpenAI',
  google: 'Google',
  openrouter: 'OpenRouter',
} as const;
export type SearchService = keyof typeof SEARCH_SERVICES;
export interface SearchKey {
  readonly service: SearchService;
  readonly key: string;
}
/** The agent of one model. A null model is the newest one of the family that the agent names. */
export interface ModelChoice {
  readonly backend_key: BackendInstanceId;
  /** Absent or null is the default account of the agent. */
  readonly account_id?: string | null;
  readonly model_id: string | null;
}

/** What the person chose. The backup holds it. */
export interface MemoryChoices {
  readonly enabled: boolean;
  readonly only_my_taste: boolean;
  /** The small model. Null until the setup has it. */
  readonly notes_model: ModelChoice | null;
  /** The middle model. */
  readonly memory_model: ModelChoice | null;
  readonly deep_model?: ModelChoice | null;
  readonly subagent_model?: ModelChoice | null;
  readonly days_between_nights: NightInterval;
  readonly time_zone: string;
  /** Regular Staff brings pages at the start of a conversation and after it is compacted. */
  readonly brings_at_start: boolean;
  /** Regular Staff brings pages with each message. */
  readonly brings_with_messages: boolean;
  /** Each night lists who believes what. The User judges each claim in Review. */
  readonly suggests_claims: boolean;
  readonly publish_skills: boolean;
  readonly publish_advisor: boolean;
  readonly saves_during_chat: boolean;
  /** Where the person is in the setup. Null after the first good start. */
  readonly setup_step: SetupStep | null;
}
export interface MemoryNight {
  readonly started_at: string;
  readonly ended_at: string;
  readonly completed: boolean;
}
export interface AgentsLogin {
  readonly client_id: string;
  readonly client_secret: string;
  readonly folder_limits_removed?: boolean;
}
export const MAC_SOURCES = ['imessage', 'contacts'] as const;
export type MacSource = (typeof MAC_SOURCES)[number];
/** Their names in GBrain. */
export const MAC_SOURCE_IDS: Readonly<Record<MacSource, string>> = {
  imessage: 'messages',
  contacts: 'contacts-mac',
};
/** What a home saved before iMessage was one connection. `memory_sources` makes that connection of it. */
export type MacSourceChoices = {
  readonly [source in MacSource]?: { readonly machine_id: string; readonly on: boolean };
};
/** What the brain keeps for itself, with the secrets of this one database. */
export interface BrainState {
  readonly personal_pages_created?: boolean;
  readonly database_password: string;
  readonly gbrain_token: string | null;
  /** The login for all who are not the memory itself. It can read and write without administration. */
  readonly agents_login?: AgentsLogin | null;
  /** The GBrain that last changed the database. */
  readonly gbrain_version: string | null;
  /** From the first change to the last one. Until then only `copy-before-update` is whole. */
  readonly database_is_changing: boolean;
  /** Unix seconds. A copy of this time took the place of the memory, and the learning does not know. */
  readonly went_back_to?: number | null;
  /** The settings that GBrain has now. A difference means that they must be written again. */
  readonly applied_settings: Readonly<Record<string, string>>;
  /** The service whose search data the database can hold now. */
  readonly applied_search_service: SearchService | null;
  /** The pass, not the key, with which GBrain last sent all pages to the service. */
  readonly applied_search_key: string | null;
  /** A failed picture import must not restart the text migration. */
  readonly applied_picture_key?: string | null;
  /** The address that each added source of a Mac reads from. */
  readonly source_ports?: MacPorts;
  /** `doctor --alert` answered "unknown" the last time. The second time in a row counts. */
  readonly health_unknown: boolean;
}
/** What the front keeps for itself. */
export interface FrontState {
  /** The backup does not hold the key, so a restored home asks for it again. */
  readonly search_key: SearchKey | null;
  /** The date of the next night in the time zone of the person. */
  readonly next_night: string | null;
  readonly last_night: MemoryNight | null;
  readonly health_problem: boolean;
  /** Unix seconds. The memory learns only from work that ended later. */
  readonly first_on?: number;
  readonly on_since: number | null;
}
/** What the address of the Mac sources keeps for itself. */
export interface MacState {
  readonly mac_key?: string;
  readonly mac_ports?: MacPorts;
}
/** Where GBrain reads a source: a port of this machine. */
export type MacPorts = { readonly [source in MacSource]?: number };
export interface MacAddress {
  readonly port: number;
  readonly key: string;
}
export type MemoryState = BrainState & FrontState & MacState;

export type MemoryActivity = 'off' | 'starting' | 'on' | 'stopping';
export type MemoryProblem =
  | { readonly kind: 'not_in_package' }
  | { readonly kind: 'signed_out'; readonly agent_label: string }
  | { readonly kind: 'did_not_answer'; readonly agent_label: string }
  /** The sentence of a chat for it: which account, and when it has room again. */
  | { readonly kind: 'usage_limit'; readonly said: string }
  /** The agent is gone, or a model of it is switched off. Searches and saves still work. */
  | { readonly kind: 'no_model' }
  /** With a time when the copy of that time did not load. */
  | { readonly kind: 'did_not_start'; readonly copied_at: string | null }
  /** Null when there is no copy at all. */
  | { readonly kind: 'old_copy'; readonly copied_at: string | null }
  | { readonly kind: 'disk_is_full' }
  /** The home tries again by itself, with longer and longer waits. */
  | { readonly kind: 'programs_did_not_come' }
  /** The home waits for a person. */
  | { readonly kind: 'programs_are_damaged' }
  | {
      readonly kind: 'too_little_ram';
      readonly free_bytes: number;
      readonly needed_bytes: number;
    }
  | { readonly kind: 'night_failed' };
/** The home writes these, so that an older app can also show a reason that it does not know. */
export interface ProblemWords {
  readonly title: string;
  /** Empty when there is nothing to add. */
  readonly text: string;
  /** For a setup that did not turn on. */
  readonly setup_text: string;
}

export interface MemoryModelOption {
  readonly model_id: string;
  readonly display_name: string;
}
export interface MemoryAccountModels {
  readonly signed_out: boolean;
  readonly models: readonly MemoryModelOption[];
  readonly newest_small_model: string | null;
  readonly newest_middle_model: string | null;
  readonly newest_deep_model?: string | null;
}
export interface MemoryAccountOption extends MemoryAccountModels {
  readonly account_id: string;
  readonly name: string;
  readonly is_default: boolean;
}
/** Its own models are those of the default account. */
export interface MemoryAgentOption extends MemoryAccountModels {
  readonly backend_key: BackendInstanceId;
  readonly label: string;
  /** Absent from an older server. */
  readonly accounts?: readonly MemoryAccountOption[];
}
export interface MemoryTokens {
  readonly day: number;
  readonly week: number;
  readonly month: number;
  readonly quarter: number;
}
/** What the page shows. */
export interface MemoryView {
  readonly available: boolean;
  readonly choices: MemoryChoices | null;
  readonly search_service: SearchService | null;
  /** The service refused the saved key at the last search. */
  readonly search_key_refused: boolean;
  readonly activity: MemoryActivity;
  /** What the first start must download. Null when the home has it. */
  readonly programs_download: {
    readonly total_bytes: number;
    /** Null while no download runs. */
    readonly downloaded_bytes: number | null;
  } | null;
  readonly night_runs: boolean;
  readonly next_night: string | null;
  readonly last_night: MemoryNight | null;
  readonly problem: (MemoryProblem & ProblemWords) | null;
  readonly agents: readonly MemoryAgentOption[];
  /** Both stay empty. An iPhone app from before iMessage was one connection reads them. */
  readonly macs: readonly never[];
  readonly mac_sources: null;
}
/** What the page of the memory gets. */
export interface PastLoad {
  id: string;
  failed?: boolean;
  state: 'ready' | 'adding' | 'added' | 'removing' | 'removed' | 'reversed' | 'empty';
  pages: number;
  items: number;
  from: string;
  until: string;
  already: number;
  deferred: number;
  kept: string[];
  stages_without_lessons?: string[];
}
export type ChatExports = Record<'mapping' | 'chat_messages', { label: string; format: string }>;
export interface MemoryPage extends MemoryView {
  readonly chat_exports: ChatExports;
  readonly past?: PastLoad[];
  readonly learning: LearningView;
}
export interface LearningView {
  /** Notes that wait to be written or filed now. */
  readonly waiting: number;
  /** Work that failed five times. */
  readonly set_aside: number;
}
/** Only earlier homes hold the first two reasons. */
export type WhyNotUsed = 'meaning' | 'one_case' | 'not_filed';
/** Words of the User that did not go into the memory. */
export interface LessonNotUsed {
  readonly title: string;
  /** The text of the page. For `not_filed` it is a text of Regular Staff, and nothing of an agent. */
  readonly text: string;
  /** Exact words of the User, and the text that they answered. */
  readonly said: readonly { readonly words: string; readonly answered: string | null }[];
  /** Without it, the reason is `meaning`. */
  readonly why?: WhyNotUsed;
  /** Unix seconds. */
  readonly stopped_at: number;
}
/** What someone believes, as the night found it on a page. It counts only after a yes of the User. */
export interface FoundClaim {
  readonly id: number;
  /** GBrain wants it back with the answer. */
  readonly source_id: string;
  readonly page: string;
  readonly text: string;
  /** `people/...` or `companies/...`, `brain` for the staff itself, or `world`. */
  readonly holder: string;
  /** From 0 to 1, how sure the holder is. */
  readonly weight: number;
  /** Unix seconds. */
  readonly found_at: number;
}
export interface WaitingClaim extends FoundClaim {
  /** Why GBrain did not take the last answer. */
  readonly problem: string | null;
}
export interface MemoryCommandAnswer {
  readonly is_error: boolean;
  readonly text: string;
  /** What GBrain tells the agent next to its answer, for example that a part of it is slow. */
  readonly notices: readonly string[];
}
export interface MemoryCommandDescription {
  readonly name: string;
  readonly description: string;
  readonly input_schema: unknown;
  /** The own mark of GBrain. */
  readonly only_reads: boolean;
}

// For the sources outside, such as mail.

/** The same slug again replaces the page. GBrain takes facts only from these types. */
export interface OutsidePage {
  readonly slug: string;
  readonly type: 'note' | 'tweet' | 'meeting';
  readonly title: string;
  readonly date: string;
  readonly text: string;
}
/** One place that the memory learns from. GBrain keeps where it stopped, under this ID. */
export type SummaryFallback = 'access_denied' | 'unavailable';
export interface OutsideSource {
  /** At most 32 small letters, digits and hyphens. */
  readonly id: string;
  /** GBrain reads it itself, or it gets the new pages. */
  readonly from:
    | {
        /** The earlier Fireflies registration, for summary reads if transcripts fail. */
        readonly summary_id?: string;
        /** The options of `gbrain sources add`. */
        readonly options: readonly string[];
        /** Only the process of this reading gets it. */
        readonly environment: Readonly<Record<string, string>>;
      }
    | { readonly pages: readonly OutsidePage[] };
  /** False when the person turned the account off, or another person signed in, during a reading. */
  readonly still_learns?: () => boolean;
}
export interface SourceArchive {
  hidden(id: string): boolean;
  list(): Promise<readonly { id: string; archived: boolean }[]>;
  change(id: string, archive: boolean): Promise<void>;
}
export interface MemoryReading {
  readonly archive?: SourceArchive;
  readonly time_zone: string;
  /** Ends when GBrain has all that is new. */
  read(source: OutsideSource): Promise<void | SummaryFallback>;
  /** Takes what is new on a Mac. GBrain knows it by the name of the source. */
  read_mac(source: MacSource, read: MacRead): Promise<void>;
}
/** One read that GBrain asks of its helper, and the answer of the connection. */
export type MacRead = (
  endpoint: string,
  query: Readonly<Record<string, string>>,
) => Promise<{ readonly status: number; readonly data: unknown }>;

/** What is said in a conversation when a message goes to its agent. */
export interface Talk {
  /** A direct message in this delivery. Lookup also uses briefs and earlier turns. */
  readonly user_message?: boolean;
  readonly project_id?: string | null;
  /** The agent runs a command alone, without a pipe. */
  readonly asks_first?: boolean;
  readonly conversation_id: string;
  readonly moment: 'start' | 'after_compaction' | 'message';
  /** The last turns, with the message that goes now at the end. */
  readonly turns: readonly { readonly by: 'user' | 'assistant'; readonly text: string }[];
  /** What the memory already brought and the agent still has. */
  readonly brought: readonly string[];
  /** The part of it from the last day, for an agent that does not say when it forgets. */
  readonly brought_today: readonly string[];
}
/** The text that the agent gets beside a message. */
export interface BroughtPages {
  /** Zero when only the text about how to work with the User comes. */
  readonly pages: number;
  readonly text: string;
}

// Between the front, the brain and the agents.

/** Search by meaning, at a private address that holds the key. */
export interface SearchAccess {
  readonly service: SearchService;
  /** A pass for this address only. */
  readonly key: string;
  readonly address: string;
}
export interface ModelChoices {
  readonly small: ModelChoice | null;
  readonly middle: ModelChoice | null;
  readonly deep?: ModelChoice | null;
  readonly subagent?: ModelChoice | null;
}
/** A model that answers now. */
export interface AgentModel {
  /** Its name at the private address. */
  readonly name: string;
}
export interface ChosenModels {
  readonly small: AgentModel;
  readonly middle: AgentModel;
  readonly deep?: AgentModel;
  readonly subagent?: AgentModel;
  readonly small_model_takes_facts: boolean;
}

export interface WorkingTextVersion {
  readonly version: number;
  readonly saved_at: number;
  readonly saved_by: 'owner' | 'memory';
  readonly reason: string | null;
  readonly text: string;
  /** The version that the User brought back with this one. */
  readonly went_back_to?: number;
}
export interface WaitingWorkingText {
  readonly text: string;
  /** Why the memory wrote it, or why it did not go into use. */
  readonly reason: string;
}
/** How the User wants The Boss and all Managers to work with them. */
export interface WorkingText {
  /** In use now. Empty when there is none. */
  readonly text: string;
  readonly locked: boolean;
  /** A text that a lock keeps out, or that waits for the yes of the User. */
  readonly waiting: WaitingWorkingText | null;
  /** Unix seconds. */
  readonly waiting_since?: number;
  /** The waiting words that the User skipped in Review. */
  readonly skipped?: string;
  /** The newest first. */
  readonly versions: readonly WorkingTextVersion[];
}
export type WorkingTextChange =
  /** `replaces` is the text that the User changed. */
  | { readonly text: string; readonly replaces: string }
  | { readonly locked: boolean }
  /** The waiting text that the User read. */
  | { readonly use: WaitingWorkingText }
  | { readonly back_to: number };
