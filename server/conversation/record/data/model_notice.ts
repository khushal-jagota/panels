/** The held prompt that continues a conversation on a newer model, after its tool refused the old one. */
export const MODEL_NOTICE_IDENTITY = 'model-replaced';
export const ACCOUNT_HANDOVER = 'account-handover';
export function account_handover_notice(message: {
  sender: unknown;
  sender_message_id: string | null;
}) {
  return (
    message.sender === null &&
    message.sender_message_id?.startsWith(ACCOUNT_HANDOVER + ':') === true
  );
}

/** Until it is delivered, the failed turn before it is not the conversation's last word. */
export const model_notice_is_held = (conversation_id: string): string =>
  `EXISTS(SELECT 1 FROM messages h WHERE h.conversation_id=${conversation_id} ` +
  `AND h.state IN ('waiting','sending') AND (h.message_id LIKE '${MODEL_NOTICE_IDENTITY}:%' OR h.message_id LIKE '${ACCOUNT_HANDOVER}:%'))`;
