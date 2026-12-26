import { readConversation, readUnreadMessages } from '../conversation/wire';
import type { NavigationReviewItem, ReviewAskItem, ReviewMessageItem } from '../navigation/contracts';
import { queries } from '../queryCatalogue';
import { askKey } from './queue';

const snapshot = {
  gcTime: 0,
  staleTime: Infinity,
  retry: false,
  meta: { followsChangeStream: false },
};

export function reviewMessages(item: ReviewMessageItem) {
  const id = item.conversation_id;
  return {
    ...snapshot,
    queryKey: ['review-messages', id, item.owner_read_through_sequence, item.latest_sequence, item.waiting_since],
    queryFn: () => readUnreadMessages(id),
  };
}

export function reviewQuestion(item: ReviewAskItem) {
  return {
    ...snapshot,
    queryKey: ['review-question', askKey(item)],
    queryFn: () => readConversation(item.conversation_id),
  };
}

export function messagesOf(item: NavigationReviewItem): ReviewMessageItem[] {
  return item.review_item_type === 'message' ? [item] : item.review_item_type === 'ticket' ? item.messages : [];
}

/** Everything that a card shows, by kind of read. */
export function cardReads(item: NavigationReviewItem) {
  const ask = item.review_item_type === 'ticket' ? item.ask : item.review_item_type === 'ask' ? item : null;
  return {
    proposals: item.review_item_type === 'ticket' && item.proposal ? [queries.workspaceTicket(item.ticket_id)] : [],
    messages: messagesOf(item).map(reviewMessages),
    claims: item.review_item_type === 'claims' ? [queries.claims()] : [],
    questions: ask ? [reviewQuestion(ask)] : [],
  };
}
