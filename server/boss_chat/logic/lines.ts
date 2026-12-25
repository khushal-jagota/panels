/** What a place says for one event in the conversation of The Boss. */
import type { ConversationEventPayload } from '../../conversation/events.ts';
import { MessageText, message_content_text } from '../../conversation/message_content.ts';

export const NOT_REACHED = 'This message did not reach The Boss. Send it again.';
export const NOT_SURE =
  'I do not know if The Boss got this message. Look in Regular Staff before you send it again.';

const open_link = (origin: string | null): string =>
  origin === null
    ? 'Open the Regular Staff app.'
    : `[Open Regular Staff](${origin}/#/workspace/chief-of-staff)`;

export function restore_line(restored_at: number, time_zone: string): string {
  const time = new Intl.DateTimeFormat('en-GB', {
    timeZone: time_zone,
    hour: '2-digit',
    minute: '2-digit',
  }).format(restored_at * 1000);
  return `Regular Staff went back to a backup. I took nothing that you wrote before ${time}. Send it again if you still need it.`;
}
function card_question(payload: ConversationEventPayload): string | null {
  switch (payload.kind) {
    case 'user_input_requested':
      return payload.questions.map((question) => question.question).join(' ');
    case 'permission_asked':
      return payload.title;
    case 'connection_card': {
      const { card, words } = payload.card;
      return card.type === 'sign_in' ? `${card.service_name}: ${words.title}` : words.title;
    }
    case 'credential_request':
      return `The key "${payload.request.name}" is not saved yet`;
    default:
      return null;
  }
}
/** Null for an event that a place does not show. */
export function line_for(payload: ConversationEventPayload, origin: string | null): string | null {
  if (payload.kind === 'message_to_owner' || payload.kind === 'agent_message') {
    const text = message_content_text(payload.content).trim();
    const has_file = payload.content.some((piece) => !(piece instanceof MessageText));
    return (
      [text, has_file ? `There is a file in Regular Staff. ${open_link(origin)}` : '']
        .filter(Boolean)
        .join('\n\n') || null
    );
  }
  if (payload.kind === 'turn_ended')
    return payload.ending === 'failed'
      ? `I stopped because of a problem. ${open_link(origin)}`
      : null;
  const question = card_question(payload);
  if (question === null) return null;
  return `I need your answer: ${question}${/[.?!]$/.test(question) ? '' : '.'} ${open_link(origin)}`;
}
