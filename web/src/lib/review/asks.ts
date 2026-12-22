import type { ReviewAskItem } from '../navigation/contracts';
import type { ConversationView } from '../conversation/wire';
import { workspaceAddress } from '../workspaceAddress';

/** The conversation the ask was raised in, where it can also be answered. */
export function reviewAskHref(item: ReviewAskItem): string {
  const owner = item.owner_kind === 'chief' ? { kind: 'chief' as const } : { kind: item.owner_kind, id: item.owner_id };
  return workspaceAddress(owner, undefined, undefined, item.conversation_id);
}

/**
 * The one ask the card draws. A conversation can wait on a permission and a question at once, and
 * the queue names the newest. The card draws that kind while the conversation still holds it.
 */
export function shownAsk(
  item: Pick<ReviewAskItem, 'pending_ask'>,
  view: Pick<ConversationView, 'pending_permission_ask' | 'pending_user_input'> | null,
) {
  const permission = view?.pending_permission_ask ?? null;
  const userInput = view?.pending_user_input ?? null;
  const questionFirst = userInput !== null && item.pending_ask?.kind === 'user_input';
  return questionFirst || !permission ? { permission: null, userInput } : { permission, userInput: null };
}
