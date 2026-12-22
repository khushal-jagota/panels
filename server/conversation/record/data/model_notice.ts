/** The held prompt that continues a conversation on a newer model, after its tool refused the old one. */
export const MODEL_NOTICE_IDENTITY = 'model-replaced';

/** Until it is delivered, the failed turn before it is not the conversation's last word. */
export const model_notice_is_held = (conversation_id: string): string =>
  `EXISTS(SELECT 1 FROM messages h WHERE h.conversation_id=${conversation_id} ` +
  `AND h.state IN ('waiting','sending') AND h.message_id LIKE '${MODEL_NOTICE_IDENTITY}:%')`;
