import { orderedReviewCards } from '../../../../server/navigation/logic/review_cards.ts';
import type {
  ReviewQueueAsk,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from '../../../../server/navigation/views/review_queue_contracts.ts';
import { decisionIdentity } from './decision';
import type { ReviewSkipEntry, ReviewSkipMarks } from '../../../../server/review_skips/contracts.ts';
import type {
  NavigationReviewItem,
  NavigationReviewProposalItem,
  NavigationReviewTicketItem,
  ReviewAskItem,
  ReviewMessageItem,
  ReviewSummary,
} from '../navigation/contracts';

export interface WebReviewCard {
  key: string;
  item: NavigationReviewItem;
  manager_id: string | null;
  skipped: boolean;
  /** Null for the claims, which have one skip of their own on the server. */
  skipTarget: { kind: 'ticket' | 'conversation'; id: string; marks: ReviewSkipMarks } | null;
}

export interface ReviewOutbox {
  decisions: ReadonlySet<string>;
  reads: Readonly<Record<string, { through: number }>>;
  skips: Readonly<Record<string, ReviewSkipEntry>>;
  archiving?: ReadonlySet<string>;
}

// Two asks in one conversation can share a timestamp, so an answer hides only its own request.
export function askKey(ask: ReviewQueueAsk | ReviewAskItem): string {
  const identity = 'skip_mark' in ask ? Object.keys(ask.skip_mark.asks)[0] : ask.request_identity;
  return JSON.stringify([ask.conversation_id, ask.waiting_since, identity]);
}

export function itemKey(item: NavigationReviewItem): string {
  if (item.review_item_type === 'claims') return 'claims';
  return item.review_item_type === 'ticket'
    ? `ticket:${item.ticket_id}`
    : item.review_item_type === 'ask'
      ? `ask:${askKey(item)}`
      : `message:${item.conversation_id}`;
}

/**
 * The skip of a card as the owner saw it. The queue's mark holds the newest message in each
 * conversation, which can be newer than the run the card read when it came on screen. Each
 * message mark stops at the newest message the card showed, and at 0 when it showed none, so a
 * message the owner never saw stays new.
 */
export function skipTargetShown(
  target: NonNullable<WebReviewCard['skipTarget']>,
  shownThrough: Readonly<Record<string, number>>,
): NonNullable<WebReviewCard['skipTarget']> {
  const messages = Object.fromEntries(
    Object.entries(target.marks.messages).map(([conversation, sequence]) => {
      const shown = shownThrough[conversation] ?? 0;
      return [conversation, sequence === null ? shown : Math.min(sequence, shown)];
    }),
  );
  return { ...target, marks: { ...target.marks, messages } };
}

export function skipTargetKey(kind: 'ticket' | 'conversation', id: string): string {
  return JSON.stringify([kind, id]);
}

function toProposalItem(proposal: ReviewQueueProposal): NavigationReviewProposalItem {
  return {
    review_item_type: 'proposal',
    ticket_id: proposal.ticket_id,
    field: proposal.field,
    title: proposal.title,
    waiting_since: proposal.waiting_since,
    proposal_field: proposal.proposal_field,
    proposal_id: proposal.proposal_id,
  };
}

function toMessageItem(message: ReviewQueueMessage): ReviewMessageItem {
  return {
    review_item_type: 'message',
    conversation_id: message.conversation_id,
    address_id: message.address_id,
    owner_kind: message.owner_kind,
    owner_id: message.owner_id,
    title: message.title,
    waiting_since: message.waiting_since,
    latest_sequence: message.latest_sequence,
    owner_read_through_sequence: message.owner_read_through_sequence,
    recap: message.recap,
  };
}

function toAskItem(ask: ReviewQueueAsk): ReviewAskItem {
  return {
    review_item_type: 'ask',
    conversation_id: ask.conversation_id,
    address_id: ask.address_id,
    owner_kind: ask.owner_kind,
    owner_id: ask.owner_id,
    title: ask.title,
    waiting_since: ask.waiting_since,
    recap: ask.recap,
    pending_ask: ask.pending_ask,
    request_identity: Object.keys(ask.skip_mark.asks)[0],
  };
}

/**
 * A null sequence never hides a message, because an unknown newest sequence can be newer than the
 * local bound.
 */
export function messageAnsweredLocally(
  message: Pick<ReviewMessageItem, 'conversation_id' | 'latest_sequence'>,
  reads: ReviewOutbox['reads'],
): boolean {
  const through = reads[message.conversation_id]?.through;
  return (
    through !== undefined &&
    message.latest_sequence !== null &&
    message.latest_sequence !== undefined &&
    message.latest_sequence <= through
  );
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
  const proposals = new Set<string>(), conversations = new Set<string>();
  for (const entry of entries) {
    const messages = entry.kind === 'ticket' ? entry.messages : entry.message ? [entry.message] : [];
    if (entry.kind === 'ticket' && entry.proposal) proposals.add(decisionIdentity(entry.id, entry.proposal.proposal_id));
    for (const { conversation_id } of messages) conversations.add(conversation_id);
  }
  return { proposals, conversations };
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
  if (!entry) return true;
  const parts = entry.kind === 'ticket'
    ? [entry.proposal, ...entry.messages, entry.ask]
    : [entry.message, entry.ask];
  return parts.every((part) => !part || part.skipped || !pendingCovers(skip, part.skip_mark));
}

function visibleCards(entries: readonly ReviewQueueEntry[], outbox: ReviewOutbox): WebReviewCard[] {
  const cards: WebReviewCard[] = [];
  for (const { kind, part: entry } of orderedReviewCards(entries)) {
    if (kind === 'ticket') {
      const pending = outbox.skips[skipTargetKey('ticket', entry.id)];
      // A decision can remove the only new part before the next queue read, so keep the server's
      // per-part skip flags.
      const proposal = entry.proposal && !outbox.decisions.has(decisionIdentity(entry.id, entry.proposal.proposal_id)) ? entry.proposal : null;
      const messages = entry.messages.filter((message) => !messageAnsweredLocally(message, outbox.reads));
      const { ask } = entry;
      if (!proposal && !messages.length && !ask) continue;
      const item: NavigationReviewTicketItem = {
        review_item_type: 'ticket',
        ticket_id: entry.id,
        title: entry.title,
        waiting_since: entry.waiting_since,
        recap: entry.recap,
        proposal: proposal ? toProposalItem(proposal) : null,
        messages: messages.map(toMessageItem),
        ask: ask ? toAskItem(ask) : null,
      };
      cards.push({
        key: itemKey(item),
        item,
        manager_id: entry.manager_id,
        skipped: [proposal, ...messages, ask].every(
          (part) => !part || part.skipped || pendingCovers(pending, part.skip_mark),
        ),
        skipTarget: { kind: 'ticket', id: entry.id, marks: entry.skip_mark },
      });
    } else {
      if (kind === 'message' && messageAnsweredLocally(entry, outbox.reads)) continue;
      if (entry.owner_kind === 'manager' && outbox.archiving?.has(entry.owner_id)) continue;
      const item = kind === 'message' ? toMessageItem(entry) : toAskItem(entry);
      const id = entry.conversation_id;
      const pending = outbox.skips[skipTargetKey('conversation', id)];
      cards.push({
        key: itemKey(item),
        item,
        manager_id: entry.owner_kind === 'manager' ? entry.owner_id : null,
        skipped: entry.skipped || pendingCovers(pending, entry.skip_mark),
        skipTarget: { kind: 'conversation', id, marks: entry.skip_mark },
      });
    }
  }
  return cards;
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
  const { claims } = response;
  if (claims) {
    const { newest, waiting_since, skipped } = claims;
    const title = `${claims.claims} ${claims.claims === 1 ? 'claim' : 'claims'} from the night`;
    cards.push({ key: 'claims', item: { review_item_type: 'claims', title, waiting_since, newest }, manager_id: null, skipped, skipTarget: null });
  }
  const skippedCount = cards.filter((card) => card.skipped).length;
  return {
    available: true,
    cards,
    summary: { new: cards.length - skippedCount, skipped: skippedCount },
    installationId: response.installation_id,
  };
}
