/** The attention of a conversation that no running turn reports. */
import type { ConversationAttention, SignalDurableFacts } from '../contracts.ts';

/** A new value per call prevents a consumer from changing another conversation. */
export function idle_attention(durable: SignalDurableFacts): ConversationAttention {
  return {
    activity: durable.last_turn_failed ? 'failed' : 'idle',
    signal: {
      ...(durable.account_used_up ? { account_used_up: true as const } : {}),
      working: false,
      message_for_owner: durable.message_for_owner,
    },
    awaiting_answer: false,
    open_questions: [],
    review_ask: null,
    review_sign_ins: [],
    waiting_sign_ins: [],
    last_turn_failed: durable.last_turn_failed,
    unread_urgent_message: durable.unread_urgent_message,
  };
}
