import type { ReadSql } from '../../core/database/contracts.ts';
import {
  read_review_queue,
  type ReviewQueueCard,
  type ReviewQueueEntry,
} from '../../navigation/views/review_cards.ts';
import type { CardSource, WaitingCard } from './contracts.ts';
import { asks_the_user } from './kinds/message.ts';

/** Whose cards a place shows. This is the one place that says it. */
const SHOWN: Record<'chief' | 'manager' | 'ticket', boolean> = {
  chief: true,
  manager: true,
  ticket: true,
};
/** The Boss writes in the place itself, and a message that asks nothing stays in the app. */
function source_of(
  sql: ReadSql,
  entry: ReviewQueueEntry,
  card: ReviewQueueCard,
): CardSource | null {
  if (card.kind === 'message') {
    const { conversation_id, sequence } = card;
    const source = { kind: 'message' as const, conversation_id, sequence };
    return owner(entry) !== 'chief' && asks_the_user(sql, source) ? source : null;
  }
  if (card.kind === 'proposal') {
    const { ticket_id, field, proposal_id } = card;
    return { kind: 'proposal', ticket_id, field, proposal_id };
  }
  const { conversation_id, ask_kind, request_id } = card;
  return ask_kind === 'permission' || ask_kind === 'user_input'
    ? { kind: ask_kind, conversation_id, request_id }
    : { kind: ask_kind, conversation_id, id: request_id };
}
const owner = (entry: ReviewQueueEntry) => (entry.kind === 'ticket' ? 'ticket' : entry.owner_kind);

/** What the page Review holds for the User, oldest first. Null while Review cannot say. */
export function waiting_cards(sql: ReadSql): WaitingCard[] | null {
  const queue = read_review_queue(sql);
  if (!queue.available) return null;
  const cards: WaitingCard[] = queue.entries
    .filter((entry) => SHOWN[owner(entry)])
    .flatMap((entry) =>
      entry.cards.flatMap((card) => {
        const source = source_of(sql, entry, card);
        const { identity, waiting_since } = card;
        return source ? [{ identity, waiting_since, source }] : [];
      }),
    );
  const { claims } = queue;
  if (claims) {
    const { newest, waiting_since } = claims;
    cards.push({
      identity: `claims:${newest}`,
      waiting_since,
      source: { kind: 'claims', newest },
    });
  }
  return cards.sort((one, other) => one.waiting_since - other.waiting_since);
}
