import type { ConversationState } from "./conversationState";

export function initialTicketConversationState(
  effectiveOwnership: string | null | undefined
): ConversationState {
  return effectiveOwnership === "user" ? "opened" : "rest";
}
