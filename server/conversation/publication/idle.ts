/** The attention of a conversation that no running turn reports. */
import type { ConversationAttention, SignalDurableFacts } from '../contracts.ts';

/** A new value per call prevents a consumer from changing another conversation. */
export function idle_attention(durable: SignalDurableFacts): ConversationAttention {
  // No runtime publishes here, so no turn runs and no task is counted.
  return {
    activity: durable.last_turn_failed ? 'failed' : 'idle',
    signal: { working: false, message_for_owner: durable.message_for_owner },
    awaiting_answer: false,
    open_questions: [],
    last_turn_failed: durable.last_turn_failed,
  };
}
