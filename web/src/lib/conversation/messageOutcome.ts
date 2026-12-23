import { isOutcome, type OutcomeKind } from '../../../../server/shared/conversation.ts';
import type { ConversationEvent } from "./wire";

export { MESSAGE_OUTCOME_ROW_KINDS, isMessageOutcomeRowKind, type MessageOutcomeRowKind } from "../../../../server/shared/conversation";

export const AGENT_DID_NOT_CONFIRM = "The backend did not confirm receipt.";

export type MessageOutcomeEvent = Extract<ConversationEvent, {
  kind: OutcomeKind;
}>;

export function isMessageOutcome(event: ConversationEvent): event is MessageOutcomeEvent {
  return isOutcome(event);
}

/** Only an explicit outcome for this message settles it. Later turns prove nothing. */
export function latestMessageOutcomes(
  events: readonly ConversationEvent[]
): ReadonlyMap<string, MessageOutcomeEvent> {
  const latest = new Map<string, MessageOutcomeEvent>();
  for (const event of events) {
    if (!isMessageOutcome(event)) continue;
    const id = event.payload.sender_message_id;
    if (id === undefined) continue;
    if (event.sequence > (latest.get(id)?.sequence ?? -1)) latest.set(id, event);
  }
  return latest;
}
