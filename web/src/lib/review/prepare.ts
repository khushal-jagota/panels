import { readConversation, readUnreadMessages } from '../conversation/wire';
import type { ReviewAskItem, ReviewMessageItem } from '../navigation/contracts';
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
