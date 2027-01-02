import { connection_card, key_request } from '../../connections/waiting.ts';
import { USER_MESSAGE } from '../../shared/conversation.ts';
import type { ReadSql } from '../../core/database/contracts.ts';
import type { ConversationValue, PendingAsk, WaitingAsk } from '../../shared/navigation.ts';
import type {
  ReviewPlace,
  ReviewSkipEntry,
  ReviewSkipMarks,
  WaitingClaimsCard,
  WorkingTextCard,
} from '../../review_skips/contracts.ts';
import { read_working_text_card } from '../../memory/working_text/store.ts';
import { read_claims_card } from '../../review_skips/claims.ts';
import { read_review_places, read_review_skips } from '../../review_skips/data.ts';
import { merge_marks, shows_newer } from '../../review_skips/logic/marks.ts';
import { read_supervisor } from '../../managers/data.ts';
import { NavigationUnavailable } from '../logic/errors.ts';
import { VIEW_CONFIG } from './configuration.ts';
import type { Fact } from './contracts.ts';
import { eligibleForOwnerReview, projectRecap, sectionKey } from './logic.ts';
import { askWaitingSince } from './projection.ts';
import { continuity } from './read.ts';
import {
  canonicalReviewAddress,
  messageWaitingSince,
  parentManagerSettled,
  record,
  ticketReviewMessage,
} from './review.ts';
import type {
  ReviewQueueAsk,
  ReviewQueueCard,
  ReviewQueueCounts,
  ReviewQueueEntry,
  ReviewQueueMessage,
  ReviewQueueProposal,
  ReviewQueueResponse,
} from './review_queue_contracts.ts';

export type {
  ReviewQueueAsk,
  ReviewQueueCard,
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
      working_text: WorkingTextCard | null;
      claims: WaitingClaimsCard | null;
    }
  | { available: false; total: null; skipped: null; cards: []; working_text: null; claims: null };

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

const waitingMessages = (conversation: Fact): NonNullable<ConversationValue['waiting_messages']> =>
  conversation.waiting_messages ?? [];

function messageCards(
  message: ReviewQueueMessage,
  conversation: Fact,
  skip: ReviewSkipEntry | undefined,
): ReviewQueueCard[] {
  const { conversation_id, address_id } = message;
  return waitingMessages(conversation).map(({ sequence, created_at, sent_at_ms }) => {
    const skip_mark = { ...EMPTY_MARKS, messages: { [conversation_id]: sequence } };
    return {
      kind: 'message',
      identity: `message:${conversation_id}:${sequence}`,
      conversation_id,
      address_id,
      sequence,
      waiting_since: created_at,
      sent_at_ms,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  });
}

/** Large forms have only an ID in navigation. Unlike program asks, they outlive a turn. */
function reviewAskBody(sql: ReadSql, ask: WaitingAsk): PendingAsk | null {
  if (ask.body) return ask.body;
  if (ask.kind === 'connection_card') {
    const card = connection_card(sql, ask.request_id);
    if (card?.state === 'pending') return { kind: ask.kind, card };
  }
  if (ask.kind === 'credential_request') {
    const request = key_request(sql, ask.request_id);
    if (request?.state === 'pending') return { kind: ask.kind, request };
  }
  return null;
}

function askCards(
  sql: ReadSql,
  { conversation_id, address_id }: ReviewQueueAsk,
  conversation: Fact | null,
  skip: ReviewSkipEntry | undefined,
): ReviewQueueCard[] {
  const asks: WaitingAsk[] = conversation?.waiting_asks ?? [];
  return asks.map((ask) => {
    const skip_mark = { ...EMPTY_MARKS, asks: { [ask.identity]: ask.created_at } };
    return {
      kind: 'ask',
      identity: `ask:${ask.identity}`,
      conversation_id,
      address_id,
      ask_kind: ask.kind,
      request_id: ask.request_id,
      pending_ask: reviewAskBody(sql, ask),
      also_waiting: ask.also_waiting.flatMap((id) => ownerTitle(sql, id) ?? []),
      waiting_since: ask.created_at,
      skipped: isPartSkipped(skip, skip_mark),
      skip_mark,
    };
  });
}

function proposalCard(proposal: ReviewQueueProposal): ReviewQueueCard {
  const { ticket_id, field, proposal_field, proposal_id, waiting_since, skipped, skip_mark } =
    proposal;
  return {
    kind: 'proposal',
    identity: `proposal:${proposal.identity}`,
    ticket_id,
    field,
    proposal_field,
    proposal_id,
    waiting_since,
    skipped,
    skip_mark,
  };
}

function ownerTitle(sql: ReadSql, conversation_id: string): string | null {
  const address_id = canonicalReviewAddress(sql, conversation_id);
  const address = address_id === null ? null : record(sql, ['address', address_id]);
  const owner = address && record(sql, [address.owner_kind, address.owner_id]);
  return owner ? String(owner.title ?? owner.label ?? '') : null;
}

function wholeEntry(cards: ReviewQueueCard[]) {
  return {
    skipped: cards.every((card) => card.skipped),
    skip_mark: combinedMark(cards.map((card) => card.skip_mark)),
    // A stable sort, so a message stays above an ask of the same second.
    cards: cards.sort((a, b) => a.waiting_since - b.waiting_since),
  };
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
  const cards: ReviewQueueCard[] = [];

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
      const latest_sequence = waitingMessages(conversation).at(-1)?.sequence ?? null;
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
      cards.push(...messageCards(messages[0]!, conversation, skip));
    }
    if (proposal) cards.push(proposalCard(proposal));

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
      cards.push(...askCards(sql, ask, conversation, skip));
    }
    if (!cards.length) return null;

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
      ...wholeEntry(cards),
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
    const latest_sequence = waitingMessages(conversation).at(-1)?.sequence ?? null;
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
    cards.push(...messageCards(message, conversation, skip));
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
    cards.push(...askCards(sql, ask, conversation, skip));
  }

  if (!cards.length) return null;

  return {
    kind: 'conversation',
    id: conversationId,
    address_id: id,
    owner_kind: ownerKind,
    owner_id: ownerId,
    project_id:
      ownerKind === 'manager' && typeof owner.project_id === 'string' ? owner.project_id : null,
    title,
    recap,
    waiting_since: rank,
    place: null,
    ...wholeEntry(cards),
    message,
    ask,
  };
}

