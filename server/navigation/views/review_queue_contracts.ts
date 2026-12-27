import type { PendingAsk } from '../../shared/navigation.ts';
import type { ReviewSkipMarks, WaitingClaimsCard } from '../../review_skips/contracts.ts';

export interface ReviewQueueProposal {
  identity: string;
  ticket_id: string;
  field: string;
  proposal_field: string;
  title: string;
  waiting_since: number;
  proposal_id: number;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueMessage {
  conversation_id: string;
  address_id: string;
  address_current: boolean;
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  title: string;
  waiting_since: number;
  owner_read_through_sequence: number;
  latest_sequence: number | null;
  recap: string;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueAsk {
  conversation_id: string;
  address_id: string | null;
  owner_kind: 'ticket' | 'manager' | 'chief';
  owner_id: string;
  title: string;
  waiting_since: number;
  recap: string;
  pending_ask: PendingAsk | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

export interface ReviewQueueTicketEntry {
  kind: 'ticket';
  id: string;
  title: string;
  recap: string;
  stage: string;
  manager_id: string | null;
  project_id: string | null;
  waiting_since: number;
  /** The position that The Boss gave the entry, before every entry with none. */
  place: number | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
  proposal: ReviewQueueProposal | null;
  messages: ReviewQueueMessage[];
  ask: ReviewQueueAsk | null;
}

export interface ReviewQueueConversationEntry {
  kind: 'conversation';
  id: string;
  address_id: string;
  owner_kind: 'manager' | 'chief';
  owner_id: string;
  project_id: string | null;
  title: string;
  waiting_since: number;
  /** The position that The Boss gave the entry, before every entry with none. */
  place: number | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
  message: ReviewQueueMessage | null;
  ask: ReviewQueueAsk | null;
}

export type ReviewQueueEntry = ReviewQueueTicketEntry | ReviewQueueConversationEntry;

export interface ReviewQueueCounts {
  new_entries: number;
  skipped_entries: number;
  new_cards: number;
  skipped_cards: number;
}

export type ReviewQueueResponse =
  | {
      available: true;
      /** New at each start of the server. */
      installation_id: string | null;
      /** The server's lasting name. It stays the same after a restart. */
      scope: string | null;
      counts: ReviewQueueCounts;
      entries: ReviewQueueEntry[];
      /** The last card. An installed iPhone app stops at an entry of an unknown kind. */
      claims: WaitingClaimsCard | null;
    }
  | {
      available: false;
      installation_id: null;
      scope: null;
      counts: null;
      entries: [];
      claims: null;
    };
