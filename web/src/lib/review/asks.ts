import type { ReviewAskItem } from '../navigation/contracts';
import type { ConversationView, PendingPermissionAsk, PendingUserInput } from '../conversation/wire';

/**
 * The question or permission of one card. The queue leaves out one that is too large, and only the
 * conversation knows whether the agent still waits for it.
 */
export function shownAsk(
  item: Pick<ReviewAskItem, 'ask_kind' | 'request_id' | 'pending_ask'>,
  view: Pick<ConversationView, 'open_questions' | 'is_running'> | null,
): { permission: PendingPermissionAsk | null; userInput: PendingUserInput | null; open: boolean } {
  const held = view?.open_questions.find((ask) =>
    (ask.kind === 'permission' ? ask.ask_id : ask.request_id) === item.request_id);
  const ask = held ?? item.pending_ask;
  return {
    permission: ask?.kind === 'permission' ? ask : null,
    userInput: ask?.kind === 'user_input' ? ask : null,
    open: held !== undefined,
  };
}
