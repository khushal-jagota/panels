import type { ReadSql } from '../../core/database/contracts.ts';
import type { PendingAsk } from '../../shared/navigation.ts';
import type {
  ReviewPlace,
  ReviewSkipEntry,
  ReviewSkipMarks,
  WaitingClaimsCard,
} from '../../review_skips/contracts.ts';
import { self_improving_staff_is_shown } from '../../memory/shown.ts';
import { read_claims_card } from '../../review_skips/claims.ts';
import { read_review_places, read_review_skips } from '../../review_skips/data.ts';
import { merge_marks, shows_newer } from '../../review_skips/logic/marks.ts';
import { read_supervisor } from '../../managers/data.ts';
import { orderedReviewCards } from '../logic/review_cards.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { VIEW_CONFIG } from './configuration.ts';
import type { Fact } from './contracts.ts';
import { eligibleForOwnerReview, projectRecap, sectionKey } from './logic.ts';
import { askWaitingSince } from './projection.ts';
import { continuity } from './read.ts';
import {
  messageWaitingSince,
  parentManagerSettled,
  record,
  ticketReviewMessage,
} from './review.ts';
import type {
  ReviewQueueAsk,
  ReviewQueueCounts,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from './review_queue_contracts.ts';

export type {
  ReviewQueueAsk,
  ReviewQueueCounts,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from './review_queue_contracts.ts';

export type ReviewWait = 'proposal' | 'message' | 'question';
export interface ReviewCard {
  kind: 'ticket' | 'manager' | 'chief';
  id: string;
  title: string;
  waits: ReviewWait[];
  skipped: boolean;
  placed: boolean;
  stage: string | null;
  waiting_since: number | null;
  conversation_id: string | null;
}
export type ReviewBody =
  | {
      available: true;
      total: number;
      skipped: number;
      cards: ReviewCard[];
      claims: WaitingClaimsCard | null;
    }
  | { available: false; total: null; skipped: null; cards: []; claims: null };

const EMPTY_MARKS: ReviewSkipMarks = { proposal: null, messages: {}, asks: {} };

/**
 * The proposal identity format is stored in skip records and used by every client, so it cannot
 * change.
 */
export function canonicalProposalIdentity(ticketId: string, ticket: Fact): string {
  return JSON.stringify([
    ticketId,
    ticket.gating_field,
    ticket.proposal_field,
    ticket.proposal_created_at,
    ticket.proposal_id,
  ]);
}

function isPartSkipped(skip: ReviewSkipEntry | undefined, partMark: ReviewSkipMarks): boolean {
  return skip !== undefined && !shows_newer(skip.marks, partMark);
}

// Clients merge skips by map key, so two asks in one conversation need distinct keys even with
// equal timestamps.
function askMark(conversation: Fact | null, id: string, raised: number): ReviewSkipMarks {
  return {
    proposal: null,
    messages: {},
    asks: { [conversation?.pending_ask_identity ?? id]: raised },
  };
}

function combinedMark(parts: readonly ReviewSkipMarks[]): ReviewSkipMarks {
  return parts.reduce((acc, part) => merge_marks(acc, part), EMPTY_MARKS);
}

// A place belongs to one wait in one pile. A later wait starts after the card got its place.
function keepsPlace(entry: ReviewQueueEntry, held: ReviewPlace): boolean {
  const waited_from = entry.waiting_since === Number.MAX_SAFE_INTEGER ? 0 : entry.waiting_since;
  // An older unread message hides a replaced proposal from the waiting time.
  const proposal = entry.kind === 'ticket' ? entry.proposal : null;
  const replaced =
    proposal !== null && held.proposal_id !== null && proposal.proposal_id !== held.proposal_id;
  return held.skipped === entry.skipped && !replaced && waited_from * 1000 <= held.placed_at_ms;
}

function buildEntry(
  sql: ReadSql,
  kind: string,
  id: string,
  rank: number,
  skips: ReadonlyMap<string, ReviewSkipEntry>,
): ReviewQueueEntry | null {
  const value = record(sql, [kind, id]);
  if (value === null) throw new NavigationUnavailable('review member record is absent');

  if (kind === 'ticket') {
    const skip = skips.get(`ticket:${id}`);
    const title = String(value.title ?? '');
    const recap = projectRecap(value);
    let proposal: ReviewQueueProposal | null = null;
    if (
      !('integrity_error' in value) &&
      eligibleForOwnerReview(value, parentManagerSettled(sql, value))
    ) {
      const revision = typeof value.proposal_id === 'number' ? value.proposal_id : 0;
      const identity = canonicalProposalIdentity(id, value);
      const skip_mark: ReviewSkipMarks = {
        proposal: { identity, order: [Number(value.proposal_created_at), revision] },
        messages: {},
        asks: {},
      };
      proposal = {
        identity,
        ticket_id: id,
        field: String(value.gating_field),
        proposal_field: String(value.proposal_field),
        title,
        waiting_since: Number(value.proposal_created_at),
        proposal_id: revision,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      };
    }

    const messages: ReviewQueueMessage[] = [];
    const item = ticketReviewMessage(sql, id, value);
    if (item) {
      const { conversation } = item;
      const latest_sequence =
        typeof conversation.latest_owner_message_sequence === 'number'
          ? conversation.latest_owner_message_sequence
          : null;
      const skip_mark: ReviewSkipMarks = {
        proposal: null,
        messages: { [item.conversation_id]: latest_sequence },
        asks: {},
      };
      messages.push({
        conversation_id: item.conversation_id,
        address_id: item.address_id,
        address_current: true,
        owner_kind: 'ticket',
        owner_id: id,
        title,
        waiting_since: item.waiting_since,
        owner_read_through_sequence: Number(conversation.owner_read_through_sequence ?? 0),
        latest_sequence,
        recap,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      });
    }

    let ask: ReviewQueueAsk | null = null;
    const askWaiting = askWaitingSince(sql, 'ticket', value, value.conversation_id);
    if (askWaiting !== null && value.conversation_id) {
      const conversationId = String(value.conversation_id);
      const conversation = record(sql, ['conversation', conversationId]);
      const skip_mark = askMark(conversation, conversationId, askWaiting);
      ask = {
        conversation_id: conversationId,
        address_id: null,
        owner_kind: 'ticket',
        owner_id: id,
        title,
        waiting_since: askWaiting,
        recap,
        pending_ask: (conversation?.pending_ask ?? null) as PendingAsk | null,
        skipped: isPartSkipped(skip, skip_mark),
        skip_mark,
      };
    }

    const partMarks: ReviewSkipMarks[] = [];
    const partSkipped: boolean[] = [];
    if (proposal) {
      partMarks.push(proposal.skip_mark);
      partSkipped.push(proposal.skipped);
    }
    for (const message of messages) {
      partMarks.push(message.skip_mark);
      partSkipped.push(message.skipped);
    }
    if (ask) {
      partMarks.push(ask.skip_mark);
      partSkipped.push(ask.skipped);
    }
    if (!partMarks.length) return null;

    return {
      kind: 'ticket',
      id,
      title,
      recap,
      stage: String(value.stage ?? ''),
      manager_id: value.manager_kind === 'chief' ? null : value.manager_id,
      project_id: typeof value.project_id === 'string' ? value.project_id : null,
      waiting_since: rank,
      place: null,
      skipped: partSkipped.every(Boolean),
      skip_mark: combinedMark(partMarks),
      proposal,
      messages,
      ask,
    };
  }

  const ownerKind = value.owner_kind as 'manager' | 'chief';
  const ownerId = String(value.owner_id);
  const conversationId = String(value.conversation_id);
  const owner = record(sql, [ownerKind, ownerId]);
  const conversation = record(sql, ['conversation', conversationId]);
  if (owner === null || conversation === null)
    throw new NavigationUnavailable('review member owner is absent');
  const title = String(owner.title ?? owner.label ?? '');
  const recap = ownerKind === 'chief' ? read_supervisor(sql, ownerId).recap : projectRecap(owner);
  const skip = skips.get(`conversation:${conversationId}`);

  let message: ReviewQueueMessage | null = null;
  const messageTime = messageWaitingSince(conversation);
  if (messageTime !== null) {
    const latest_sequence =
      typeof conversation.latest_owner_message_sequence === 'number'
        ? conversation.latest_owner_message_sequence
        : null;
    const skip_mark: ReviewSkipMarks = {
      proposal: null,
      messages: { [conversationId]: latest_sequence },
      asks: {},
    };
    message = {
      conversation_id: conversationId,
      address_id: id,
      address_current: Boolean(value.current),
      owner_kind: ownerKind,
      owner_id: ownerId,
      title,
      waiting_since: messageTime,
      owner_read_through_sequence: Number(conversation.owner_read_through_sequence ?? 0),
      latest_sequence,
      recap,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  }

  let ask: ReviewQueueAsk | null = null;
  const askWaiting = askWaitingSince(sql, ownerKind, owner, conversationId);
  if (askWaiting !== null) {
    const skip_mark = askMark(conversation, conversationId, askWaiting);
    ask = {
      conversation_id: conversationId,
      address_id: id,
      owner_kind: ownerKind,
      owner_id: ownerId,
      title,
      waiting_since: askWaiting,
      recap,
      pending_ask: (conversation.pending_ask ?? null) as PendingAsk | null,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  }

  const partMarks: ReviewSkipMarks[] = [];
  const partSkipped: boolean[] = [];
  if (message) {
    partMarks.push(message.skip_mark);
    partSkipped.push(message.skipped);
  }
  if (ask) {
    partMarks.push(ask.skip_mark);
    partSkipped.push(ask.skipped);
  }
  if (!partMarks.length) return null;

  return {
    kind: 'conversation',
    id: conversationId,
    address_id: id,
    owner_kind: ownerKind,
    owner_id: ownerId,
    project_id:
      ownerKind === 'manager' && typeof owner.project_id === 'string' ? owner.project_id : null,
    title,
    waiting_since: rank,
    place: null,
    skipped: partSkipped.every(Boolean),
    skip_mark: combinedMark(partMarks),
    message,
    ask,
  };
}

/** An untrustworthy navigation index fails closed (`available: false`), never empty. */
export function read_review_queue(sql: ReadSql): ReviewQueueResponse {
  try {
    continuity(sql);
    const group = [sectionKey('review', null), 'current', VIEW_CONFIG.locales[0]];
    const total =
      sql.get<{ value: number }>(
        'SELECT value FROM navigation_view_counts WHERE section_key=? AND profile=? AND locale=?',
        group,
      )?.value ?? 0;
    const members = sql.all<{ kind: string; id: string; rank: number }>(
      'SELECT kind,id,rank FROM navigation_view_ordered WHERE section_key=? AND profile=? AND locale=? ORDER BY position',
      group,
    );
    if (members.length !== total)
      throw new NavigationUnavailable('navigation ordered projection is incomplete');
    const installation = sql.get<{ installation_id: string; scope: string }>(
      'SELECT installation_id,scope FROM navigation_signal_installation WHERE singleton=1',
    );
    const skips = new Map<string, ReviewSkipEntry>(
      read_review_skips(sql).map((skip) => [`${skip.kind}:${skip.id}`, skip]),
    );
    const places = new Map(
      read_review_places(sql).map((held) => [`${held.kind}:${held.id}`, held]),
    );
    const entries: ReviewQueueEntry[] = [];
    const counts: ReviewQueueCounts = {
      new_entries: 0,
      skipped_entries: 0,
      new_cards: 0,
      skipped_cards: 0,
    };
    for (const member of members) {
      const entry = buildEntry(sql, member.kind, member.id, member.rank, skips);
      if (!entry) continue;
      const held = places.get(`${entry.kind}:${entry.id}`);
      if (held && keepsPlace(entry, held)) entry.place = held.place;
      entries.push(entry);
      if (entry.kind === 'ticket') {
        if (entry.skipped) counts.skipped_entries += 1;
        else counts.new_entries += 1;
        if (entry.proposal) {
          if (entry.proposal.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
        for (const message of entry.messages) {
          if (message.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
        if (entry.ask) {
          if (entry.ask.skipped) counts.skipped_cards += 1;
          else counts.new_cards += 1;
        }
      } else {
        if (entry.message) {
          if (entry.message.skipped) {
            counts.skipped_entries += 1;
            counts.skipped_cards += 1;
          } else {
            counts.new_entries += 1;
            counts.new_cards += 1;
          }
        }
        if (entry.ask) {
          if (entry.ask.skipped) {
            counts.skipped_entries += 1;
            counts.skipped_cards += 1;
          } else {
            counts.new_entries += 1;
            counts.new_cards += 1;
          }
        }
      }
    }
    entries.sort(
      (a, b) => (a.place ?? Number.MAX_SAFE_INTEGER) - (b.place ?? Number.MAX_SAFE_INTEGER),
    );
    return {
      available: true,
      installation_id: installation?.installation_id ?? null,
      scope: installation?.scope ?? null,
      counts,
      entries,
      claims: self_improving_staff_is_shown() ? read_claims_card(sql) : null,
    };
  } catch (error) {
    const unprojected =
      error instanceof NavigationUnavailable ||
      (error instanceof Error &&
        (error.constructor === Error ||
          String((error as Error & { code?: string }).code ?? '').startsWith('SQLITE_')));
    if (!unprojected) throw error;
    return {
      available: false,
      installation_id: null,
      scope: null,
      counts: null,
      entries: [],
      claims: null,
    };
  }
}

export function review_body(sql: ReadSql): ReviewBody {
  const queue = read_review_queue(sql);
  if (!queue.available)
    return { available: false, total: null, skipped: null, cards: [], claims: null };
  const cards: ReviewCard[] = orderedReviewCards(queue.entries).map(
    ({ kind, place, part: entry }) => {
      const placed = place !== null;
      const waiting_since =
        entry.waiting_since === Number.MAX_SAFE_INTEGER ? null : entry.waiting_since;
      if (kind === 'ticket') {
        const waits: ReviewWait[] = [];
        if (entry.proposal) waits.push('proposal');
        if (entry.messages.length) waits.push('message');
        if (entry.ask) waits.push('question');
        return {
          kind: 'ticket',
          id: entry.id,
          title: entry.title,
          waits,
          skipped: entry.skipped,
          placed,
          stage: entry.stage,
          waiting_since,
          conversation_id: null,
        };
      }
      return {
        kind: entry.owner_kind,
        id: entry.owner_id,
        title: entry.title,
        waits: [kind === 'message' ? 'message' : 'question'],
        skipped: entry.skipped,
        placed,
        stage: null,
        waiting_since,
        conversation_id: entry.conversation_id,
      };
    },
  );
  const skipped = cards.filter((card) => card.skipped).length;
  return { available: true, total: cards.length, skipped, cards, claims: queue.claims };
}
