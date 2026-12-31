import { merge_marks } from '../../../../server/review_skips/logic/marks.ts';
import type {
  ReviewQueueCard,
  ReviewQueueEntry,
  ReviewQueueResponse,
} from '../../../../server/navigation/views/review_queue_contracts.ts';
import { WORKING_TEXT_NAME } from '../memory/memory';
import { decisionIdentity } from './decision';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../../../server/review_skips/contracts.ts';
import type {
  NavigationReviewItem,
  NavigationReviewPageItem,
  ReviewPart,
  ReviewSummary,
} from '../navigation/contracts';

/** One page of Review: everything that waits from one person, or one card of the memory. */
export interface WebReviewCard {
  key: string;
  item: NavigationReviewItem;
  manager_id: string | null;
  skipped: boolean;
  /** The parts that the owner skipped before. A new part brings them back with it. */
  skippedParts: ReadonlySet<string>;
  /** Null for a card of the memory, which has a skip of its own on the server. */
  skipTarget: {
    kind: 'ticket' | 'conversation';
    id: string;
    /** What a skip of each part marks, by part. */
    marks: Readonly<Record<string, ReviewSkipMarks>>;
  } | null;
}

/** The messages that are finished here: all up to `through`, and the ones in `finished`. */
export interface FinishedMessages {
  through: number;
  finished?: readonly number[];
}

export interface ReviewOutbox {
  decisions: ReadonlySet<string>;
  reads: Readonly<Record<string, FinishedMessages>>;
  skips: Readonly<Record<string, ReviewSkipEntry>>;
  archiving?: ReadonlySet<string>;
}

export const pageKey = ({ owner_kind, owner_id }: Pick<NavigationReviewPageItem, 'owner_kind' | 'owner_id'>): string =>
  `${owner_kind}:${owner_id}`;

export function itemKey(item: NavigationReviewItem): string {
  return item.review_item_type === 'page' ? pageKey(item) : item.review_item_type;
}

/** The skip of a page as the owner saw it. A part that the owner never saw stays new. */
export function skipOfShown(
  { kind, id, marks }: NonNullable<WebReviewCard['skipTarget']>,
  shown: (part: string) => boolean,
): { kind: 'ticket' | 'conversation'; id: string; marks: ReviewSkipMarks } {
  const none: ReviewSkipMarks = { proposal: null, messages: {}, asks: {} };
  return {
    kind,
    id,
    marks: Object.entries(marks).reduce((all, [part, mark]) => (shown(part) ? merge_marks(all, mark) : all), none),
  };
}

export function skipTargetKey(kind: 'ticket' | 'conversation', id: string): string {
  return JSON.stringify([kind, id]);
}

export function messageFinished(sequence: number, held: FinishedMessages | undefined): boolean {
  return held !== undefined && (sequence <= held.through || Boolean(held.finished?.includes(sequence)));
}

function pendingCovers(pending: ReviewSkipEntry | undefined, marks: ReviewSkipMarks): boolean {
  if (!pending) return false;
  if (marks.proposal) {
    if (!pending.marks.proposal || pending.marks.proposal.identity !== marks.proposal.identity)
      return false;
  }
  for (const [conversation, sequence] of Object.entries(marks.messages)) {
    if (!(conversation in pending.marks.messages)) return false;
    if (sequence !== null && (pending.marks.messages[conversation] ?? -1) < sequence) return false;
  }
  for (const [identity, raised] of Object.entries(marks.asks)) {
    if (!(identity in pending.marks.asks) || pending.marks.asks[identity]! < raised)
      return false;
  }
  return true;
}

/** What the server's queue still holds, so that the outbox can forget the rest. */
export function heldByQueue({ entries }: Extract<ReviewQueueResponse, { available: true }>) {
  const proposals = new Set<string>(), messages = new Map<string, number[]>();
  for (const card of entries.flatMap(({ cards }) => cards)) {
    if (card.kind === 'proposal') proposals.add(decisionIdentity(card.ticket_id, card.proposal_id));
    if (card.kind === 'message') messages.set(card.conversation_id, [...(messages.get(card.conversation_id) ?? []), card.sequence]);
  }
  return { proposals, messages };
}

/**
 * A read that began after the server accepted the skip is right even when it shows the card as
 * new, because The Boss can move a card back to new before this page reads the skip.
 */
export function skipShownByQueue(
  response: Extract<ReviewQueueResponse, { available: true }> & { readStartedAt?: number },
  skip: ReviewSkipEntry,
  acceptedAt: number,
): boolean {
  if (response.readStartedAt !== undefined && response.readStartedAt > acceptedAt) return true;
  const entry = response.entries.find((item) => item.kind === skip.kind && item.id === skip.id);
  return !entry || entry.cards.every((card) => card.skipped || !pendingCovers(skip, card.skip_mark));
}

