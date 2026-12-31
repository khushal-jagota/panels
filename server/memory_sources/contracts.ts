/** What the screens and the server say to each other about the sources of the memory. */
import type { AccountState, ConnectedMac } from '../shared/connections.ts';

/** The services that the memory can read, in the order of the screens. */
export const MEMORY_SERVICES = [
  'gmail',
  'googlecalendar',
  'googlecontacts',
  'slack',
  'slackbot',
  'fireflies',
  'github',
  'twitter',
  'quo',
  'circleback',
  'imessage',
] as const;
export type MemoryService = (typeof MEMORY_SERVICES)[number];
export const has_channels = (service: string): boolean =>
  service === 'slack' || service === 'slackbot';

export interface MemoryAccount {
  readonly account_id: string;
  readonly service: MemoryService;
  readonly service_name: string;
  readonly name: string | null;
  readonly state: AccountState;
  /** The approval in Connections. */
  readonly learns: boolean;
  /** A pasted key of this service cannot read, so the person must sign in. */
  readonly needs_sign_in: boolean;
  /** The last reading failed, for one of its channels at least. */
  readonly unreadable: boolean;
  readonly summary_fallback?: 'access_denied' | 'unavailable';
  /** Meetings or conversations that failed, while the others were read. */
  readonly failed_items: { readonly count: number; readonly tries_again: boolean } | null;
  /** How many channels the person chose. Null for a service without channels. */
  readonly channels: number | null;
  readonly calendars: 'all' | number | null;
  /** Only for iMessage. Its Mac also gives Apple Contacts, which has a switch of its own. */
  readonly mac?: ConnectedMac & { readonly learns_contacts: boolean };
}
export interface MemoryLink {
  readonly link_id: string;
  readonly url: string;
  readonly kind: 'youtube_channel' | 'youtube_playlist' | 'feed';
  /** The last reading found no videos, episodes or posts there. */
  readonly unreadable: boolean;
}
export interface MemorySourcesView {
  readonly accounts: readonly MemoryAccount[];
  readonly links: readonly MemoryLink[];
}
export interface MemoryChannel {
  readonly channel_id: string;
  readonly name: string;
  readonly private: boolean;
  readonly chosen: boolean;
}
export interface MemoryCalendar {
  readonly id: string;
  readonly name: string;
  readonly primary: boolean;
  readonly chosen: boolean;
}
export type MemorySourcesChange =
  | { readonly account_id: string; readonly calendars: 'all' | readonly string[] }
  | { readonly account_id: string; readonly learns: boolean }
  | { readonly account_id: string; readonly learns_contacts: boolean }
  | { readonly account_id: string; readonly channels: readonly string[] }
  | { readonly add_link: string }
  | { readonly remove_link: string };
