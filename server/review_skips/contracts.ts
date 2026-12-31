export interface ReviewSkipMarks {
  proposal: { identity: string; order: [number, number] } | null;
  messages: Record<string, number | null>;
  asks: Record<string, number>;
}

export interface ReviewSkipEntry {
  kind: 'ticket' | 'conversation';
  id: string;
  marks: ReviewSkipMarks;
  at: number;
  whole: boolean;
}

export interface ReviewSkipsResponse {
  entries: ReviewSkipEntry[];
}

export interface ReviewSkipsWrite {
  entries: ReviewSkipEntry[];
}

export interface ReviewCardsMove {
  to: 'new' | 'skipped';
  cards: { kind: 'ticket' | 'manager' | 'chief'; id: string }[];
}

/** Ticket IDs, Manager IDs or `chief`. An empty list returns every card to oldest first. */
export interface ReviewCardsOrder {
  cards: string[];
}

export interface ReviewPlace {
  kind: ReviewSkipEntry['kind'];
  id: string;
  place: number;
  skipped: boolean;
  /** The proposal on the card when it got its place. */
  proposal_id: number | null;
  placed_at_ms: number;
}

/** The one card for all claims that the memory found and that the User did not judge. */
export interface WaitingClaimsCard {
  claims: number;
  /** The number of the newest one. A skip names it. */
  newest: number;
  /** Unix seconds. */
  waiting_since: number;
  skipped: boolean;
}

/** The first text on how the User wants The Boss and all Managers to work with them. */
export interface WorkingTextCard {
  text: string;
  /** Unix seconds. */
  waiting_since: number;
  skipped: boolean;
}

export { REVIEW_SKIP_LIMIT } from '../shared/limits.ts';
