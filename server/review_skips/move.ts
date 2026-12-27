import type { TransactionSql } from '../core/database/contracts.ts';
import { PlannerError } from '../core/contracts.ts';
import { notice_after_commit } from '../core/database/index.ts';
import { ATTENTION_CHANGED } from '../core/changes/index.ts';
import { is_record } from '../core/records.ts';
import { read_review_queue } from '../navigation/views/review_cards.ts';
import type { ReviewCardsMove } from './contracts.ts';
import { write_review_skips } from './data.ts';

export function parse_review_cards_move(body: unknown): ReviewCardsMove {
  const to = is_record(body) ? body.to : undefined;
  if (to !== 'new' && to !== 'skipped')
    throw new PlannerError('validation', 'to must be new or skipped');
  const cards = is_record(body) ? body.cards : undefined;
  if (!Array.isArray(cards) || !cards.length)
    throw new PlannerError('validation', 'cards must name at least one card');
  return {
    to,
    cards: cards.map((card: unknown) => {
      if (
        !is_record(card) ||
        (card.kind !== 'ticket' && card.kind !== 'manager' && card.kind !== 'chief') ||
        typeof card.id !== 'string'
      )
        throw new PlannerError('validation', 'a card needs a kind and an id');
      return { kind: card.kind, id: card.id };
    }),
  };
}

/** Moves every named card, or none when one of them is not in Review. */
export function move_review_cards(
  tx: TransactionSql,
  { to, cards }: ReviewCardsMove,
  now_ms: number,
): void {
  const queue = read_review_queue(tx);
  if (!queue.available)
    throw new PlannerError('validation', 'Review is not available right now. Nothing moved.');
  const named = cards.map((card) => ({
    card,
    entries: queue.entries.filter((entry) =>
      entry.kind === 'ticket'
        ? card.kind === 'ticket' && entry.id === card.id
        : entry.owner_kind === card.kind && entry.owner_id === card.id,
    ),
  }));
  const absent = named.filter(({ entries }) => !entries.length).map(({ card }) => card.id);
  if (absent.length)
    throw new PlannerError('validation', `Not in Review: ${absent.join(', ')}. Nothing moved.`);
  const entries = named.flatMap((item) => item.entries);
  if (to === 'skipped') {
    write_review_skips(
      tx,
      entries.map(({ kind, id, skip_mark }) => ({
        kind,
        id,
        marks: skip_mark,
        at: now_ms,
        whole: true,
      })),
    );
    return;
  }
  notice_after_commit(tx, ATTENTION_CHANGED);
  for (const { kind, id } of entries) {
    tx.run('DELETE FROM review_skips WHERE entry_kind=? AND entry_id=?', [kind, id]);
    tx.run('DELETE FROM review_places WHERE entry_kind=? AND entry_id=? AND skipped=1', [kind, id]);
  }
}
