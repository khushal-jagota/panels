/** The held prompt that continues a conversation on a newer model, after its tool refused the old one. */
export const MODEL_NOTICE_IDENTITY = 'model-replaced';

/** While it is held, the failed turn before it is not the conversation's last word. */
export const model_notice_is_held = (conversation_id: string): string =>
  `EXISTS(SELECT 1 FROM conversation_held_prompts h WHERE h.conversation_id=${conversation_id} ` +
  `AND json_extract(h.payload,'$.sender_message_id') LIKE '${MODEL_NOTICE_IDENTITY}:%')`;
