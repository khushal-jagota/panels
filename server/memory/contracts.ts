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
/** What the server keeps for itself, with the secrets of this one brain. */
export interface MemoryState {
  readonly database_password: string;
  readonly gbrain_token: string | null;
  /** The GBrain that last changed the database. */
  readonly gbrain_version: string | null;
  /** The settings that GBrain has now. A difference means that they must be written again. */
  readonly applied_settings: Readonly<Record<string, string>>;
  /** The backup does not hold the key, so a restored home asks for it again. */
  readonly search_key: string | null;
  readonly applied_search_key: string | null;
  /** The date of the next night in the time zone of the person. */
  readonly next_night: string | null;
  readonly last_night: MemoryNight | null;
  /** `doctor --alert` answered "unknown" the last time. The second time in a row counts. */
  readonly health_unknown: boolean;
  readonly health_problem: boolean;
}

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
