import { CONVERSATION_ACTIVITIES } from '../activity.ts';

export function is_complete_attention(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const current = value as Record<string, unknown>;
  const signal = current.signal as Record<string, unknown> | undefined;
  return (
    Object.keys(current).sort().join(',') ===
      'activity,awaiting_answer,last_turn_failed,open_questions,review_ask,review_sign_ins,signal,unread_urgent_message,waiting_sign_ins' &&
    (current.unread_urgent_message === null || typeof current.unread_urgent_message === 'string') &&
    Array.isArray(current.open_questions) &&
    Array.isArray(current.review_sign_ins) &&
    Array.isArray(current.waiting_sign_ins) &&
    (current.review_ask === null || typeof current.review_ask === 'object') &&
    (CONVERSATION_ACTIVITIES as readonly unknown[]).includes(current.activity) &&
    !!signal &&
    typeof signal === 'object' &&
    (Object.keys(signal).sort().join(',') === 'message_for_owner,working' ||
      (signal.account_used_up === true &&
        Object.keys(signal).sort().join(',') === 'account_used_up,message_for_owner,working')) &&
    [
      signal.working,
      signal.message_for_owner,
      current.awaiting_answer,
      current.last_turn_failed,
    ].every((item) => typeof item === 'boolean')
  );
}
