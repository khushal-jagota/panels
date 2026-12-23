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

export { REVIEW_SKIP_LIMIT } from '../shared/limits.ts';
