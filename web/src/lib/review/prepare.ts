import { readConversation, readUnreadMessages } from '../conversation/wire';
import type { NavigationReviewItem, ReviewAskItem, ReviewMessageItem } from '../navigation/contracts';
import { queries } from '../queryCatalogue';

const snapshot = {
  gcTime: 0,
  staleTime: Infinity,
  retry: false,
  meta: { followsChangeStream: false },
};

/** One read holds all the waiting messages of a conversation. */
export function reviewMessages({ conversation_id, latest_sequence }: ReviewMessageItem) {
  return {
    ...snapshot,
    queryKey: ['review-messages', conversation_id, latest_sequence],
    queryFn: () => readUnreadMessages(conversation_id),
  };
}

export function reviewQuestion({ id, conversation_id }: ReviewAskItem) {
  return {
    ...snapshot,
    queryKey: ['review-question', id],
    queryFn: () => readConversation(conversation_id),
  };
}

/** Everything that a page shows, by kind of read. */
export function cardReads(item: NavigationReviewItem) {
  const parts = item.review_item_type === 'page' ? item.parts : [];
  const messages = parts.flatMap((part) => part.review_item_type === 'message' ? [reviewMessages(part)] : []);
  return {
    proposals: parts.flatMap((part) => part.review_item_type === 'proposal' ? [queries.workspaceTicket(part.ticket_id)] : []),
    messages: [...new Map(messages.map((read) => [JSON.stringify(read.queryKey), read])).values()],
    workingText: item.review_item_type === 'working_text' ? [queries.workingText()] : [],
    claims: item.review_item_type === 'claims' ? [queries.claims()] : [],
    questions: parts.flatMap((part) => part.review_item_type === 'ask' ? [reviewQuestion(part)] : []),
  };
}
