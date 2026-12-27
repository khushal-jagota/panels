import type {
  ReviewQueueCard,
  ReviewQueueConversationEntry,
  ReviewQueueEntry,
  ReviewQueueTicketEntry,
} from '../views/review_queue_contracts.ts';

interface PageOf<Entry> {
  id: string;
  title: string;
  /** A Manager can have an entry for an older conversation too. */
  entries: [Entry, ...Entry[]];
  /** Oldest first. */
  cards: ReviewQueueCard[];
  place: number | null;
  waiting_since: number;
  /** One new card brings the whole page back, so that the reason stays above the button. */
  skipped: boolean;
}
/** Everything that waits from one person. */
export type ReviewQueuePage =
  | ({ kind: 'ticket' } & PageOf<ReviewQueueTicketEntry>)
  | ({ kind: 'manager' | 'chief' } & PageOf<ReviewQueueConversationEntry>);

const last = Number.MAX_SAFE_INTEGER;

const owner = (entry: ReviewQueueEntry) =>
  entry.kind === 'ticket'
    ? { kind: 'ticket', id: entry.id }
    : { kind: entry.owner_kind, id: entry.owner_id };

export function review_pages(entries: readonly ReviewQueueEntry[]): ReviewQueuePage[] {
  const owners = new Map<string, ReviewQueueEntry[]>();
  for (const entry of entries) {
    const key = JSON.stringify(Object.values(owner(entry)));
    owners.set(key, [...(owners.get(key) ?? []), entry]);
  }
  const pages = [...owners.values()].map((held) => ({
    ...owner(held[0]!),
    title: held[0]!.title,
    entries: held,
    // A stable sort, so a message stays above an ask of the same second.
    cards: held.flatMap(({ cards }) => cards).sort((a, b) => a.waiting_since - b.waiting_since),
    place: held.reduce<number | null>(
      (first, { place }) => (place === null ? first : Math.min(first ?? last, place)),
      null,
    ),
    waiting_since: Math.min(...held.map(({ waiting_since }) => waiting_since)),
    skipped: held.every(({ skipped }) => skipped),
  })) as ReviewQueuePage[];
  return pages.sort(
    (a, b) => (a.place ?? last) - (b.place ?? last) || a.waiting_since - b.waiting_since,
  );
}
