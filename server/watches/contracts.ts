import type { Timing } from '../schedules/contracts.ts';

export type WatchOwnerKind = 'chief' | 'manager' | 'ticket';
export interface WatchOwner {
  kind: WatchOwnerKind;
  id: string;
}
export type WatchFaultCode =
  | 'signed_out'
  | 'slow_down'
  | 'service_failed'
  | 'not_allowed'
  | 'needs_answer'
  | 'no_answer'
  | 'small_agent_failed'
  | 'invalid_use'
  | 'not_saved'
  | 'script_failed'
  | 'limit'
  | 'interrupted';
export interface WatchFault {
  code: WatchFaultCode;
  /** One or more whole sentences for a person and for the agent. */
  message: string;
  /** What the agent does now. Only the agent reads it, Settings does not show it. */
  next_step?: string;
}
/** `held` is news that went to the agent as a note, because the last Ticket is still open. */
export type WatchNews = 'woke' | 'ticket' | 'held';

/** The reads of one look, by account. */
export type WatchReads = Record<string, { service: string; name: string; count: number }>;
export type WatchUsage = {
  account?: string;
  calls: number;
  models: string[];
  cost_usd: number | null;
};
export interface WatchSummary {
  hired?: {
    description: string;
    state: 'off' | 'waiting' | 'testing' | 'on' | 'failed';
    missing: string | null;
  };
  completed_at?: number | null;
  timing?: Timing | null;
  usage?: WatchUsage | null;
  id: string;
  name: string;
  owner: WatchOwnerKind;
  /** Only for a script of a Worker. */
  ticket: { id: string; title: string } | null;
  every_seconds: number;
  services: string[];
  on: boolean;
  /** Null while the script was never on. */
  off_by: 'owner' | 'agent' | 'chief' | null;
  off_at: number | null;
  last_at: number | null;
  last_good_at: number | null;
  news_at: number | null;
  news: WatchNews | null;
  /** From the first failed look. `told_at` is null until the agent heard it. */
  broken: { since: number; reason: string; told_at: number | null } | null;
  /** The service asked for a pause until this time. */
  waits_until: number | null;
}
export interface WatchGroup {
  manager: string;
  manager_id: string;
  scripts: WatchSummary[];
}
/** The most reads of the scripts that are on. Chart scripts are not in it. */
export interface ServiceReads {
  service: string;
  name: string;
  scripts: number;
  per_minute: number;
  per_hour: number;
}
export interface WatchList {
  groups: WatchGroup[];
  reads: ServiceReads[];
}
export type WatchTest =
  | { state: 'waiting'; id: string; asked_at: number; memory: string | null }
  | { state: 'running'; id: string; asked_at: number; memory: string | null }
  | {
      state: 'passed';
      id: string;
      at: number;
      /** What a look on the timer would do now. The test did none of it. */
      would: WatchEffect & { memory: string };
      reads: WatchReads;
      usage?: WatchUsage;
    }
  | {
      state: 'failed';
      id: string;
      at: number;
      fault: WatchFault;
      reads: WatchReads;
      usage?: WatchUsage;
    };
export interface WatchEffect {
  finished?: boolean;
  news: WatchNews | null;
  /** The complete note to the agent, or null. */
  note: string | null;
  ticket_title: string | null;
}
export interface WatchDetails extends WatchSummary {
  text: string;
  /** False while the saved text is not the text that runs. */
  tested: boolean;
  /** JSON. */
  memory: string;
  test: WatchTest | null;
}
export interface LastTicket {
  id: string;
  title: string;
  open: boolean;
}
/** What the script reads at its start. */
export interface LookContext {
  services?: Record<string, string>;
  /** JSON, so that a long number stays whole. */
  memory: string;
  last_ticket: LastTicket | null;
  can_start_tickets: boolean;
}
/** What a good look gives back. */
export interface GoodLook {
  finished?: boolean;
  /** JSON. Null keeps the memory as it is. */
  memory: string | null;
  notes: string[];
  ticket: Record<string, unknown> | null;
}
export type Look = { reads: WatchReads; usage?: WatchUsage } & (
  | { state: 'good'; good: GoodLook }
  | { state: 'failed'; fault: WatchFault }
  | { state: 'paused'; until: number; reason: string }
  /** The home stopped or paused. It counts as no look. */
  | { state: 'interrupted' }
);
