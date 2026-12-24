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

export { REVIEW_SKIP_LIMIT } from '../shared/limits.ts';