export function review_message_positions(
  sql: ReadSql,
  kind: string,
  id: string,
): Record<string, number> {
  const rows = sql.all<{ conversation_id: string; latest_sequence: number }>(
    `SELECT u.conversation_id,
       (SELECT max(sequence) FROM conversation_events
        WHERE conversation_id=u.conversation_id AND kind='${USER_MESSAGE}') AS latest_sequence
     FROM navigation_view_index u
     WHERE u.owner_kind=? AND u.owner_id=? AND u.kind='address' AND u.unread=1`,
    [kind, id],
  );
  return Object.fromEntries(
    rows.map(({ conversation_id, latest_sequence }) => [conversation_id, latest_sequence]),
  );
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
      counts[entry.skipped ? 'skipped_entries' : 'new_entries'] += 1;
      const parts =
        entry.kind === 'ticket'
          ? [entry.proposal, ...entry.messages, entry.ask]
          : [entry.message, entry.ask];
      for (const part of parts) if (part) counts[part.skipped ? 'skipped_cards' : 'new_cards'] += 1;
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
      working_text: read_working_text_card(sql),
      claims: read_claims_card(sql),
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
      working_text: null,
      claims: null,
    };
  }
}

export function review_body(sql: ReadSql): ReviewBody {
  const queue = read_review_queue(sql);
  if (!queue.available)
    return {
      available: false,
      total: null,
      skipped: null,
      cards: [],
      working_text: null,
      claims: null,
    };
  const cards = queue.entries.map((entry): ReviewCard => ({
    kind: entry.kind === 'ticket' ? 'ticket' : entry.owner_kind,
    id: entry.kind === 'ticket' ? entry.id : entry.owner_id,
    title: entry.title,
    waits: [...new Set(entry.cards.map(({ kind }) => (kind === 'ask' ? 'question' : kind)))],
    skipped: entry.skipped,
    placed: entry.place !== null,
    stage: entry.kind === 'ticket' ? entry.stage : null,
    waiting_since: entry.waiting_since === Number.MAX_SAFE_INTEGER ? null : entry.waiting_since,
    conversation_id: entry.kind === 'ticket' ? null : entry.id,
  }));
  const skipped = cards.filter((card) => card.skipped).length;
  const { working_text, claims } = queue;
  return { available: true, total: cards.length, skipped, cards, working_text, claims };
}
