export const PromptDeliveryMode = { queue: 'queue', send_now: 'send_now', steer: 'steer' } as const;
export type PromptDeliveryMode = (typeof PromptDeliveryMode)[keyof typeof PromptDeliveryMode];
export const HISTORY_PAGE_ITEMS = 100;
export const HISTORY_PAGE_BODY_BYTES = 128 * 1024;
export const TOOL_DETAIL_CHARACTERS = 1024;
export const WRITE_LOCK_RETRY_MILLISECONDS = 50;

export const MAX_CONVERSATION_MESSAGE_IMAGE_BYTES = 3 * 1024 * 1024;
export const MAX_CONVERSATION_IMAGE_BYTES = MAX_CONVERSATION_MESSAGE_IMAGE_BYTES;
export const MAX_CONVERSATION_MESSAGE_FILE_BYTES = 10 * 1024 * 1024;
export const MEDIA_TYPES: Readonly<Record<string, string>> = {
  '.pdf': 'application/pdf',
  '.txt': 'text/plain',
  '.log': 'text/plain',
  '.md': 'text/markdown',
  '.markdown': 'text/markdown',
  '.csv': 'text/csv',
  '.tsv': 'text/tab-separated-values',
  '.json': 'application/json',
  '.jsonl': 'application/x-ndjson',
};

// The partial index conversation_owner_sender_message uses these keys in this order.
export const MESSAGE_OUTCOMES = {
  prompt: { state: 'delivered', row: 'prompt' },
  prompt_delivery_refused: { state: 'refused', row: 'prompt_refused' },
  prompt_delivery_uncertain: { state: 'uncertain', row: 'prompt_uncertain' },
  prompt_discarded: { state: 'discarded', row: 'prompt_discarded' },
} as const;
export type OutcomeKind = keyof typeof MESSAGE_OUTCOMES;
export function isOutcome<K extends { kind: string }>(
  event: K,
): event is Extract<K, { kind: OutcomeKind }> {
  return Object.hasOwn(MESSAGE_OUTCOMES, event.kind);
}

export const MESSAGE_OUTCOME_ROW_KINDS = Object.values(MESSAGE_OUTCOMES).map(
  (outcome) => outcome.row,
);
export type MessageOutcomeRowKind = (typeof MESSAGE_OUTCOME_ROW_KINDS)[number];
export function isMessageOutcomeRowKind(kind: string): kind is MessageOutcomeRowKind {
  return (MESSAGE_OUTCOME_ROW_KINDS as readonly string[]).includes(kind);
}

export const USER_MESSAGE = 'message_to_owner';
export function unreadMessage(sequence: number | null, readThrough: number): boolean {
  return sequence !== null && sequence > readThrough;
}

export const TURN_STARTS = [
  { kind: 'agent_turn_started', exceptMode: null },
  { kind: 'prompt', exceptMode: PromptDeliveryMode.steer },
] as const;
export function opensTurn(kind: string, mode?: string): boolean {
  return TURN_STARTS.some((rule) => rule.kind === kind && rule.exceptMode !== mode);
}