function partOf(card: ReviewQueueCard, entry: ReviewQueueEntry, page: Pick<NavigationReviewPageItem, 'owner_kind' | 'owner_id'>): ReviewPart {
  const { title } = entry;
  const { identity: id, waiting_since } = card;
  if (card.kind === 'proposal') {
    const { ticket_id, field, proposal_field, proposal_id } = card;
    return { review_item_type: 'proposal', id, title, waiting_since, ticket_id, field, proposal_field, proposal_id };
  }
  const { conversation_id } = card;
  if (card.kind === 'message') {
    const latest_sequence = Math.max(...entry.cards.flatMap((each) => each.kind === 'message' && each.conversation_id === conversation_id ? [each.sequence] : []));
    return { review_item_type: 'message', id, title, waiting_since, ...page, conversation_id, sequence: card.sequence, sent_at_ms: card.sent_at_ms, latest_sequence };
  }
  const { ask_kind, request_id, pending_ask, also_waiting } = card;
  return { review_item_type: 'ask', id, title, waiting_since, ...page, conversation_id, ask_kind, request_id, pending_ask, also_waiting };
}

function visibleCards(entries: readonly ReviewQueueEntry[], outbox: ReviewOutbox): WebReviewCard[] {
  return entries.flatMap((entry): WebReviewCard[] => {
    const owner = entry.kind === 'ticket'
      ? { owner_kind: 'ticket' as const, owner_id: entry.id }
      : { owner_kind: entry.owner_kind, owner_id: entry.owner_id };
    if (owner.owner_kind === 'manager' && outbox.archiving?.has(owner.owner_id)) return [];
    // An act of the owner can remove the only new card before the next queue read, so each card
    // keeps the server's skip flag.
    const cards = entry.cards.filter((card) =>
      card.kind === 'proposal' ? !outbox.decisions.has(decisionIdentity(card.ticket_id, card.proposal_id))
        : card.kind !== 'message' || !messageFinished(card.sequence, outbox.reads[card.conversation_id]));
    if (!cards.length) return [];
    const { kind, id, title, recap, waiting_since } = entry;
    const pending = outbox.skips[skipTargetKey(kind, id)];
    const skippedParts = new Set(cards.filter((card) => card.skipped || pendingCovers(pending, card.skip_mark)).map(({ identity }) => identity));
    return [{
      key: pageKey(owner),
      item: {
        review_item_type: 'page', ...owner, title, recap, waiting_since,
        conversation_id: kind === 'conversation' ? id : null,
        parts: cards.map((card) => partOf(card, entry, owner)),
      },
      manager_id: entry.kind === 'ticket' ? entry.manager_id : owner.owner_kind === 'manager' ? owner.owner_id : null,
      skipped: skippedParts.size === cards.length,
      skippedParts,
      skipTarget: { kind, id, marks: Object.fromEntries(cards.map((card) => [card.identity, card.skip_mark])) },
    }];
  });
}

export interface WebReviewProjection {
  available: boolean;
  cards: WebReviewCard[];
  summary: ReviewSummary | null;
  installationId: string | null;
}

export function projectWebReviewQueue(
  response: ReviewQueueResponse | undefined,
  outbox: ReviewOutbox,
): WebReviewProjection {
  if (!response || !response.available) {
    return {
      available: false,
      cards: [],
      summary: null,
      installationId: null,
    };
  }
  const cards = visibleCards(response.entries, outbox);
  const { working_text, claims } = response;
  if (working_text) {
    const { text, waiting_since, skipped } = working_text;
    cards.push({ key: 'working_text', item: { review_item_type: 'working_text', title: WORKING_TEXT_NAME, waiting_since, text }, manager_id: null, skipped, skippedParts: new Set(), skipTarget: null });
  }
  if (claims) {
    const { newest, waiting_since, skipped } = claims;
    const title = `${claims.claims} ${claims.claims === 1 ? 'claim' : 'claims'} from the night`;
    cards.push({ key: 'claims', item: { review_item_type: 'claims', title, waiting_since, newest }, manager_id: null, skipped, skippedParts: new Set(), skipTarget: null });
  }
  const skippedCount = cards.filter((card) => card.skipped).length;
  return {
    available: true,
    cards,
    summary: { new: cards.length - skippedCount, skipped: skippedCount },
    installationId: response.installation_id,
  };
}
