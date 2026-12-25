import type { BackendInstanceId } from '../drivers/core/identity.ts';

export const NIGHT_INTERVALS = [1, 2, 7] as const;
export type NightInterval = (typeof NIGHT_INTERVALS)[number];

/** What the person chose. The backup holds it. */
export interface MemoryChoices {
  readonly enabled: boolean;
  readonly only_my_taste: boolean;
  readonly backend_key: BackendInstanceId | null;
  /** Null follows the newest model of the family that the agent names. */
  readonly small_model: string | null;
  readonly middle_model: string | null;
  readonly days_between_nights: NightInterval;
  readonly time_zone: string;
}
export interface MemoryNight {
  readonly started_at: string;
  readonly ended_at: string;
  readonly completed: boolean;
}
/** What the brain keeps for itself, with the secrets of this one database. */
export interface BrainState {
  readonly database_password: string;
  readonly gbrain_token: string | null;
  /** The GBrain that last changed the database. */
  readonly gbrain_version: string | null;
  /** The settings that GBrain has now. A difference means that they must be written again. */
  readonly applied_settings: Readonly<Record<string, string>>;
  readonly applied_search_key: string | null;
  /** `doctor --alert` answered "unknown" the last time. The second time in a row counts. */
  readonly health_unknown: boolean;
}
/** What the front keeps for itself. */
export interface FrontState {
  /** The backup does not hold the key, so a restored home asks for it again. */
  readonly search_key: string | null;
  /** The date of the next night in the time zone of the person. */
  readonly next_night: string | null;
  readonly last_night: MemoryNight | null;
  readonly health_problem: boolean;
}
export type MemoryState = BrainState & FrontState;

export type MemoryActivity = 'off' | 'starting' | 'on' | 'stopping';
export type MemoryProblem =
  | { readonly kind: 'not_in_package' }
  | { readonly kind: 'signed_out'; readonly agent_label: string }
  /** The agent is gone, or a model of it is switched off. Searches and saves still work. */
  | { readonly kind: 'no_model' }
  | { readonly kind: 'did_not_start' }
  | { readonly kind: 'night_failed' };

export interface MemoryModelOption {
  readonly model_id: string;
  readonly display_name: string;
}
export interface MemoryAgentOption {
  readonly backend_key: BackendInstanceId;
  readonly label: string;
  readonly signed_out: boolean;
  readonly models: readonly MemoryModelOption[];
  readonly newest_small_model: string | null;
  readonly newest_middle_model: string | null;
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
  readonly search_key_saved: boolean;
  readonly activity: MemoryActivity;
  readonly night_runs: boolean;
  readonly next_night: string | null;
  readonly last_night: MemoryNight | null;
  readonly problem: MemoryProblem | null;
  readonly agents: readonly MemoryAgentOption[];
}
export interface MemoryCommandAnswer {
  readonly is_error: boolean;
  readonly text: string;
}
export interface MemoryCommandDescription {
  readonly name: string;
  readonly description: string;
  readonly input_schema: unknown;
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
export interface OutsideSource {
  /** At most 32 small letters, digits and hyphens. */
  readonly id: string;
  /** GBrain reads it itself, or it gets the new pages. */
  readonly from:
    | {
        /** The options of `gbrain sources add`. */
        readonly options: readonly string[];
        /** Only the process of this reading gets it. */
        readonly environment: Readonly<Record<string, string>>;
      }
    | { readonly pages: readonly OutsidePage[] };
}
export interface MemoryReading {
  readonly time_zone: string;
  /** Ends when GBrain has all that is new. */
  read(source: OutsideSource): Promise<void>;
}

// Between the front, the brain and the agents.

export type SearchService = 'voyage';
/** The agent of one model. A null model is the newest one of the family. */
export interface ModelChoice {
  readonly backend_key: BackendInstanceId | null;
  readonly model_id: string | null;
}
export interface ModelChoices {
  readonly small: ModelChoice;
  readonly middle: ModelChoice;
}
/** A model that answers now. */
export interface AgentModel {
  /** Its name at the private address. */
  readonly name: string;
  /** Present when another program can start this agent for one question. */
  readonly program: {
    readonly driver_kind: string;
    /** The full name of the model. */
    readonly model: string;
    readonly argv: readonly string[];
    /** Where the agent keeps its login, when the home names a place for it. */
    readonly home: readonly [string, string] | null;
  } | null;
}
export interface ChosenModels {
  readonly small: AgentModel;
  readonly middle: AgentModel;
  readonly small_model_takes_facts: boolean;
}
