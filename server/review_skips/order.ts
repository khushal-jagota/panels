import type { TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { is_record } from '../core/records.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';
import type { ReviewCardsOrder } from './contracts.ts';

export function parse_review_cards_order(body: unknown): ReviewCardsOrder {
  const cards = is_record(body) ? body.cards : undefined;
  if (!Array.isArray(cards) || !cards.every((id) => typeof id === 'string'))
    throw new PlannerError('validation', 'cards must be a list of IDs');
  return { cards };
}

/** Puts the named cards first in their pile, before the cards that already have a place. */
export function order_review_cards(
  tx: TransactionSql,
  { cards }: ReviewCardsOrder,
  now_ms: number,
): void {
  const queue = read_review_queue(tx);
  if (!queue.available)
    throw new PlannerError(
      'validation',
      'Review is not available right now. The order did not change.',
    );
  const named = cards.map((id) => ({
    id,
    entries: queue.entries.filter(
      (entry) => (entry.kind === 'ticket' ? entry.id : entry.owner_id) === id,
    ),
  }));
  const absent = named.filter(({ entries }) => !entries.length).map(({ id }) => id);
  if (absent.length)
    throw new PlannerError(
      'validation',
      `Not in Review: ${absent.join(', ')}. The order did not change.`,
    );
  const placed = cards.length ? queue.entries.filter((entry) => entry.place !== null) : [];
  tx.run('DELETE FROM review_places');
  [...new Set([...named.flatMap(({ entries }) => entries), ...placed])].forEach((entry, place) =>
    tx.run(
      'INSERT INTO review_places (entry_kind,entry_id,place,skipped,proposal_id,placed_at_ms) VALUES (?,?,?,?,?,?)',
      [
        entry.kind,
        entry.id,
        place,
        entry.skipped ? 1 : 0,
        (entry.kind === 'ticket' && entry.proposal?.proposal_id) || null,
        now_ms,
      ],
    ),
  );
}
