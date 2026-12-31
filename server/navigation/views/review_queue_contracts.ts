import type { PendingAsk } from '../../shared/navigation.ts';
import type {
  ReviewSkipMarks,
  WaitingClaimsCard,
  WorkingTextCard,
} from '../../review_skips/contracts.ts';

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

interface ReviewQueueCardState {
  /** It stays the same while the thing waits. */
  identity: string;
  waiting_since: number;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
}

/** One thing that waits for the User. Every kind of thing is one of these. */
export type ReviewQueueCard = ReviewQueueCardState &
  (
    | {
        kind: 'message';
        sent_at_ms?: number | null;
        conversation_id: string;
        address_id: string;
        sequence: number;
      }
    | {
        kind: 'proposal';
        ticket_id: string;
        field: string;
        proposal_field: string;
        proposal_id: number;
      }
    | {
        kind: 'ask';
        conversation_id: string;
        address_id: string | null;
        ask_kind: PendingAsk['kind'];
        request_id: string;
        /** Null when it is too large for the queue. The conversation then has it. */
        pending_ask: PendingAsk | null;
        /** The names of the others who wait for the same sign-in. */
        also_waiting: string[];
      }
  );

/**
 * What waits in one Ticket or one conversation. `cards` holds all of it, oldest first. The other
 * fields that name a part are for the installed iPhone app, which shows one part of each kind.
 */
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
  cards: ReviewQueueCard[];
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
  recap: string;
  waiting_since: number;
  /** The position that The Boss gave the entry, before every entry with none. */
  place: number | null;
  skipped: boolean;
  skip_mark: ReviewSkipMarks;
  cards: ReviewQueueCard[];
  message: ReviewQueueMessage | null;
  ask: ReviewQueueAsk | null;
}

export type ReviewQueueEntry = ReviewQueueTicketEntry | ReviewQueueConversationEntry;

export interface ReviewQueueCounts {
  /** Each entry is the page of one person. */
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
      /** The last two cards. An installed iPhone app stops at an entry of an unknown kind. */
      working_text: WorkingTextCard | null;
      claims: WaitingClaimsCard | null;
    }
  | {
      available: false;
      installation_id: null;
      scope: null;
      counts: null;
      entries: [];
      working_text: null;
      claims: null;
    };
