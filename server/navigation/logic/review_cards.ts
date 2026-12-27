import type {
  ReviewQueueAsk,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueTicketEntry,
} from '../views/review_queue_contracts.ts';

type Card = { place: number | null } & (
  | { kind: 'ticket'; part: ReviewQueueTicketEntry }
  | { kind: 'message'; part: ReviewQueueMessage }
  | { kind: 'ask'; part: ReviewQueueAsk }
);

const last = Number.MAX_SAFE_INTEGER;

export function orderedReviewCards(entries: readonly ReviewQueueEntry[]): Card[] {
  const cards: Card[] = [];
  for (const entry of entries) {
    const { place } = entry;
    if (entry.kind === 'ticket') {
      cards.push({ kind: 'ticket', place, part: entry });
    } else {
      if (entry.message) cards.push({ kind: 'message', place, part: entry.message });
      if (entry.ask) cards.push({ kind: 'ask', place, part: entry.ask });
    }
  }
  // Stable sort preserves navigation order for ties, then message before ask within a conversation.
  return cards.sort(
    (a, b) => (a.place ?? last) - (b.place ?? last) || a.part.waiting_since - b.part.waiting_since,
  );
}
